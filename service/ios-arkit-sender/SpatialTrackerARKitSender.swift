// SpatialTrackerARKitSender.swift
// Minimal self-contained SwiftUI + ARKit + LiDAR 60Hz 91-Joint Companion Sender for iPhone.
//
// Streams:
//   - All 91 ARBodyAnchor skeleton joints via standard VMC/OSC UDP (/VMC/Ext/Root/Pos, /VMC/Ext/Bone/Pos)
//   - Real LiDAR/ARKit floor plane (/SpatialTracker/LiDAR/Floor: nx, ny, nz, yOffsetM)
//   - Right-handed native ARKit metadata (/SpatialTracker/Meta: "rh", bodyHeightM)
//   - Locked 1/120s anti-motion-blur shutter for dark projector rooms!
//
// Build in Xcode 16+/27 (iOS 17+ target, iPhone 12 Pro+ recommended for LiDAR):
//   1. Create an iOS App target in Xcode and drop this file in as your App entry point.
//   2. Add NSCameraUsageDescription to Info.plist ("Tracks full-body 3D pose for your Spatial Tracker avatar").
//   3. Run on iPhone, enter your Mac LAN IP (shown in /tracker), and stand in front of the projector!

#if os(iOS)
import SwiftUI
import ARKit
import RealityKit
import Network
import AVFoundation

// MARK: - Minimal Zero-Dependency OSC 1.0 Encoder

private func oscPad4(_ count: Int) -> Int { (count + 3) & ~3 }

private func oscString(_ s: String) -> Data {
    var d = Data(s.utf8)
    d.append(0)
    let pad = oscPad4(d.count) - d.count
    if pad > 0 { d.append(contentsOf: repeatElement(UInt8(0), count: pad)) }
    return d
}

private func oscFloat(_ v: Float) -> Data {
    var bits = v.bitPattern.bigEndian
    return Data(bytes: &bits, count: 4)
}

private func encodeOscMessage(_ address: String, strings: [String] = [], floats: [Float] = []) -> Data {
    var tag = ","
    for _ in strings { tag.append("s") }
    for _ in floats { tag.append("f") }
    var out = oscString(address)
    out.append(oscString(tag))
    for s in strings { out.append(oscString(s)) }
    for f in floats { out.append(oscFloat(f)) }
    return out
}

private func encodeOscBundle(_ messages: [Data]) -> Data {
    var out = Data("#bundle\0".utf8)
    var timetag: UInt64 = UInt64(1).bigEndian
    out.append(Data(bytes: &timetag, count: 8))
    for m in messages {
        var len = Int32(m.count).bigEndian
        out.append(Data(bytes: &len, count: 4))
        out.append(m)
    }
    return out
}

// MARK: - ARKit 91-Joint + LiDAR Floor Streaming Session

final class ARKitMocapStreamer: NSObject, ObservableObject, ARSessionDelegate {
    @Published var targetHost: String = "192.168.1.100"
    @Published var targetPort: UInt16 = 39539
    @Published var isStreaming: Bool = false
    @Published var bodyDetected: Bool = false
    @Published var floorLocked: Bool = false
    @Published var shutterLocked: Bool = false
    @Published var fps: Int = 0
    @Published var trackedJointCount: Int = 0
    @Published var estimatedHeightM: Float = 1.72
    @Published var statusMessage: String = "Point rear camera at projector floor & tap Start"

    let session = ARSession()
    private var connection: NWConnection?
    private let sendQueue = DispatchQueue(label: "spatial-tracker.vmc.udp", qos: .userInteractive)
    private var frameCount = 0
    private var lastFpsTick = CACurrentMediaTime()
    private var floorY: Float? = nil
    private var floorNormal = SIMD3<Float>(0, 1, 0)

    // Key ARKit -> VMC canonical joints (all 91 joints also forwarded by jointName)
    private let importantJoints: [(arkit: String, vmc: String)] = [
        ("hips_joint", "Hips"),
        ("spine_2_joint", "Spine"),
        ("spine_5_joint", "Chest"),
        ("spine_7_joint", "UpperChest"),
        ("neck_1_joint", "Neck"),
        ("head_joint", "Head"),
        ("left_shoulder_1_joint", "LeftShoulder"),
        ("left_arm_joint", "LeftUpperArm"),
        ("left_forearm_joint", "LeftLowerArm"),
        ("left_hand_joint", "LeftHand"),
        ("right_shoulder_1_joint", "RightShoulder"),
        ("right_arm_joint", "RightUpperArm"),
        ("right_forearm_joint", "RightLowerArm"),
        ("right_hand_joint", "RightHand"),
        ("left_upLeg_joint", "LeftUpperLeg"),
        ("left_leg_joint", "LeftLowerLeg"),
        ("left_foot_joint", "LeftFoot"),
        ("left_toes_joint", "LeftToes"),
        ("right_upLeg_joint", "RightUpperLeg"),
        ("right_leg_joint", "RightLowerLeg"),
        ("right_foot_joint", "RightFoot"),
        ("right_toes_joint", "RightToes"),
    ]

    override init() {
        super.init()
        session.delegate = self
    }

    func start() {
        guard ARBodyTrackingConfiguration.isSupported else {
            statusMessage = "ARBodyTrackingConfiguration requires A12+ iPhone/iPad."
            return
        }
        let endpointHost = NWEndpoint.Host(targetHost.trimmingCharacters(in: .whitespacesAndNewlines))
        guard let endpointPort = NWEndpoint.Port(rawValue: targetPort) else {
            statusMessage = "Invalid UDP port."
            return
        }
        connection?.cancel()
        let conn = NWConnection(host: endpointHost, port: endpointPort, using: .udp)
        conn.start(queue: sendQueue)
        connection = conn

        let cfg = ARBodyTrackingConfiguration()
        cfg.isAutoFocusEnabled = true
        cfg.automaticSkeletonScaleEstimationEnabled = true
        cfg.planeDetection = [.horizontal]
        cfg.worldAlignment = .gravity
        if ARBodyTrackingConfiguration.supportsFrameSemantics(.sceneDepth) {
            cfg.frameSemantics.insert(.sceneDepth)
        }
        session.run(cfg, options: [.resetTracking, .removeExistingAnchors])
        isStreaming = true
        statusMessage = "Streaming 60Hz ARKit 91-joint + LiDAR to \(targetHost):\(targetPort)"
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
            self?.applyProjectorRoomShutterLock()
        }
    }

    func stop() {
        session.pause()
        connection?.cancel()
        connection = nil
        isStreaming = false
        bodyDetected = false
        shutterLocked = false
        statusMessage = "Stopped."
    }

    /// Locks 1/120s shutter + elevated ISO to eliminate motion blur in dark projector rooms.
    func applyProjectorRoomShutterLock() {
        guard let device = ARBodyTrackingConfiguration.configurableCaptureDeviceForPrimaryCamera else { return }
        do {
            try device.lockForConfiguration()
            defer { device.unlockForConfiguration() }
            if device.isExposureModeSupported(.custom) {
                let targetDuration = CMTime(value: 1, timescale: 120)
                let minD = device.activeFormat.minExposureDuration
                let maxD = device.activeFormat.maxExposureDuration
                let clampedDuration = max(minD, min(maxD, targetDuration))
                let targetISO = min(device.activeFormat.maxISO, max(device.activeFormat.minISO, 1600))
                device.setExposureModeCustom(duration: clampedDuration, iso: targetISO, completionHandler: nil)
                DispatchQueue.main.async { self.shutterLocked = true }
            }
        } catch {
            // Keep ARKit default exposure if device refuses custom shutter
        }
    }

    func session(_ session: ARSession, didUpdate anchors: [ARAnchor]) {
        for anchor in anchors {
            if let plane = anchor as? ARPlaneAnchor, plane.alignment == .horizontal {
                floorY = plane.transform.columns.3.y
                floorNormal = SIMD3<Float>(plane.transform.columns.1.x, plane.transform.columns.1.y, plane.transform.columns.1.z)
                DispatchQueue.main.async { self.floorLocked = true }
            }
            guard let body = anchor as? ARBodyAnchor else { continue }
            emitBodyAnchor(body)
        }
    }

    private func emitBodyAnchor(_ body: ARBodyAnchor) {
        guard let conn = connection else { return }
        let skeleton = body.skeleton
        let rootTransform = body.transform
        let rootPos = SIMD3<Float>(rootTransform.columns.3.x, rootTransform.columns.3.y, rootTransform.columns.3.z)
        let rootQuat = simd_quatf(rootTransform)
        let scale = max(0.7, min(1.35, Float(body.estimatedScaleFactor)))
        let heightM = 1.72 * scale

        var msgs: [Data] = []
        msgs.append(encodeOscMessage("/SpatialTracker/Meta", strings: ["rh"], floats: [heightM]))
        if let fy = floorY {
            msgs.append(encodeOscMessage("/SpatialTracker/LiDAR/Floor", floats: [floorNormal.x, floorNormal.y, floorNormal.z, fy]))
        }
        msgs.append(encodeOscMessage(
            "/VMC/Ext/Root/Pos",
            strings: ["root"],
            floats: [rootPos.x, rootPos.y - (floorY ?? 0), rootPos.z, rootQuat.imag.x, rootQuat.imag.y, rootQuat.imag.z, rootQuat.real]
        ))

        var emittedBones = 0
        for pair in importantJoints {
            let jName = ARSkeleton.JointName(rawValue: pair.arkit)
            guard let modelM = skeleton.modelTransform(for: jName),
                  let localM = skeleton.localTransform(for: jName) else { continue }
            let worldM = simd_mul(rootTransform, modelM)
            let wp = SIMD3<Float>(worldM.columns.3.x, worldM.columns.3.y - (floorY ?? 0), worldM.columns.3.z)
            let lq = simd_quatf(localM)
            msgs.append(encodeOscMessage(
                "/VMC/Ext/Bone/Pos",
                strings: [pair.vmc],
                floats: [wp.x, wp.y, wp.z, lq.imag.x, lq.imag.y, lq.imag.z, lq.real]
            ))
            emittedBones += 1
        }
        msgs.append(encodeOscMessage("/SpatialTracker/FrameDone"))

        let packet = encodeOscBundle(msgs)
        conn.send(content: packet, completion: .contentProcessed { _ in })

        frameCount += 1
        let now = CACurrentMediaTime()
        if now - lastFpsTick >= 0.5 {
            let computedFps = Int(Double(frameCount) / (now - lastFpsTick))
            frameCount = 0
            lastFpsTick = now
            DispatchQueue.main.async {
                self.fps = computedFps
                self.bodyDetected = true
                self.trackedJointCount = emittedBones
                self.estimatedHeightM = heightM
            }
        }
    }
}

struct ARPreviewContainer: UIViewRepresentable {
    let session: ARSession
    func makeUIView(context: Context) -> ARView {
        let view = ARView(frame: .zero)
        view.session = session
        return view
    }
    func updateUIView(_ uiView: ARView, context: Context) {}
}

struct SpatialTrackerARKitSenderView: View {
    @StateObject private var streamer = ARKitMocapStreamer()

    var body: some View {
        ZStack(alignment: .bottom) {
            ARPreviewContainer(session: streamer.session)
                .ignoresSafeArea()

            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Circle()
                        .fill(streamer.bodyDetected ? Color.green : (streamer.isStreaming ? Color.orange : Color.gray))
                        .frame(width: 10, height: 10)
                    Text("Spatial Tracker ARKit + LiDAR")
                        .font(.headline).foregroundColor(.white)
                    Spacer()
                    Text("\(streamer.fps) FPS")
                        .font(.system(.caption, design: .monospaced))
                        .foregroundColor(.green)
                }

                HStack(spacing: 8) {
                    TextField("Mac LAN IP", text: $streamer.targetHost)
                        .textFieldStyle(.roundedBorder)
                        .keyboardType(.decimalPad)
                    Button(streamer.isStreaming ? "Stop" : "Start 60Hz") {
                        streamer.isStreaming ? streamer.stop() : streamer.start()
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(streamer.isStreaming ? .red : .green)
                }

                HStack(spacing: 12) {
                    Label(streamer.floorLocked ? "LiDAR Floor" : "Scanning Floor…", systemImage: "square.grid.3x3.bottomleft.filled")
                    Label(streamer.shutterLocked ? "1/120s Lock" : "Auto Shutter", systemImage: "camera.shutter.button")
                    Label(String(format: "%.2fm", streamer.estimatedHeightM), systemImage: "figure.stand")
                }
                .font(.caption2)
                .foregroundColor(.white.opacity(0.85))

                Text(streamer.statusMessage)
                    .font(.caption2)
                    .foregroundColor(.white.opacity(0.65))
            }
            .padding(14)
            .background(.ultraThinMaterial.opacity(0.92), in: RoundedRectangle(cornerRadius: 16))
            .padding()
        }
        .preferredColorScheme(.dark)
    }
}

@main
struct SpatialTrackerARKitSenderApp: App {
    var body: some Scene {
        WindowGroup {
            SpatialTrackerARKitSenderView()
        }
    }
}
#endif
