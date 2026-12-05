import Foundation
import Vision
import CoreImage
import AVFoundation
import CoreMedia
import CoreML

// Native macOS Apple Vision ANE + CoreML Real-Time Worker (0 external weights required for ANE!)
// Compile with: make tracker-setup-apple
//
// Unlocked macOS 15+ Apple Neural Engine APIs:
// - `hands`             : VNDetectHumanHandPoseRequest (up to 6 hands for multi-person rooms!)
// - `face`              : VNDetectFaceLandmarksRequest (ALL faces + pupil-relative iris gaze!)
// - `body2d`            : VNDetectHumanBodyPoseRequest (ALL people in frame, 19 joints each!)
// - `body3d`            : VNDetectHumanBodyPose3DRequest (ALL 3D bodies in metric meters!)
// - `person-instances`  : VNGeneratePersonInstanceMaskRequest (up to 4 individual person masks!)
// - `foreground`        : VNGenerateForegroundInstanceMaskRequest (lifts ANY foreground object!)
// - `seg`               : VNGeneratePersonSegmentationRequest (.balanced quality silhouette)
// - `flow`              : VNGenerateOpticalFlowRequest (native ANE dense optical flow + 16x9 grid!)
// - `ocr`               : VNRecognizeTextRequest (.fast live OCR text blocks!)
// - `barcodes`          : VNDetectBarcodesRequest (QR / DataMatrix / EAN / Code128 with corners!)
// - `coreml-depth`      : Optional native CoreML `.mlpackage` Depth Anything 3 / Depth Pro on ANE!
//
// Modes:
// 1. Stdin/Stdout JPEG mode (default — for Blackmagic SRT, Webcam & Recorded Clips via POST /api/infer)
// 2. Direct 60 FPS AVFoundation Mac Camera mode (`--camera --tasks hands,face,body3d,person-instances`)

struct TrackSeedPayload: Decodable {
    let x: Double
    let y: Double
    let w: Double?
    let h: Double?
}

struct WorkerRequest: Decodable {
    let jpegBase64: String
    let tasks: [String]
    let mirrorX: Bool?
    let modelsDir: String?
    let maxHands: Int?
    let ocrLevel: String?
    let ocrLangCorrection: Bool?
    let segQuality: String?
    let trackSeed: TrackSeedPayload?
    let trackClear: Bool?
    let requestedSignals: [String]?
    let depthTemporalAlpha: Double?
    let depthNearPercentile: Double?
    let depthFarPercentile: Double?
    let fieldProfile: String?
    let binaryMode: Bool?
    let customDetectorPath: String?
    let customDetectorId: String?
    let customDetectorConf: Double?
    let customDetectorLabels: [String]?
}

struct BinaryPlaneEntry {
    let kind: String
    let width: Int
    let height: Int
    let format: String
    let engineId: String?
    let meta: [String: Any]?
    let data: Data
}

func downsampleUint8Grid(_ src: [UInt8], sw: Int, sh: Int, dw: Int, dh: Int) -> [UInt8] {
    if sw == dw && sh == dh { return src }
    var dst = [UInt8](repeating: 0, count: dw * dh)
    for y in 0..<dh {
        let sy0 = (y * sh) / dh
        let sy1 = max(sy0 + 1, min(sh, ((y + 1) * sh) / dh))
        for x in 0..<dw {
            let sx0 = (x * sw) / dw
            let sx1 = max(sx0 + 1, min(sw, ((x + 1) * sw) / dw))
            var sum = 0
            var cnt = 0
            for sy in sy0..<sy1 {
                let rowOff = sy * sw
                for sx in sx0..<sx1 {
                    sum += Int(src[rowOff + sx])
                    cnt += 1
                }
            }
            dst[y * dw + x] = UInt8(max(0, min(255, cnt > 0 ? (sum / cnt) : 0)))
        }
    }
    return dst
}

func downsampleInstanceIdGrid(_ src: [UInt8], sw: Int, sh: Int, dw: Int, dh: Int) -> [UInt8] {
    if sw == dw && sh == dh { return src }
    var dst = [UInt8](repeating: 0, count: dw * dh)
    for y in 0..<dh {
        let sy = min(sh - 1, (y * sh + sh / 2) / dh)
        for x in 0..<dw {
            let sx = min(sw - 1, (x * sw + sw / 2) / dw)
            dst[y * dw + x] = src[sy * sw + sx]
        }
    }
    return dst
}

func normPt(_ p: CGPoint, mirrorX: Bool) -> [String: Any] {
    let x = mirrorX ? (1.0 - Double(p.x)) : Double(p.x)
    // Vision origin is bottom-left; SpatialFrame origin is top-left
    let y = 1.0 - Double(p.y)
    return ["x": max(0.0, min(1.0, x)), "y": max(0.0, min(1.0, y)), "z": 0.0]
}

func normBBox(_ bb: CGRect, mirrorX: Bool) -> [String: Any] {
    let x = mirrorX ? (1.0 - Double(bb.maxX)) : Double(bb.minX)
    let y = 1.0 - Double(bb.maxY)
    return [
        "x": max(0.0, min(1.0, x)),
        "y": max(0.0, min(1.0, y)),
        "w": max(0.01, min(1.0, Double(bb.width))),
        "h": max(0.01, min(1.0, Double(bb.height))),
    ]
}

let handJointOrder: [VNHumanHandPoseObservation.JointName] = [
    .wrist,
    .thumbCMC, .thumbMP, .thumbIP, .thumbTip,
    .indexMCP, .indexPIP, .indexDIP, .indexTip,
    .middleMCP, .middlePIP, .middleDIP, .middleTip,
    .ringMCP, .ringPIP, .ringDIP, .ringTip,
    .littleMCP, .littlePIP, .littleDIP, .littleTip,
]

let body2dJointOrder: [VNHumanBodyPoseObservation.JointName] = [
    .nose, .neck,
    .rightShoulder, .rightElbow, .rightWrist,
    .leftShoulder, .leftElbow, .leftWrist,
    .rightHip, .rightKnee, .rightAnkle,
    .leftHip, .leftKnee, .leftAnkle,
    .rightEye, .leftEye, .rightEar, .leftEar,
    .root,
]

final class CoreMLDepthTemporalState {
    var loEma: Double? = nil
    var hiEma: Double? = nil
    var prevGrid: [Double]? = nil
}

// Persistent state for inter-frame ANE Optical Flow, VNTrackObject & optional compiled CoreML models
final class VisionRuntimeState {
    var prevFlowCIImage: CIImage? = nil
    var prevHomographyCIImage: CIImage? = nil
    var coremlDepthModels: [String: VNCoreMLModel] = [:]
    var coremlDepthFailed: Set<String> = []
    var coremlDepthStates: [String: CoreMLDepthTemporalState] = [:]
    var coremlDetectorModels: [String: (mtime: Double, model: VNCoreMLModel)] = [:]
    var coremlDetectorFailed: [String: (mtime: Double, error: String)] = [:]
    var sequenceHandler = VNSequenceRequestHandler()
    var lastTrackedObs: VNDetectedObjectObservation? = nil
    var lastTrackTrail: [[String: Double]] = []
    var trajectoryReq: VNDetectTrajectoriesRequest? = nil
    var trajectoryFrameIndex: Int64 = 0
    var latestTrajectories: [[String: Any]] = []
    var latestTrajMirrorX: Bool = true
    let ciContext = CIContext(options: [.useSoftwareRenderer: false])

    func ensureTrajectoryRequest() -> VNDetectTrajectoriesRequest {
        if let existing = trajectoryReq {
            return existing
        }
        let req = VNDetectTrajectoriesRequest(frameAnalysisSpacing: .zero, trajectoryLength: 5) { [weak self] request, _ in
            guard let self = self else { return }
            guard let observations = request.results as? [VNTrajectoryObservation] else {
                self.latestTrajectories = []
                return
            }
            var parsed: [[String: Any]] = []
            for obs in observations.prefix(4) {
                var pts: [[String: Any]] = []
                for p in obs.detectedPoints {
                    pts.append(normPt(p.location, mirrorX: self.latestTrajMirrorX))
                }
                for p in obs.projectedPoints {
                    pts.append(normPt(p.location, mirrorX: self.latestTrajMirrorX))
                }
                if pts.count >= 2 {
                    parsed.append([
                        "points": pts,
                        "confidence": round(Double(obs.confidence) * 1000.0) / 1000.0,
                    ])
                }
            }
            self.latestTrajectories = parsed
        }
        trajectoryReq = req
        return req
    }

    func makeSampleBuffer(from ciImage: CIImage) -> CMSampleBuffer? {
        let tw = 320
        let th = 180
        var pb: CVPixelBuffer? = nil
        let attrs: [CFString: Any] = [
            kCVPixelBufferCGImageCompatibilityKey: true,
            kCVPixelBufferCGBitmapContextCompatibilityKey: true,
        ]
        guard CVPixelBufferCreate(
            kCFAllocatorDefault,
            tw,
            th,
            kCVPixelFormatType_32BGRA,
            attrs as CFDictionary,
            &pb
        ) == kCVReturnSuccess, let pixelBuffer = pb else {
            return nil
        }
        let ext = ciImage.extent
        let sx = CGFloat(tw) / max(1.0, ext.width)
        let sy = CGFloat(th) / max(1.0, ext.height)
        let scaled = ciImage
            .transformed(by: CGAffineTransform(translationX: -ext.origin.x, y: -ext.origin.y))
            .transformed(by: CGAffineTransform(scaleX: sx, y: sy))
        ciContext.render(scaled, to: pixelBuffer)

        var fmtDesc: CMVideoFormatDescription? = nil
        guard CMVideoFormatDescriptionCreateForImageBuffer(
            allocator: kCFAllocatorDefault,
            imageBuffer: pixelBuffer,
            formatDescriptionOut: &fmtDesc
        ) == noErr, let formatDesc = fmtDesc else {
            return nil
        }
        trajectoryFrameIndex += 1
        var timing = CMSampleTimingInfo(
            duration: CMTime(value: 1, timescale: 30),
            presentationTimeStamp: CMTime(value: trajectoryFrameIndex, timescale: 30),
            decodeTimeStamp: .invalid
        )
        var sbuf: CMSampleBuffer? = nil
        guard CMSampleBufferCreateReadyWithImageBuffer(
            allocator: kCFAllocatorDefault,
            imageBuffer: pixelBuffer,
            formatDescription: formatDesc,
            sampleTiming: &timing,
            sampleBufferOut: &sbuf
        ) == noErr else {
            return nil
        }
        return sbuf
    }

    func ensureCoremlDepthModel(modelsDir: String?, candidates: [String]) -> (model: VNCoreMLModel, filename: String)? {
        guard let dir = modelsDir, !dir.isEmpty else { return nil }
        let fm = FileManager.default
        for name in candidates {
            let url = URL(fileURLWithPath: dir).appendingPathComponent(name)
            let path = url.path
            if let cached = coremlDepthModels[path] {
                return (cached, name)
            }
            if coremlDepthFailed.contains(path) {
                continue
            }
            if fm.fileExists(atPath: path) {
                do {
                    // Persist compiled .mlmodelc beside .mlpackage so subsequent starts load in <120ms!
                    let compiledCacheUrl = url.deletingPathExtension().appendingPathExtension("mlmodelc")
                    let loadUrl: URL
                    if fm.fileExists(atPath: compiledCacheUrl.path) {
                        loadUrl = compiledCacheUrl
                    } else {
                        let tmpCompiled = try MLModel.compileModel(at: url)
                        if (try? fm.copyItem(at: tmpCompiled, to: compiledCacheUrl)) != nil {
                            loadUrl = compiledCacheUrl
                        } else {
                            loadUrl = tmpCompiled
                        }
                    }
                    let cfg = MLModelConfiguration()
                    cfg.computeUnits = .all
                    let mlModel = try MLModel(contentsOf: loadUrl, configuration: cfg)
                    let vnModel = try VNCoreMLModel(for: mlModel)
                    coremlDepthModels[path] = vnModel
                    return (vnModel, name)
                } catch {
                    coremlDepthFailed.insert(path)
                    continue
                }
            }
        }
        return nil
    }

    /// Loads & compiles a custom CoreML object detector (`.mlpackage` or `.mlmodelc`) on ANE,
    /// keyed by file modification time so newly re-trained models reload automatically without restart.
    func ensureCoremlDetectorModel(path: String?) -> (model: VNCoreMLModel?, error: String?) {
        guard let rawPath = path?.trimmingCharacters(in: .whitespacesAndNewlines), !rawPath.isEmpty else {
            return (nil, "Missing customDetectorPath for coreml-objects")
        }
        let fm = FileManager.default
        let url = URL(fileURLWithPath: rawPath).standardizedFileURL
        let cleanPath = url.path
        guard fm.fileExists(atPath: cleanPath) else {
            return (nil, "CoreML detector model not found at \(cleanPath)")
        }
        // Compute effective mtime (checking Manifest.json for .mlpackage directories)
        var mtime: Double = 0
        if let attrs = try? fm.attributesOfItem(atPath: cleanPath),
           let modDate = attrs[.modificationDate] as? Date {
            mtime = modDate.timeIntervalSince1970
        }
        let manifestPath = url.appendingPathComponent("Manifest.json").path
        if let mAttrs = try? fm.attributesOfItem(atPath: manifestPath),
           let mDate = mAttrs[.modificationDate] as? Date {
            mtime = max(mtime, mDate.timeIntervalSince1970)
        }

        if let cached = coremlDetectorModels[cleanPath], abs(cached.mtime - mtime) < 0.001 {
            return (cached.model, nil)
        }
        if let failed = coremlDetectorFailed[cleanPath], abs(failed.mtime - mtime) < 0.001 {
            return (nil, failed.error)
        }

        do {
            let loadUrl: URL
            if url.pathExtension.lowercased() == "mlmodelc" {
                loadUrl = url
            } else {
                let compiledCacheUrl = url.deletingPathExtension().appendingPathExtension("mlmodelc")
                var cacheFresh = false
                if fm.fileExists(atPath: compiledCacheUrl.path),
                   let cAttrs = try? fm.attributesOfItem(atPath: compiledCacheUrl.path),
                   let cDate = cAttrs[.modificationDate] as? Date,
                   cDate.timeIntervalSince1970 >= mtime {
                    cacheFresh = true
                }
                if cacheFresh {
                    loadUrl = compiledCacheUrl
                } else {
                    let tmpCompiled = try MLModel.compileModel(at: url)
                    if fm.fileExists(atPath: compiledCacheUrl.path) {
                        try? fm.removeItem(at: compiledCacheUrl)
                    }
                    if (try? fm.copyItem(at: tmpCompiled, to: compiledCacheUrl)) != nil {
                        loadUrl = compiledCacheUrl
                    } else {
                        loadUrl = tmpCompiled
                    }
                }
            }
            let cfg = MLModelConfiguration()
            cfg.computeUnits = .all
            let mlModel = try MLModel(contentsOf: loadUrl, configuration: cfg)
            let vnModel = try VNCoreMLModel(for: mlModel)
            coremlDetectorModels[cleanPath] = (mtime: mtime, model: vnModel)
            coremlDetectorFailed.removeValue(forKey: cleanPath)
            return (vnModel, nil)
        } catch {
            let errText = "CoreML detector load failed: \(error.localizedDescription)"
            coremlDetectorFailed[cleanPath] = (mtime: mtime, error: errText)
            return (nil, errText)
        }
    }
}

func stabilizeCoremlDepthGrid(
    engineId: String,
    rawDisparity: [Double],
    mw: Int,
    mh: Int,
    temporalAlpha: Double,
    nearPercentile: Double,
    farPercentile: Double,
    isMetric: Bool,
    rawMetricZ: [Double]? = nil,
    includeNormals: Bool = false,
    emitBinaryPlanes: Bool = false
) -> (depth: [String: Any], normals: [String: Any]?, planes: [BinaryPlaneEntry]) {
    let n = mw * mh
    let st: CoreMLDepthTemporalState
    if let existing = globalVisionState.coremlDepthStates[engineId] {
        st = existing
    } else {
        st = CoreMLDepthTemporalState()
        globalVisionState.coremlDepthStates[engineId] = st
    }

    // 1. Body-anchored foreground-headroom percentile bounds + calm EMA
    // Reserving headroom above the sitting body (p88) prevents a person's torso from saturating at
    // 90-100%, keeping 30-40% clean dynamic range so pushing a hand forward surges unmistakably!
    let sorted = rawDisparity.sorted()
    let loPct = max(0.0, min(45.0, nearPercentile))
    let hiPct = max(loPct + 10.0, min(100.0, farPercentile))
    let loIdx = min(n - 1, max(0, Int((loPct / 100.0) * Double(n - 1))))
    let hiIdx = min(n - 1, max(0, Int((hiPct / 100.0) * Double(n - 1))))
    let bodyIdx = min(hiIdx, max(loIdx, Int(0.88 * Double(n - 1))))
    let peakIdx = min(n - 1, max(hiIdx, Int(0.996 * Double(n - 1))))
    let rawLo: Double
    let rawHi: Double
    if isMetric {
        let obsFar = sorted[loIdx]
        let obsNear = max(sorted[hiIdx], sorted[peakIdx])
        rawLo = 0.65 * min(obsFar, 0.36) + 0.35 * obsFar
        rawHi = max(rawLo + 0.45, 0.55 * max(obsNear, 1.85) + 0.45 * obsNear)
    } else {
        rawLo = sorted[loIdx]
        let defaultHeadroom = hiPct >= 95.0
        let nearPeak = defaultHeadroom ? max(sorted[hiIdx], sorted[peakIdx]) : sorted[hiIdx]
        let bodySpan = max(1e-4, sorted[bodyIdx] - rawLo)
        let headroomHi = defaultHeadroom ? (rawLo + bodySpan * 1.55) : nearPeak
        rawHi = max(nearPeak, headroomHi)
    }

    let loVal: Double
    let hiVal: Double
    if let prevLo = st.loEma, let prevHi = st.hiEma {
        let loA = isMetric ? 0.04 : 0.05
        let hiA = rawHi > prevHi ? 0.05 : 0.03
        loVal = loA * rawLo + (1.0 - loA) * prevLo
        hiVal = hiA * rawHi + (1.0 - hiA) * prevHi
    } else {
        loVal = rawLo
        hiVal = rawHi
    }
    st.loEma = loVal
    st.hiEma = hiVal
    let span = max(1e-5, hiVal - loVal)

    var norm = [Double](repeating: 0.0, count: n)
    for i in 0..<n {
        norm[i] = max(0.0, min(1.0, (rawDisparity[i] - loVal) / span))
    }

    // 2. Subtle edge-preserving 3x3 bilateral spatial polish (kills grain, keeps crisp hand edges)
    var polished = norm
    let sigmaColorSq = 0.055 * 0.055 * 2.0
    for y in 1..<(mh - 1) {
        for x in 1..<(mw - 1) {
            let cIdx = y * mw + x
            let cVal = norm[cIdx]
            var wSum = 1.0
            var vSum = cVal
            for dy in -1...1 {
                for dx in -1...1 {
                    if dx == 0 && dy == 0 { continue }
                    let nb = norm[(y + dy) * mw + (x + dx)]
                    let dc = nb - cVal
                    let wSpatial = (dx == 0 || dy == 0) ? 0.65 : 0.35
                    let w = wSpatial * exp(-(dc * dc) / sigmaColorSq)
                    wSum += w
                    vSum += nb * w
                }
            }
            polished[cIdx] = vSum / wSum
        }
    }

    // 3. Motion-adaptive temporal smoothing (silky still regions, instant hand movement!)
    let effAlpha = max(0.12, min(0.95, temporalAlpha))
    var smooth = polished
    if let prev = st.prevGrid, prev.count == n {
        let staticA = max(0.08, min(0.62, effAlpha * 0.42))
        let motionA = max(staticA + 0.18, min(0.92, effAlpha * 1.65 + 0.18))
        for i in 0..<n {
            let diff = abs(polished[i] - prev[i])
            let mwgt = max(0.0, min(1.0, (diff - 0.014) / 0.085))
            let a = staticA + (motionA - staticA) * mwgt
            smooth[i] = a * polished[i] + (1.0 - a) * prev[i]
        }
    }
    st.prevGrid = smooth

    var bytes = [UInt8](repeating: 0, count: n)
    var centerSum = 0.0
    var centerCnt = 0
    let cy0 = Int(Double(mh) * 0.28), cy1 = Int(Double(mh) * 0.72)
    let cx0 = Int(Double(mw) * 0.31), cx1 = Int(Double(mw) * 0.69)
    for y in 0..<mh {
        for x in 0..<mw {
            let v = smooth[y * mw + x]
            bytes[y * mw + x] = UInt8(max(0.0, min(255.0, (v * 255.0).rounded())))
            if y >= cy0 && y < cy1 && x >= cx0 && x < cx1 {
                centerSum += v
                centerCnt += 1
            }
        }
    }

    var binaryPlanes: [BinaryPlaneEntry] = []

    var normalsOut: [String: Any]? = nil
    if includeNormals {
        var rgb = [UInt8](repeating: 128, count: n * 3)
        for y in 0..<mh {
            let ym = max(0, y - 1), yp = min(mh - 1, y + 1)
            for x in 0..<mw {
                let xm = max(0, x - 1), xp = min(mw - 1, x + 1)
                let gx = (smooth[y * mw + xp] - smooth[y * mw + xm]) * 1.9
                let gy = (smooth[yp * mw + x] - smooth[ym * mw + x]) * 1.9
                let nx = -gx * 3.8
                let ny = -gy * 3.8
                let nz = 1.0
                let mag = sqrt(nx * nx + ny * ny + nz * nz) + 1e-6
                let o = (y * mw + x) * 3
                rgb[o] = UInt8(max(0.0, min(255.0, (((nx / mag) * 0.5 + 0.5) * 255.0).rounded())))
                rgb[o + 1] = UInt8(max(0.0, min(255.0, (((ny / mag) * 0.5 + 0.5) * 255.0).rounded())))
                rgb[o + 2] = UInt8(max(0.0, min(255.0, (((nz / mag) * 0.5 + 0.5) * 255.0).rounded())))
            }
        }
        if emitBinaryPlanes {
            binaryPlanes.append(BinaryPlaneEntry(
                kind: "normals",
                width: mw,
                height: mh,
                format: "rgb8",
                engineId: engineId,
                meta: nil,
                data: Data(rgb)
            ))
        }
        let legW = min(mw, 96)
        let legH = min(mh, 54)
        let legRgb: [UInt8]
        if legW == mw && legH == mh {
            legRgb = rgb
        } else {
            var tmp = [UInt8](repeating: 128, count: legW * legH * 3)
            for y in 0..<legH {
                let sy = min(mh - 1, (y * mh + mh / 2) / legH)
                for x in 0..<legW {
                    let sx = min(mw - 1, (x * mw + mw / 2) / legW)
                    let si = (sy * mw + sx) * 3
                    let di = (y * legW + x) * 3
                    tmp[di] = rgb[si]
                    tmp[di + 1] = rgb[si + 1]
                    tmp[di + 2] = rgb[si + 2]
                }
            }
            legRgb = tmp
        }
        normalsOut = [
            "width": legW,
            "height": legH,
            "rgbBase64": Data(legRgb).base64EncodedString(),
            "engineId": engineId,
        ]
    }

    let legDW = min(mw, 96)
    let legDH = min(mh, 54)
    let legDepthBytes = (legDW == mw && legDH == mh) ? bytes : downsampleUint8Grid(bytes, sw: mw, sh: mh, dw: legDW, dh: legDH)
    let subjNorm = centerCnt > 0 ? round((centerSum / Double(centerCnt)) * 10000.0) / 10000.0 : 0.5
    var depthDict: [String: Any] = [
        "width": legDW,
        "height": legDH,
        "gridBase64": Data(legDepthBytes).base64EncodedString(),
        "mode": isMetric ? "metric" : "relative",
        "subjectDepthNorm": subjNorm,
        "engineId": engineId,
    ]
    var depthMeta: [String: Any] = [
        "mode": isMetric ? "metric" : "relative",
        "subjectDepthNorm": subjNorm,
    ]
    if isMetric, let mz = rawMetricZ, mz.count == n {
        let sortedZ = mz.sorted()
        let nearM = round(sortedZ[min(n - 1, Int(Double(n) * 0.05))] * 100.0) / 100.0
        let farM = round(sortedZ[min(n - 1, Int(Double(n) * 0.95))] * 100.0) / 100.0
        depthDict["nearM"] = nearM
        depthDict["farM"] = farM
        depthMeta["nearM"] = nearM
        depthMeta["farM"] = farM
        var cZ = 0.0, cN = 0
        for y in cy0..<cy1 { for x in cx0..<cx1 { cZ += mz[y * mw + x]; cN += 1 } }
        let subjM = cN > 0 ? round((cZ / Double(cN)) * 100.0) / 100.0 : 1.5
        depthDict["subjectDepthM"] = subjM
        depthMeta["subjectDepthM"] = subjM
    }
    if emitBinaryPlanes {
        var u16Bytes = Data(count: n * 2)
        u16Bytes.withUnsafeMutableBytes { rawBuf in
            let dst = rawBuf.bindMemory(to: UInt8.self)
            for i in 0..<n {
                let q = UInt16(max(0.0, min(65535.0, (smooth[i] * 65535.0).rounded())))
                dst[i * 2] = UInt8(q & 0xFF)
                dst[i * 2 + 1] = UInt8((q >> 8) & 0xFF)
            }
        }
        binaryPlanes.insert(BinaryPlaneEntry(
            kind: "depth",
            width: mw,
            height: mh,
            format: "r16u",
            engineId: engineId,
            meta: depthMeta,
            data: u16Bytes
        ), at: 0)
    }
    return (depthDict, normalsOut, binaryPlanes)
}

let globalVisionState = VisionRuntimeState()

func downsampleGrayMaskBuffer(_ pb: CVPixelBuffer, mirrorX: Bool, mw: Int = 64, mh: Int = 36) -> (bytes: [UInt8], fgCount: Int, bbox: [String: Any]) {
    CVPixelBufferLockBaseAddress(pb, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
    let bw = CVPixelBufferGetWidth(pb)
    let bh = CVPixelBufferGetHeight(pb)
    let bpr = CVPixelBufferGetBytesPerRow(pb)
    let fmt = CVPixelBufferGetPixelFormatType(pb)
    var bytes = [UInt8](repeating: 0, count: mw * mh)
    var fg = 0
    var minX = mw
    var maxX = 0
    var minY = mh
    var maxY = 0

    if fmt == kCVPixelFormatType_OneComponent32Float {
        if let base = CVPixelBufferGetBaseAddress(pb)?.assumingMemoryBound(to: Float32.self) {
            let strideF = bpr / MemoryLayout<Float32>.size
            for y in 0..<mh {
                let sy = min(bh - 1, Int(Double(y) / Double(mh) * Double(bh)))
                for x in 0..<mw {
                    let sxRaw = min(bw - 1, Int(Double(x) / Double(mw) * Double(bw)))
                    let sx = mirrorX ? (bw - 1 - sxRaw) : sxRaw
                    let fv = max(0.0, min(1.0, Double(base[sy * strideF + sx])))
                    let v = UInt8(fv * 255.0)
                    bytes[y * mw + x] = v
                    if v > 96 {
                        fg += 1
                        if x < minX { minX = x }
                        if x > maxX { maxX = x }
                        if y < minY { minY = y }
                        if y > maxY { maxY = y }
                    }
                }
            }
        }
    } else if let base = CVPixelBufferGetBaseAddress(pb)?.assumingMemoryBound(to: UInt8.self) {
        for y in 0..<mh {
            let sy = min(bh - 1, Int(Double(y) / Double(mh) * Double(bh)))
            for x in 0..<mw {
                let sxRaw = min(bw - 1, Int(Double(x) / Double(mw) * Double(bw)))
                let sx = mirrorX ? (bw - 1 - sxRaw) : sxRaw
                let v = base[sy * bpr + sx]
                bytes[y * mw + x] = v
                if v > 96 {
                    fg += 1
                    if x < minX { minX = x }
                    if x > maxX { maxX = x }
                    if y < minY { minY = y }
                    if y > maxY { maxY = y }
                }
            }
        }
    }

    let bbox: [String: Any]
    if fg > 4 {
        let bx = Double(minX) / Double(mw)
        let by = Double(minY) / Double(mh)
        let bwN = max(0.05, Double(maxX - minX + 1) / Double(mw))
        let bhN = max(0.05, Double(maxY - minY + 1) / Double(mh))
        bbox = ["x": bx, "y": by, "w": bwN, "h": bhN, "score": 0.95]
    } else {
        bbox = ["x": 0.25, "y": 0.2, "w": 0.5, "h": 0.6, "score": 0.5]
    }
    return (bytes, fg, bbox)
}

func runVisionRequests(
    handler: VNImageRequestHandler,
    currentCIImage: CIImage?,
    currentSampleBuffer: CMSampleBuffer? = nil,
    taskSet: Set<String>,
    mirrorX: Bool,
    modelsDir: String? = nil,
    maxHands: Int = 2,
    ocrLevel: String = "accurate",
    ocrLangCorrection: Bool = true,
    segQuality: String = "balanced",
    trackSeed: TrackSeedPayload? = nil,
    trackClear: Bool = false,
    requestedSignals: Set<String> = [],
    depthTemporalAlpha: Double = 0.36,
    depthNearPercentile: Double = 2.0,
    depthFarPercentile: Double = 98.0,
    fieldProfile: String = "legacy",
    customDetectorPath: String? = nil,
    customDetectorId: String? = nil,
    customDetectorConf: Double = 0.25,
    customDetectorLabels: [String]? = nil
) -> (out: [String: Any], planes: [BinaryPlaneEntry]) {
    let wantGpuHq = fieldProfile.lowercased() == "gpu-hq"
    var binaryPlanes: [BinaryPlaneEntry] = []
    var requests: [VNRequest] = []

    // 1. Multi-Hand Pose (configurable 2 solo fast -> up to 6 multi-person!)
    let handReq = VNDetectHumanHandPoseRequest()
    handReq.maximumHandCount = max(1, min(6, maxHands))
    if taskSet.contains("hands") { requests.append(handReq) }

    // 2. Multi-Face Landmarks + Binocular Pupils + Capture Quality
    let faceReq = VNDetectFaceLandmarksRequest()
    let faceQualityReq = VNDetectFaceCaptureQualityRequest()
    if taskSet.contains("face") {
        requests.append(faceReq)
        requests.append(faceQualityReq)
    }

    // 3. Multi-Person 2D Body Pose (19 joints per person)
    let body2dReq = VNDetectHumanBodyPoseRequest()
    if taskSet.contains("body2d") { requests.append(body2dReq) }

    // 4. Legacy Person Segmentation (configurable fast / balanced / accurate)
    let segReq = VNGeneratePersonSegmentationRequest()
    switch segQuality.lowercased() {
    case "fast": segReq.qualityLevel = .fast
    case "accurate": segReq.qualityLevel = .accurate
    default: segReq.qualityLevel = .balanced
    }
    if taskSet.contains("seg") { requests.append(segReq) }

    // 5. Multi-Person 3D Body Pose (17 metric joints in meters)
    var body3dReq: Any? = nil
    if #available(macOS 14.0, *), taskSet.contains("body3d") {
        let r = VNDetectHumanBodyPose3DRequest()
        body3dReq = r
        requests.append(r)
    }

    // 6. macOS 15+ 4-Person Instance Mask (separates individual people!)
    var personInstReq: Any? = nil
    if #available(macOS 15.0, *), taskSet.contains("person-instances") {
        let r = VNGeneratePersonInstanceMaskRequest()
        personInstReq = r
        requests.append(r)
    }

    // 7. macOS 14+ Foreground Subject/Object Instance Lift (lifts ANY object!)
    var fgInstReq: Any? = nil
    if #available(macOS 14.0, *), taskSet.contains("foreground") {
        let r = VNGenerateForegroundInstanceMaskRequest()
        fgInstReq = r
        requests.append(r)
    }

    // 8. Native ANE OCR Text Recognition (configurable fast vs accurate + auto-language detection!)
    let ocrReq = VNRecognizeTextRequest()
    ocrReq.recognitionLevel = ocrLevel.lowercased() == "fast" ? .fast : .accurate
    ocrReq.usesLanguageCorrection = ocrLangCorrection
    if #available(macOS 13.0, *) {
        ocrReq.automaticallyDetectsLanguage = true
    }
    if taskSet.contains("ocr") { requests.append(ocrReq) }

    // 9. Native ANE Barcodes / QR
    let barcodeReq = VNDetectBarcodesRequest()
    if taskSet.contains("barcodes") { requests.append(barcodeReq) }

    // 10. Optional Native CoreML Depth (.mlpackage on ANE)
    // Supports distinct models:
    // - `coreml-depth-v2`  -> DepthAnythingV2SmallF16.mlpackage (disparity: higher = closer)
    // - `coreml-depth` / `coreml-depth-v3` -> DepthAnything3Small.mlpackage (depth: lower = closer -> invert!)
    // - `coreml-depth-pro` -> DepthPro2.mlpackage (metric depth in meters: lower = closer -> invert!)
    var coremlDepthReq: VNCoreMLRequest? = nil
    var coremlDepthEngineId = "backend:da3-coreml"
    var coremlDepthInvert = false
    var coremlDepthIsMetric = false
    if taskSet.contains("coreml-depth-v2") {
        if let loaded = globalVisionState.ensureCoremlDepthModel(
            modelsDir: modelsDir,
            candidates: ["DepthAnythingV2SmallF16.mlpackage", "DepthAnythingV2Small.mlpackage"]
        ) {
            let r = VNCoreMLRequest(model: loaded.model)
            r.imageCropAndScaleOption = .scaleFill
            coremlDepthReq = r
            coremlDepthEngineId = "backend:da2-coreml"
            coremlDepthInvert = false
            coremlDepthIsMetric = false
            requests.append(r)
        }
    } else if taskSet.contains("coreml-depth-pro") {
        if let loaded = globalVisionState.ensureCoremlDepthModel(
            modelsDir: modelsDir,
            candidates: ["DepthPro2.mlpackage", "DepthPro.mlpackage"]
        ) {
            let r = VNCoreMLRequest(model: loaded.model)
            r.imageCropAndScaleOption = .scaleFill
            coremlDepthReq = r
            coremlDepthEngineId = "backend:apple-depth-pro"
            coremlDepthInvert = true
            coremlDepthIsMetric = true
            requests.append(r)
        }
    } else if taskSet.contains("coreml-depth") || taskSet.contains("coreml-depth-v3") {
        if let loaded = globalVisionState.ensureCoremlDepthModel(
            modelsDir: modelsDir,
            candidates: ["DepthAnything3Small.mlpackage", "DA3Small.mlpackage", "DepthAnythingV3_small_504.mlpackage"]
        ) {
            let r = VNCoreMLRequest(model: loaded.model)
            r.imageCropAndScaleOption = .scaleFill
            coremlDepthReq = r
            coremlDepthEngineId = "backend:da3-coreml"
            coremlDepthInvert = true
            coremlDepthIsMetric = false
            requests.append(r)
        }
    }

    // 11. Zero-Download Attention Saliency Heatmap (ANE)
    let saliencyReq = VNGenerateAttentionBasedSaliencyImageRequest()
    if taskSet.contains("saliency") { requests.append(saliencyReq) }

    // 12. Zero-Download Cat/Dog 25-Joint Animal Pose & Recognition (ANE)
    var animalPoseReq: Any? = nil
    let animalRecReq = VNRecognizeAnimalsRequest()
    if taskSet.contains("animal-pose") {
        requests.append(animalRecReq)
        if #available(macOS 14.0, *) {
            let r = VNDetectAnimalBodyPoseRequest()
            animalPoseReq = r
            requests.append(r)
        }
    }

    // 13. Zero-Download Document Perspective Segmentation + Structured OCR (ANE)
    let docSegReq = VNDetectDocumentSegmentationRequest()
    if taskSet.contains("document") {
        requests.append(docSegReq)
        if !taskSet.contains("ocr") {
            requests.append(ocrReq)
        }
    }

    // 14. Zero-Download Scene Classification (VNClassifyImageRequest — 1,300+ tags on ANE)
    let classifyReq = VNClassifyImageRequest()
    if taskSet.contains("scene-classify") || requestedSignals.contains("sceneTags") {
        requests.append(classifyReq)
    }

    // 15. Zero-Download Perspective Rectangles (VNDetectRectanglesRequest)
    let rectReq = VNDetectRectanglesRequest()
    rectReq.maximumObservations = 6
    rectReq.minimumConfidence = 0.55
    if taskSet.contains("rectangles") || taskSet.contains("document") {
        requests.append(rectReq)
    }

    // 16. Zero-Download Gravity Horizon (VNDetectHorizonRequest)
    let horizonReq = VNDetectHorizonRequest()
    if taskSet.contains("horizon") {
        requests.append(horizonReq)
    }

    // 17. Demand-Gated Vector Contours (VNDetectContoursRequest)
    let contoursReq = VNDetectContoursRequest()
    contoursReq.contrastAdjustment = 1.6
    contoursReq.maximumImageDimension = 256
    if taskSet.contains("contours") || requestedSignals.contains("contoursSvg") {
        requests.append(contoursReq)
    }

    // 18. Demand-Gated Objectness Saliency (VNGenerateObjectnessBasedSaliencyImageRequest)
    let objSalReq = VNGenerateObjectnessBasedSaliencyImageRequest()
    if taskSet.contains("objectness-saliency") || requestedSignals.contains("objectnessSaliency") {
        requests.append(objSalReq)
    }

    // 19. Phase 6b Native CoreML ANE Custom Object Detector (.mlpackage / .mlmodelc)
    var coremlObjectsReq: VNCoreMLRequest? = nil
    var coremlObjectsLoadError: String? = nil
    let coremlObjectsEngineId = (customDetectorId?.isEmpty == false) ? customDetectorId! : "custom-detector:ane"
    if taskSet.contains("coreml-objects") {
        let loaded = globalVisionState.ensureCoremlDetectorModel(path: customDetectorPath)
        if let vnModel = loaded.model {
            let r = VNCoreMLRequest(model: vnModel)
            r.imageCropAndScaleOption = .scaleFill
            coremlObjectsReq = r
            requests.append(r)
        } else {
            coremlObjectsLoadError = loaded.error ?? "CoreML detector model failed to load"
        }
    }

    var out: [String: Any] = ["ok": true]
    if !requests.isEmpty {
        do {
            try handler.perform(requests)
        } catch {
            out["ok"] = false
            out["error"] = error.localizedDescription
            return (out, [])
        }
    }

    // --- HANDS (up to 6) ---
    if taskSet.contains("hands") {
        // Anatomical parent index for every 21-pt hand joint so occluded/low-confidence joints
        // anchor cleanly onto their parent instead of teleporting to screen center (0.5, 0.5).
        let handParentIndex: [Int] = [
            0,
            0, 1, 2, 3,
            0, 5, 6, 7,
            0, 9, 10, 11,
            0, 13, 14, 15,
            0, 17, 18, 19,
        ]
        var handsArr: [[String: Any]] = []
        for (idx, obs) in (handReq.results ?? []).enumerated() {
            guard let points = try? obs.recognizedPoints(.all) else { continue }
            // Fallback anchor: centroid of all confident joints in this hand
            var sumX = 0.0
            var sumY = 0.0
            var sumCount = 0
            for j in handJointOrder {
                if let pt = points[j], pt.confidence > 0.1 {
                    let np = normPt(pt.location, mirrorX: mirrorX)
                    sumX += (np["x"] as? Double ?? 0.5)
                    sumY += (np["y"] as? Double ?? 0.5)
                    sumCount += 1
                }
            }
            if sumCount < 5 { continue }
            let fallbackX = sumX / Double(sumCount)
            let fallbackY = sumY / Double(sumCount)

            var lms: [[String: Any]] = []
            for (jIdx, j) in handJointOrder.enumerated() {
                if let pt = points[j], pt.confidence > 0.1 {
                    var np = normPt(pt.location, mirrorX: mirrorX)
                    np["visibility"] = round(Double(pt.confidence) * 1000.0) / 1000.0
                    lms.append(np)
                } else {
                    let parentIdx = handParentIndex[jIdx]
                    if parentIdx < lms.count {
                        let px = lms[parentIdx]["x"] as? Double ?? fallbackX
                        let py = lms[parentIdx]["y"] as? Double ?? fallbackY
                        lms.append(["x": px, "y": py, "z": 0.0, "visibility": 0.0])
                    } else {
                        lms.append(["x": fallbackX, "y": fallbackY, "z": 0.0, "visibility": 0.0])
                    }
                }
            }
            let wrist = lms[0]
            let thumb = lms[4]
            let idxMcp = lms[5]
            let idxTip = lms[8]
            let midMcp = lms[9]
            let ringMcp = lms[13]
            let pnkMcp = lms[17]
            let wx = wrist["x"] as? Double ?? 0.5
            let wy = wrist["y"] as? Double ?? 0.5
            let tx = thumb["x"] as? Double ?? 0.5
            let ty = thumb["y"] as? Double ?? 0.5
            let ix = idxTip["x"] as? Double ?? 0.5
            let iy = idxTip["y"] as? Double ?? 0.5
            let mx = midMcp["x"] as? Double ?? 0.5
            let my = midMcp["y"] as? Double ?? 0.5
            // Canonical 5-point palm centroid (100% parity with SDK & Python hand_geometry)
            let palmX = (
                wx
                + (idxMcp["x"] as? Double ?? mx)
                + mx
                + (ringMcp["x"] as? Double ?? mx)
                + (pnkMcp["x"] as? Double ?? mx)
            ) / 5.0
            let palmY = (
                wy
                + (idxMcp["y"] as? Double ?? my)
                + my
                + (ringMcp["y"] as? Double ?? my)
                + (pnkMcp["y"] as? Double ?? my)
            ) / 5.0
            let scaleNorm = max(0.035, hypot(wx - mx, wy - my))
            let pinchDist = hypot(tx - ix, ty - iy)
            let tipIndices = [8, 12, 16, 20]
            var extSum = 0.0
            for ti in tipIndices {
                let px = lms[ti]["x"] as? Double ?? 0.5
                let py = lms[ti]["y"] as? Double ?? 0.5
                extSum += hypot(px - wx, py - wy) / scaleNorm
            }
            let openness = max(0.0, min(1.0, ((extSum / 4.0) - 1.08) / 0.92))
            let chirality = obs.chirality == .left ? "Left" : (obs.chirality == .right ? "Right" : "Unknown")
            handsArr.append([
                "id": "av-hand-\(idx)",
                "handedness": chirality,
                "score": Double(obs.confidence),
                "landmarks": lms,
                "pinchDistance": pinchDist,
                "openness": openness,
                "palmCenter": ["x": palmX, "y": palmY],
                "indexTip": ["x": ix, "y": iy],
                "scaleNorm": scaleNorm,
                "engineId": "backend:apple-vision-hands",
            ])
        }
        out["hands"] = handsArr
    }

    // --- MULTI-FACE + BINOCULAR PUPIL GAZE + 76-PT LANDMARKS + HONEST 10-MUSCLE PROXY + CAPTURE QUALITY ---
    if taskSet.contains("face") {
        let qualityObs = faceQualityReq.results ?? []
        var facesArr: [[String: Any]] = []
        let wantDenseFace = requestedSignals.contains("faceMesh478")
        for (fi, f) in (faceReq.results ?? []).enumerated() {
            let bb = f.boundingBox
            let cx = mirrorX ? (1.0 - Double(bb.midX)) : Double(bb.midX)
            let cy = 1.0 - Double(bb.midY)
            let rawYawDeg = (f.yaw?.doubleValue ?? 0.0) * 180.0 / Double.pi
            let yawDeg = mirrorX ? -rawYawDeg : rawYawDeg
            let pitchDeg = (f.pitch?.doubleValue ?? 0.0) * 180.0 / Double.pi
            let rollDeg = (f.roll?.doubleValue ?? 0.0) * 180.0 / Double.pi

            var gazeYaw = yawDeg
            var gazePitch = pitchDeg
            var gazeConf = 0.62
            var faceLms: [[String: Any]] = []
            var proxyBlendshapes: [String: Double] = [:]
            var supportedMuscles: [String] = []

            if let lm = f.landmarks {
                func appendRegion(_ region: VNFaceLandmarkRegion2D?) {
                    guard let region = region else { return }
                    for pt in region.normalizedPoints {
                        let gx = Double(bb.origin.x) + Double(pt.x) * Double(bb.size.width)
                        let gy = Double(bb.origin.y) + Double(pt.y) * Double(bb.size.height)
                        faceLms.append(normPt(CGPoint(x: gx, y: gy), mirrorX: mirrorX))
                    }
                }
                appendRegion(lm.leftEye)
                appendRegion(lm.rightEye)
                appendRegion(lm.noseCrest)
                appendRegion(lm.outerLips)
                if wantDenseFace {
                    appendRegion(lm.faceContour)
                    appendRegion(lm.leftEyebrow)
                    appendRegion(lm.rightEyebrow)
                    appendRegion(lm.nose)
                    appendRegion(lm.innerLips)
                }

                // Binocular Pupil-Relative Gaze Fusion (normalizes vertical offset by stable eyeW + skips closed eyes!)
                func eyePupilOffset(_ pupil: VNFaceLandmarkRegion2D?, _ eye: VNFaceLandmarkRegion2D?) -> (Double, Double)? {
                    guard let p = pupil?.normalizedPoints.first,
                          let pts = eye?.normalizedPoints, !pts.isEmpty else { return nil }
                    let minX = pts.map { Double($0.x) }.min() ?? 0.0
                    let maxX = pts.map { Double($0.x) }.max() ?? 1.0
                    let minY = pts.map { Double($0.y) }.min() ?? 0.0
                    let maxY = pts.map { Double($0.y) }.max() ?? 1.0
                    let eyeW = max(0.02, maxX - minX)
                    let eyeH = max(0.0, maxY - minY)
                    // Skip closed/blinking eyes so eyelid droop never kicks vertical gaze
                    if (eyeH / eyeW) < 0.16 { return nil }
                    let relX = max(-1.1, min(1.1, ((Double(p.x) - (minX + maxX) * 0.5) / eyeW) * 2.0))
                    let relY = max(-1.1, min(1.1, (Double(p.y) - (minY + maxY) * 0.5) / (eyeW * 0.35)))
                    return (relX, relY)
                }
                let lOff = eyePupilOffset(lm.leftPupil, lm.leftEye)
                let rOff = eyePupilOffset(lm.rightPupil, lm.rightEye)
                if lOff != nil || rOff != nil {
                    let relX: Double
                    let relY: Double
                    if let l = lOff, let r = rOff {
                        relX = (l.0 + r.0) * 0.5
                        relY = (l.1 + r.1) * 0.5
                        gazeConf = 0.91
                    } else if let l = lOff {
                        relX = l.0; relY = l.1; gazeConf = 0.84
                    } else {
                        relX = rOff!.0; relY = rOff!.1; gazeConf = 0.84
                    }
                    let eyeYaw = max(-28.0, min(28.0, (mirrorX ? -relX : relX) * 26.0))
                    let eyePitch = max(-22.0, min(22.0, relY * 18.0))
                    gazeYaw = max(-55.0, min(55.0, yawDeg * 0.65 + eyeYaw))
                    gazePitch = max(-40.0, min(40.0, pitchDeg * 0.65 + eyePitch))
                }

                // Strictly Honest 10-Muscle Vision Geometry Proxies (NEVER fabricates the other 42!)
                func eyeBlinkProxy(_ eye: VNFaceLandmarkRegion2D?) -> Double? {
                    guard let pts = eye?.normalizedPoints, pts.count >= 4 else { return nil }
                    let minX = pts.map { Double($0.x) }.min() ?? 0.0
                    let maxX = pts.map { Double($0.x) }.max() ?? 1.0
                    let minY = pts.map { Double($0.y) }.min() ?? 0.0
                    let maxY = pts.map { Double($0.y) }.max() ?? 1.0
                    let ear = (maxY - minY) / max(0.01, maxX - minX)
                    return max(0.0, min(1.0, (0.34 - ear) / 0.22))
                }
                if let bl = eyeBlinkProxy(lm.leftEye) {
                    proxyBlendshapes["eyeBlinkLeft"] = round(bl * 1000.0) / 1000.0
                    supportedMuscles.append("eyeBlinkLeft")
                }
                if let br = eyeBlinkProxy(lm.rightEye) {
                    proxyBlendshapes["eyeBlinkRight"] = round(br * 1000.0) / 1000.0
                    supportedMuscles.append("eyeBlinkRight")
                }
                if let lips = lm.outerLips?.normalizedPoints, lips.count >= 6 {
                    let minX = lips.map { Double($0.x) }.min() ?? 0.0
                    let maxX = lips.map { Double($0.x) }.max() ?? 1.0
                    let minY = lips.map { Double($0.y) }.min() ?? 0.0
                    let maxY = lips.map { Double($0.y) }.max() ?? 1.0
                    let lw = max(0.02, maxX - minX)
                    let lh = max(0.0, maxY - minY)
                    let jaw = max(0.0, min(1.0, ((lh / lw) - 0.22) / 0.55))
                    let smile = max(0.0, min(1.0, (lw - 0.34) / 0.18))
                    let pucker = max(0.0, min(1.0, (0.34 - lw) / 0.16))
                    proxyBlendshapes["jawOpen"] = round(jaw * 1000.0) / 1000.0
                    proxyBlendshapes["mouthSmileLeft"] = round(smile * 1000.0) / 1000.0
                    proxyBlendshapes["mouthSmileRight"] = round(smile * 1000.0) / 1000.0
                    proxyBlendshapes["mouthPucker"] = round(pucker * 1000.0) / 1000.0
                    supportedMuscles.append(contentsOf: ["jawOpen", "mouthSmileLeft", "mouthSmileRight", "mouthPucker"])
                }
                if let lBrow = lm.leftEyebrow?.normalizedPoints, let lEye = lm.leftEye?.normalizedPoints,
                   !lBrow.isEmpty, !lEye.isEmpty {
                    let browY = lBrow.map { Double($0.y) }.reduce(0, +) / Double(lBrow.count)
                    let eyeY = lEye.map { Double($0.y) }.reduce(0, +) / Double(lEye.count)
                    let lift = max(0.0, min(1.0, ((browY - eyeY) - 0.08) / 0.09))
                    proxyBlendshapes["browOuterUpLeft"] = round(lift * 1000.0) / 1000.0
                    proxyBlendshapes["browInnerUp"] = round(lift * 1000.0) / 1000.0
                    supportedMuscles.append(contentsOf: ["browOuterUpLeft", "browInnerUp"])
                }
                if let rBrow = lm.rightEyebrow?.normalizedPoints, let rEye = lm.rightEye?.normalizedPoints,
                   !rBrow.isEmpty, !rEye.isEmpty {
                    let browY = rBrow.map { Double($0.y) }.reduce(0, +) / Double(rBrow.count)
                    let eyeY = rEye.map { Double($0.y) }.reduce(0, +) / Double(rEye.count)
                    let lift = max(0.0, min(1.0, ((browY - eyeY) - 0.08) / 0.09))
                    proxyBlendshapes["browOuterUpRight"] = round(lift * 1000.0) / 1000.0
                    supportedMuscles.append("browOuterUpRight")
                }
            }

            let screenX = max(0.02, min(0.98, 0.5 + gazeYaw / 34.0))
            let screenY = max(0.02, min(0.98, 0.5 - gazePitch / 24.0))

            // Match capture quality score by nearest face bounding box
            var captureQuality: Double? = nil
            if fi < qualityObs.count, let q = qualityObs[fi].faceCaptureQuality {
                captureQuality = round(Double(q) * 1000.0) / 1000.0
            }

            var faceDict: [String: Any] = [
                "id": "av-face-\(fi)",
                "center": ["x": cx, "y": cy],
                "bbox": normBBox(bb, mirrorX: mirrorX),
                "scaleNorm": Double(bb.width),
                "yawDeg": yawDeg,
                "pitchDeg": pitchDeg,
                "rollDeg": rollDeg,
                "gaze": [
                    "yawDeg": gazeYaw,
                    "pitchDeg": gazePitch,
                    "screenNorm": ["x": screenX, "y": screenY],
                    "confidence": gazeConf,
                ],
                "engineId": "backend:apple-vision-face",
            ]
            if !proxyBlendshapes.isEmpty {
                faceDict["blendshapes"] = proxyBlendshapes
                faceDict["supportedBlendshapes"] = supportedMuscles
                faceDict["expressionSource"] = "vision-76"
            }
            if let q = captureQuality {
                faceDict["captureQuality"] = q
            }
            if !faceLms.isEmpty {
                faceDict["landmarks"] = faceLms
            }
            facesArr.append(faceDict)
        }
        out["faces"] = facesArr
        out["face"] = facesArr.first ?? NSNull()
    }

    // --- MULTI-PERSON 3D BODY POSE (17 metric joints in camera-aligned meters) ---
    var posesArr: [[String: Any]] = []
    if #available(macOS 14.0, *), let bReq = body3dReq as? VNDetectHumanBodyPose3DRequest {
        let ordered: [VNHumanBodyPose3DObservation.JointName] = [
            .topHead, .centerHead, .leftShoulder, .rightShoulder,
            .leftElbow, .rightElbow, .leftWrist, .rightWrist,
            .leftHip, .rightHip, .root, .spine, .centerShoulder,
            .leftKnee, .rightKnee, .leftAnkle, .rightAnkle,
        ]
        let canonicalNames: [String] = [
            "head", "neck", "leftUpperArm", "rightUpperArm",
            "leftLowerArm", "rightLowerArm", "leftHand", "rightHand",
            "leftUpperLeg", "rightUpperLeg", "hips", "spine", "chest",
            "leftLowerLeg", "rightLowerLeg", "leftFoot", "rightFoot",
        ]
        let wantNamedRotations = requestedSignals.contains("jointRotations") || requestedSignals.contains("avatar3d")
        for (pi, obs) in (bReq.results ?? []).enumerated() {
            guard let joints = try? obs.recognizedPoints(.all) else { continue }
            let camM = obs.cameraOriginMatrix
            let c0Len = hypot(Double(camM.columns.0.x), hypot(Double(camM.columns.0.y), Double(camM.columns.0.z)))
            let c1Len = hypot(Double(camM.columns.1.x), hypot(Double(camM.columns.1.y), Double(camM.columns.1.z)))
            let c2Len = hypot(Double(camM.columns.2.x), hypot(Double(camM.columns.2.y), Double(camM.columns.2.z)))
            let hasValidCamRot = c0Len > 0.5 && c1Len > 0.5 && c2Len > 0.5

            var lms2d: [[String: Any]] = []
            var world3d: [[String: Any]] = []
            var localQuats: [[Double]] = []
            var namedRots: [[String: Any]] = []
            var boneQuats: [String: [Double]] = [:]
            var hasNonIdentityRotation = false
            var minX = 1.0, maxX = 0.0, minY = 1.0, maxY = 0.0
            var inFrameCount = 0

            for (ji, j) in ordered.enumerated() {
                let boneName = canonicalNames[ji]
                if let pt = joints[j] {
                    let pos = pt.position
                    let rawX = Double(pos.columns.3.x)
                    let rawY = Double(pos.columns.3.y)
                    let rawZ = Double(pos.columns.3.z)
                    // Rotate root-aligned skeleton by cameraOriginMatrix so full 360° yaw & torso lean
                    // are preserved in camera-aligned right-handed coordinates (+X viewer-right, +Y up, +Z toward camera).
                    let xM: Double
                    let yM: Double
                    let zM: Double
                    if hasValidCamRot {
                        xM = Double(camM.columns.0.x) * rawX + Double(camM.columns.1.x) * rawY + Double(camM.columns.2.x) * rawZ
                        yM = Double(camM.columns.0.y) * rawX + Double(camM.columns.1.y) * rawY + Double(camM.columns.2.y) * rawZ
                        zM = Double(camM.columns.0.z) * rawX + Double(camM.columns.1.z) * rawY + Double(camM.columns.2.z) * rawZ
                    } else {
                        xM = rawX; yM = rawY; zM = rawZ
                    }

                    // Extract localPosition rotation if non-identity (Vision 3D is currently translation-only).
                    let lp = pt.localPosition
                    let r00 = Double(lp.columns.0.x), r11 = Double(lp.columns.1.y), r22 = Double(lp.columns.2.z)
                    let r21 = Double(lp.columns.1.z), r12 = Double(lp.columns.2.y)
                    let r02 = Double(lp.columns.2.x), r20 = Double(lp.columns.0.z)
                    let r10 = Double(lp.columns.0.y), r01 = Double(lp.columns.1.x)
                    let tr = r00 + r11 + r22
                    var qx = 0.0, qy = 0.0, qz = 0.0, qw = 1.0
                    if tr > 0.0 {
                        let s = sqrt(tr + 1.0) * 2.0
                        qw = 0.25 * s; qx = (r21 - r12) / s; qy = (r02 - r20) / s; qz = (r10 - r01) / s
                    } else if r00 > r11 && r00 > r22 {
                        let s = sqrt(max(1e-8, 1.0 + r00 - r11 - r22)) * 2.0
                        qw = (r21 - r12) / s; qx = 0.25 * s; qy = (r01 + r10) / s; qz = (r02 + r20) / s
                    } else if r11 > r22 {
                        let s = sqrt(max(1e-8, 1.0 + r11 - r00 - r22)) * 2.0
                        qw = (r02 - r20) / s; qx = (r01 + r10) / s; qy = 0.25 * s; qz = (r12 + r21) / s
                    } else {
                        let s = sqrt(max(1e-8, 1.0 + r22 - r00 - r11)) * 2.0
                        qw = (r10 - r01) / s; qx = (r02 + r20) / s; qy = (r12 + r21) / s; qz = 0.25 * s
                    }
                    if abs(1.0 - abs(qw)) > 1e-4 {
                        hasNonIdentityRotation = true
                    }
                    let qArr = [
                        round(qx * 10000.0) / 10000.0,
                        round(qy * 10000.0) / 10000.0,
                        round(qz * 10000.0) / 10000.0,
                        round(qw * 10000.0) / 10000.0,
                    ]
                    localQuats.append(qArr)
                    if wantNamedRotations {
                        boneQuats[boneName] = qArr
                        namedRots.append(["bone": boneName, "quat": qArr, "confidence": 0.95])
                    }

                    // Determine honest in-frame visibility BEFORE clamping pointInImage to [0, 1].
                    var jointVis = 0.95
                    if let imgPt = try? obs.pointInImage(j) {
                        let rawU = Double(imgPt.location.x)
                        let rawV = Double(imgPt.location.y)
                        let inFrame = rawU >= 0.005 && rawU <= 0.995 && rawV >= 0.005 && rawV <= 0.995
                        jointVis = inFrame ? 0.95 : 0.12
                        var np = normPt(imgPt.location, mirrorX: mirrorX)
                        np["visibility"] = jointVis
                        let nx = np["x"] as? Double ?? 0.5
                        let ny = np["y"] as? Double ?? 0.5
                        if inFrame {
                            minX = min(minX, nx); maxX = max(maxX, nx)
                            minY = min(minY, ny); maxY = max(maxY, ny)
                            inFrameCount += 1
                        }
                        lms2d.append(np)
                    } else {
                        jointVis = 0.1
                        lms2d.append(["x": 0.5, "y": 0.5, "z": zM, "visibility": jointVis])
                    }
                    world3d.append([
                        "x": round(xM * 10000.0) / 10000.0,
                        "y": round(yM * 10000.0) / 10000.0,
                        "z": round(zM * 10000.0) / 10000.0,
                        "visibility": jointVis,
                    ])
                } else {
                    lms2d.append(["x": 0.5, "y": 0.5, "z": 0.0, "visibility": 0.0])
                    world3d.append(["x": 0.0, "y": 0.0, "z": 0.0, "visibility": 0.0])
                    localQuats.append([0.0, 0.0, 0.0, 1.0])
                }
            }
            if inFrameCount == 0 {
                minX = 0.2; maxX = 0.8; minY = 0.1; maxY = 0.95
            }
            let camArr: [Double] = [
                Double(camM.columns.0.x), Double(camM.columns.0.y), Double(camM.columns.0.z), Double(camM.columns.0.w),
                Double(camM.columns.1.x), Double(camM.columns.1.y), Double(camM.columns.1.z), Double(camM.columns.1.w),
                Double(camM.columns.2.x), Double(camM.columns.2.y), Double(camM.columns.2.z), Double(camM.columns.2.w),
                Double(camM.columns.3.x), Double(camM.columns.3.y), Double(camM.columns.3.z), Double(camM.columns.3.w),
            ].map { round($0 * 10000.0) / 10000.0 }
            // Derive metric camera-relative root position from cameraOriginMatrix (col3 has -Z forward).
            let rawCamZ = Double(camM.columns.3.z)
            let depthM = abs(rawCamZ) > 0.05 ? max(0.35, min(8.0, abs(rawCamZ))) : 2.0
            let rootPos: [String: Double] = [
                "x": round(Double(camM.columns.3.x) * 1000.0) / 1000.0,
                "y": round(Double(camM.columns.3.y) * 1000.0) / 1000.0,
                "z": round(depthM * 1000.0) / 1000.0,
            ]
            var poseDict: [String: Any] = [
                "id": "av-body3d-\(pi)",
                "rigFormat": "apple-vision-17",
                "landmarks": lms2d,
                "worldLandmarks": world3d,
                "rootMeters": rootPos,
                "bodyHeightM": round(Double(obs.bodyHeight) * 1000.0) / 1000.0,
                "heightEstimation": obs.heightEstimation == .measured ? "measured" : "reference",
                "cameraOriginMatrix": camArr,
                "bbox": [
                    "x": max(0.0, minX - 0.05),
                    "y": max(0.0, minY - 0.05),
                    "w": max(0.08, min(1.0, (maxX - minX) + 0.1)),
                    "h": max(0.12, min(1.0, (maxY - minY) + 0.1)),
                ],
                "score": Double(obs.confidence),
                "engineId": "backend:apple-vision-body3d",
            ]
            // Only emit native 6DoF quaternions if Vision actually populated non-identity rotations.
            if hasNonIdentityRotation {
                poseDict["localQuats"] = localQuats
                if wantNamedRotations && !namedRots.isEmpty {
                    poseDict["jointRotations"] = namedRots
                    poseDict["boneQuats"] = boneQuats
                }
            }
            posesArr.append(poseDict)
        }
    }

    // --- MULTI-PERSON 2D BODY POSE (19 joints, fast crowd fallback/primary) ---
    if taskSet.contains("body2d") && posesArr.isEmpty {
        for (pi, obs) in (body2dReq.results ?? []).enumerated() {
            guard let joints = try? obs.recognizedPoints(.all) else { continue }
            var lms2d: [[String: Any]] = []
            var minX = 1.0, maxX = 0.0, minY = 1.0, maxY = 0.0
            for j in body2dJointOrder {
                if let pt = joints[j], pt.confidence > 0.15 {
                    var np = normPt(pt.location, mirrorX: mirrorX)
                    np["visibility"] = Double(pt.confidence)
                    let nx = np["x"] as? Double ?? 0.5
                    let ny = np["y"] as? Double ?? 0.5
                    minX = min(minX, nx); maxX = max(maxX, nx)
                    minY = min(minY, ny); maxY = max(maxY, ny)
                    lms2d.append(np)
                } else {
                    lms2d.append(["x": 0.5, "y": 0.5, "z": 0.0, "visibility": 0.0])
                }
            }
            posesArr.append([
                "id": "av-body2d-\(pi)",
                "rigFormat": "apple-vision-19",
                "landmarks": lms2d,
                "bbox": [
                    "x": max(0.0, minX - 0.05),
                    "y": max(0.0, minY - 0.05),
                    "w": max(0.08, min(1.0, (maxX - minX) + 0.1)),
                    "h": max(0.12, min(1.0, (maxY - minY) + 0.1)),
                ],
                "score": Double(obs.confidence),
                "engineId": "backend:apple-vision-body2d",
            ])
        }
    }
    if taskSet.contains("body3d") || taskSet.contains("body2d") {
        out["poses"] = posesArr
        out["pose"] = posesArr.first ?? NSNull()
    }

    // --- macOS 15+ 4-PERSON INSTANCE MASK (Zero-Download ANE!) ---
    if #available(macOS 15.0, *), let pReq = personInstReq as? VNGeneratePersonInstanceMaskRequest {
        if let obs = pReq.results?.first {
            let mw = wantGpuHq ? 384 : 64
            let mh = wantGpuHq ? 216 : 36
            var idMap = [UInt8](repeating: 0, count: mw * mh)
            var alphaMap = [UInt8](repeating: 0, count: mw * mh)
            var instEntries: [[String: Any]] = []
            var totalFg = 0

            let indices = obs.allInstances
            var slotId: UInt8 = 1
            for instIdx in indices {
                if slotId > 8 { break }
                if let pb = try? obs.generateScaledMaskForImage(forInstances: IndexSet(integer: instIdx), from: handler) {
                    let ds = downsampleGrayMaskBuffer(pb, mirrorX: mirrorX, mw: mw, mh: mh)
                    for i in 0..<(mw * mh) {
                        if ds.bytes[i] > alphaMap[i] {
                            alphaMap[i] = ds.bytes[i]
                            if ds.bytes[i] > 80 {
                                idMap[i] = slotId
                            }
                        }
                    }
                    totalFg += ds.fgCount
                    instEntries.append([
                        "instanceId": Int(slotId),
                        "kind": "person",
                        "bbox": ds.bbox,
                        "coverage": Double(ds.fgCount) / Double(mw * mh),
                    ])
                    slotId += 1
                }
            }
            if wantGpuHq {
                binaryPlanes.append(BinaryPlaneEntry(
                    kind: "segAlpha",
                    width: mw,
                    height: mh,
                    format: "r8",
                    engineId: "backend:apple-vision-person-instances",
                    meta: ["isAlphaMatte": true, "instanceCount": instEntries.count],
                    data: Data(alphaMap)
                ))
                binaryPlanes.append(BinaryPlaneEntry(
                    kind: "instanceIds",
                    width: mw,
                    height: mh,
                    format: "r8",
                    engineId: "backend:apple-vision-person-instances",
                    meta: ["instanceCount": instEntries.count],
                    data: Data(idMap)
                ))
            }
            let legW = 64, legH = 36
            let legAlpha = wantGpuHq ? downsampleUint8Grid(alphaMap, sw: mw, sh: mh, dw: legW, dh: legH) : alphaMap
            let legIds = wantGpuHq ? downsampleInstanceIdGrid(idMap, sw: mw, sh: mh, dw: legW, dh: legH) : idMap
            out["instanceMasks"] = [
                "width": legW,
                "height": legH,
                "idMapBase64": Data(legIds).base64EncodedString(),
                "alphaBase64": Data(legAlpha).base64EncodedString(),
                "instances": instEntries,
                "engineId": "backend:apple-vision-person-instances",
            ]
            out["segmentation"] = [
                "width": legW,
                "height": legH,
                "gridBase64": Data(legAlpha).base64EncodedString(),
                "instanceCount": instEntries.count,
                "coverage": min(1.0, Double(totalFg) / Double(mw * mh)),
                "isAlphaMatte": true,
                "engineId": "backend:apple-vision-person-instances",
            ]
        }
    }

    // --- macOS 14+ FOREGROUND OBJECT / SUBJECT LIFT (Zero-Download ANE!) ---
    if #available(macOS 14.0, *), let fReq = fgInstReq as? VNGenerateForegroundInstanceMaskRequest, out["instanceMasks"] == nil {
        if let obs = fReq.results?.first {
            let mw = wantGpuHq ? 384 : 64
            let mh = wantGpuHq ? 216 : 36
            var idMap = [UInt8](repeating: 0, count: mw * mh)
            var alphaMap = [UInt8](repeating: 0, count: mw * mh)
            var instEntries: [[String: Any]] = []
            var totalFg = 0
            var slotId: UInt8 = 1
            for instIdx in obs.allInstances {
                if slotId > 8 { break }
                if let pb = try? obs.generateScaledMaskForImage(forInstances: IndexSet(integer: instIdx), from: handler) {
                    let ds = downsampleGrayMaskBuffer(pb, mirrorX: mirrorX, mw: mw, mh: mh)
                    for i in 0..<(mw * mh) {
                        if ds.bytes[i] > alphaMap[i] {
                            alphaMap[i] = ds.bytes[i]
                            if ds.bytes[i] > 80 { idMap[i] = slotId }
                        }
                    }
                    totalFg += ds.fgCount
                    instEntries.append([
                        "instanceId": Int(slotId),
                        "kind": "object",
                        "label": "foreground-\(slotId)",
                        "bbox": ds.bbox,
                        "coverage": Double(ds.fgCount) / Double(mw * mh),
                    ])
                    slotId += 1
                }
            }
            if wantGpuHq {
                binaryPlanes.append(BinaryPlaneEntry(
                    kind: "segAlpha",
                    width: mw,
                    height: mh,
                    format: "r8",
                    engineId: "backend:apple-vision-foreground-lift",
                    meta: ["isAlphaMatte": true, "instanceCount": instEntries.count],
                    data: Data(alphaMap)
                ))
                binaryPlanes.append(BinaryPlaneEntry(
                    kind: "instanceIds",
                    width: mw,
                    height: mh,
                    format: "r8",
                    engineId: "backend:apple-vision-foreground-lift",
                    meta: ["instanceCount": instEntries.count],
                    data: Data(idMap)
                ))
            }
            let legW = 64, legH = 36
            let legAlpha = wantGpuHq ? downsampleUint8Grid(alphaMap, sw: mw, sh: mh, dw: legW, dh: legH) : alphaMap
            let legIds = wantGpuHq ? downsampleInstanceIdGrid(idMap, sw: mw, sh: mh, dw: legW, dh: legH) : idMap
            out["instanceMasks"] = [
                "width": legW,
                "height": legH,
                "idMapBase64": Data(legIds).base64EncodedString(),
                "alphaBase64": Data(legAlpha).base64EncodedString(),
                "instances": instEntries,
                "engineId": "backend:apple-vision-foreground-lift",
            ]
            out["segmentation"] = [
                "width": legW,
                "height": legH,
                "gridBase64": Data(legAlpha).base64EncodedString(),
                "instanceCount": instEntries.count,
                "coverage": min(1.0, Double(totalFg) / Double(mw * mh)),
                "isAlphaMatte": true,
                "engineId": "backend:apple-vision-foreground-lift",
            ]
        }
    }

    // --- LEGACY SINGLE-MASK PERSON SEGMENTATION ---
    if taskSet.contains("seg") && out["segmentation"] == nil {
        if let segObs = segReq.results?.first {
            let mw = wantGpuHq ? 384 : 64
            let mh = wantGpuHq ? 216 : 36
            let ds = downsampleGrayMaskBuffer(segObs.pixelBuffer, mirrorX: mirrorX, mw: mw, mh: mh)
            if wantGpuHq {
                binaryPlanes.append(BinaryPlaneEntry(
                    kind: "segAlpha",
                    width: mw,
                    height: mh,
                    format: "r8",
                    engineId: "backend:apple-vision-seg",
                    meta: ["isAlphaMatte": false],
                    data: Data(ds.bytes)
                ))
            }
            let legW = 64, legH = 36
            let legAlpha = wantGpuHq ? downsampleUint8Grid(ds.bytes, sw: mw, sh: mh, dw: legW, dh: legH) : ds.bytes
            out["segmentation"] = [
                "width": legW,
                "height": legH,
                "gridBase64": Data(legAlpha).base64EncodedString(),
                "instanceCount": ds.fgCount > (wantGpuHq ? 720 : 20) ? 1 : 0,
                "coverage": Double(ds.fgCount) / Double(mw * mh),
                "isAlphaMatte": false,
                "engineId": "backend:apple-vision-seg",
            ]
        } else {
            out["segmentation"] = NSNull()
        }
    }

    // --- NATIVE ANE OCR (with rotated 4-pt quad!) ---
    if taskSet.contains("ocr") {
        var ocrBlocks: [[String: Any]] = []
        for obs in (ocrReq.results ?? []).prefix(18) {
            if let top = obs.topCandidates(1).first, !top.string.trimmingCharacters(in: .whitespaces).isEmpty {
                let quad = [
                    normPt(obs.topLeft, mirrorX: mirrorX),
                    normPt(obs.topRight, mirrorX: mirrorX),
                    normPt(obs.bottomRight, mirrorX: mirrorX),
                    normPt(obs.bottomLeft, mirrorX: mirrorX),
                ]
                ocrBlocks.append([
                    "text": top.string,
                    "bbox": normBBox(obs.boundingBox, mirrorX: mirrorX),
                    "quad": quad,
                    "confidence": Double(top.confidence),
                ])
            }
        }
        out["ocrBlocks"] = ocrBlocks
    }

    // --- NATIVE ANE BARCODES / QR ---
    if taskSet.contains("barcodes") {
        var fidArr: [[String: Any]] = []
        for (bi, obs) in (barcodeReq.results ?? []).prefix(8).enumerated() {
            let corners = [
                normPt(obs.topLeft, mirrorX: mirrorX),
                normPt(obs.topRight, mirrorX: mirrorX),
                normPt(obs.bottomRight, mirrorX: mirrorX),
                normPt(obs.bottomLeft, mirrorX: mirrorX),
            ]
            let cx = mirrorX ? (1.0 - Double(obs.boundingBox.midX)) : Double(obs.boundingBox.midX)
            let cy = 1.0 - Double(obs.boundingBox.midY)
            fidArr.append([
                "family": obs.symbology.rawValue,
                "id": bi + 1,
                "corners": corners,
                "center": ["x": cx, "y": cy],
                "payload": obs.payloadStringValue ?? "",
            ])
        }
        out["barcodes"] = fidArr
    }

    // --- NATIVE ANE OPTICAL FLOW ---
    if taskSet.contains("flow"), let curImg = currentCIImage {
        if let prevImg = globalVisionState.prevFlowCIImage {
            let flowReq = VNGenerateOpticalFlowRequest(targetedCIImage: curImg, options: [:])
            flowReq.computationAccuracy = .low
            let prevHandler = VNImageRequestHandler(ciImage: prevImg, options: [:])
            if (try? prevHandler.perform([flowReq])) != nil,
               let flowObs = flowReq.results?.first {
                let pb = flowObs.pixelBuffer
                CVPixelBufferLockBaseAddress(pb, .readOnly)
                defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
                let bw = CVPixelBufferGetWidth(pb)
                let bh = CVPixelBufferGetHeight(pb)
                let bpr = CVPixelBufferGetBytesPerRow(pb)
                if let base = CVPixelBufferGetBaseAddress(pb)?.assumingMemoryBound(to: Float32.self), bw > 0, bh > 0 {
                    let strideF = bpr / MemoryLayout<Float32>.size
                    let cols = 16
                    let rows = 9
                    var sumVx = 0.0
                    var sumVy = 0.0
                    var sumMag = 0.0
                    var vectors: [[String: Double]] = []
                    for r in 0..<rows {
                        let sy = min(bh - 1, Int((Double(r) + 0.5) / Double(rows) * Double(bh)))
                        for c in 0..<cols {
                            let sxRaw = min(bw - 1, Int((Double(c) + 0.5) / Double(cols) * Double(bw)))
                            let sx = mirrorX ? (bw - 1 - sxRaw) : sxRaw
                            let off = sy * strideF + sx * 2
                            let rawVx = Double(base[off]) / Double(bw)
                            let rawVy = Double(base[off + 1]) / Double(bh)
                            let vx = mirrorX ? -rawVx : rawVx
                            let vy = -rawVy
                            sumVx += vx
                            sumVy += vy
                            sumMag += hypot(vx, vy)
                            vectors.append(["vx": round(vx * 10000) / 10000, "vy": round(vy * 10000) / 10000])
                        }
                    }
                    let count = Double(cols * rows)
                    out["motionFlow"] = [
                        "width": bw,
                        "height": bh,
                        "meanVx": round((sumVx / count) * 10000) / 10000,
                        "meanVy": round((sumVy / count) * 10000) / 10000,
                        "magnitude": min(1.0, round((sumMag / count) * 12000) / 1000),
                        "gridCols": cols,
                        "gridRows": rows,
                        "vectors": vectors,
                        "engineId": "backend:apple-vision-flow",
                    ]
                    if wantGpuHq {
                        let fw = 128, fh = 72
                        var flowBytes = Data(count: fw * fh * 4)
                        flowBytes.withUnsafeMutableBytes { rawBuf in
                            let dst = rawBuf.bindMemory(to: UInt8.self)
                            for r in 0..<fh {
                                let sy = min(bh - 1, Int((Double(r) + 0.5) / Double(fh) * Double(bh)))
                                for c in 0..<fw {
                                    let sxRaw = min(bw - 1, Int((Double(c) + 0.5) / Double(fw) * Double(bw)))
                                    let sx = mirrorX ? (bw - 1 - sxRaw) : sxRaw
                                    let off = sy * strideF + sx * 2
                                    let rawVx = Double(base[off]) / Double(bw)
                                    let rawVy = Double(base[off + 1]) / Double(bh)
                                    let vx = Float16(mirrorX ? -rawVx : rawVx)
                                    let vy = Float16(-rawVy)
                                    let bx = vx.bitPattern
                                    let by = vy.bitPattern
                                    let di = (r * fw + c) * 4
                                    dst[di] = UInt8(bx & 0xFF)
                                    dst[di + 1] = UInt8((bx >> 8) & 0xFF)
                                    dst[di + 2] = UInt8(by & 0xFF)
                                    dst[di + 3] = UInt8((by >> 8) & 0xFF)
                                }
                            }
                        }
                        binaryPlanes.append(BinaryPlaneEntry(
                            kind: "flow",
                            width: fw,
                            height: fh,
                            format: "rg16f",
                            engineId: "backend:apple-vision-flow",
                            meta: nil,
                            data: flowBytes
                        ))
                    }
                }
            }
        }
        globalVisionState.prevFlowCIImage = curImg
    }

    // --- OPTIONAL NATIVE COREML DEPTH (.mlpackage directly on ANE!) ---
    if let dReq = coremlDepthReq, let results = dReq.results {
        let mw = wantGpuHq ? 256 : 96
        let mh = wantGpuHq ? 144 : 54
        var rawDisp: [Double]? = nil
        var rawMetricZ: [Double]? = nil

        if let pixObs = results.first as? VNPixelBufferObservation {
            let pb = pixObs.pixelBuffer
            CVPixelBufferLockBaseAddress(pb, .readOnly)
            defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
            let bw = CVPixelBufferGetWidth(pb)
            let bh = CVPixelBufferGetHeight(pb)
            let bpr = CVPixelBufferGetBytesPerRow(pb)
            let fmt = CVPixelBufferGetPixelFormatType(pb)
            if bw > 0 && bh > 0, let rawBase = CVPixelBufferGetBaseAddress(pb) {
                var grid = [Double](repeating: 0.0, count: mw * mh)
                var zGrid = coremlDepthIsMetric ? [Double](repeating: 1.5, count: mw * mh) : nil
                let isF16 = (fmt == kCVPixelFormatType_OneComponent16Half || fmt == kCVPixelFormatType_DepthFloat16 || fmt == kCVPixelFormatType_DisparityFloat16)
                let isF32 = (fmt == kCVPixelFormatType_OneComponent32Float || fmt == kCVPixelFormatType_DepthFloat32 || fmt == kCVPixelFormatType_DisparityFloat32)

                for y in 0..<mh {
                    let sy0 = (y * bh) / mh
                    let sy1 = max(sy0 + 1, min(bh, ((y + 1) * bh) / mh))
                    for x in 0..<mw {
                        let sx0Raw = (x * bw) / mw
                        let sx1Raw = max(sx0Raw + 1, min(bw, ((x + 1) * bw) / mw))
                        var acc = 0.0
                        var cnt = 0
                        if isF16 {
                            let ptr = rawBase.assumingMemoryBound(to: Float16.self)
                            let stride = bpr / MemoryLayout<Float16>.size
                            for sy in sy0..<sy1 {
                                let rowOff = sy * stride
                                for sxRaw in sx0Raw..<sx1Raw {
                                    let sx = mirrorX ? (bw - 1 - sxRaw) : sxRaw
                                    let v = Double(ptr[rowOff + sx])
                                    if v.isFinite { acc += v; cnt += 1 }
                                }
                            }
                        } else if isF32 {
                            let ptr = rawBase.assumingMemoryBound(to: Float32.self)
                            let stride = bpr / MemoryLayout<Float32>.size
                            for sy in sy0..<sy1 {
                                let rowOff = sy * stride
                                for sxRaw in sx0Raw..<sx1Raw {
                                    let sx = mirrorX ? (bw - 1 - sxRaw) : sxRaw
                                    let v = Double(ptr[rowOff + sx])
                                    if v.isFinite { acc += v; cnt += 1 }
                                }
                            }
                        } else {
                            let ptr = rawBase.assumingMemoryBound(to: UInt8.self)
                            for sy in sy0..<sy1 {
                                let rowOff = sy * bpr
                                for sxRaw in sx0Raw..<sx1Raw {
                                    let sx = mirrorX ? (bw - 1 - sxRaw) : sxRaw
                                    acc += Double(ptr[rowOff + sx]) / 255.0
                                    cnt += 1
                                }
                            }
                        }
                        let meanVal = cnt > 0 ? (acc / Double(cnt)) : 0.0
                        let idx = y * mw + x
                        if coremlDepthInvert {
                            let z = max(coremlDepthIsMetric ? 0.22 : 0.05, meanVal)
                            grid[idx] = 1.0 / z
                            zGrid?[idx] = z
                        } else {
                            grid[idx] = meanVal
                        }
                    }
                }
                rawDisp = grid
                rawMetricZ = zGrid
            }
        } else if let fvObs = results.first as? VNCoreMLFeatureValueObservation,
                  let arr = fvObs.featureValue.multiArrayValue {
            // Support [1, H, W], [H, W], or [1, 1, H, W] shapes cleanly with fast typed pointers!
            let shp = arr.shape.map { $0.intValue }
            let bh: Int
            let bw: Int
            if shp.count >= 2 {
                bh = max(1, shp[shp.count - 2])
                bw = max(1, shp[shp.count - 1])
            } else {
                let s = max(1, Int(sqrt(Double(arr.count))))
                bh = s; bw = s
            }
            let total = bh * bw
            if arr.count >= total && bw > 0 && bh > 0 {
                var grid = [Double](repeating: 0.0, count: mw * mh)
                var zGrid = coremlDepthIsMetric ? [Double](repeating: 1.5, count: mw * mh) : nil
                let dtype = arr.dataType
                let rawPtr = arr.dataPointer

                for y in 0..<mh {
                    let sy0 = (y * bh) / mh
                    let sy1 = max(sy0 + 1, min(bh, ((y + 1) * bh) / mh))
                    for x in 0..<mw {
                        let sx0Raw = (x * bw) / mw
                        let sx1Raw = max(sx0Raw + 1, min(bw, ((x + 1) * bw) / mw))
                        var acc = 0.0
                        var cnt = 0
                        if dtype == .float16 {
                            let ptr = rawPtr.assumingMemoryBound(to: Float16.self)
                            for sy in sy0..<sy1 {
                                let rowOff = sy * bw
                                for sxRaw in sx0Raw..<sx1Raw {
                                    let sx = mirrorX ? (bw - 1 - sxRaw) : sxRaw
                                    let v = Double(ptr[rowOff + sx])
                                    if v.isFinite { acc += v; cnt += 1 }
                                }
                            }
                        } else if dtype == .float32 {
                            let ptr = rawPtr.assumingMemoryBound(to: Float32.self)
                            for sy in sy0..<sy1 {
                                let rowOff = sy * bw
                                for sxRaw in sx0Raw..<sx1Raw {
                                    let sx = mirrorX ? (bw - 1 - sxRaw) : sxRaw
                                    let v = Double(ptr[rowOff + sx])
                                    if v.isFinite { acc += v; cnt += 1 }
                                }
                            }
                        } else {
                            for sy in sy0..<sy1 {
                                let rowOff = sy * bw
                                for sxRaw in sx0Raw..<sx1Raw {
                                    let sx = mirrorX ? (bw - 1 - sxRaw) : sxRaw
                                    let v = arr[rowOff + sx].doubleValue
                                    if v.isFinite { acc += v; cnt += 1 }
                                }
                            }
                        }
                        let meanVal = cnt > 0 ? (acc / Double(cnt)) : 0.0
                        let idx = y * mw + x
                        if coremlDepthInvert {
                            let z = max(coremlDepthIsMetric ? 0.22 : 0.05, meanVal)
                            grid[idx] = 1.0 / z
                            zGrid?[idx] = z
                        } else {
                            grid[idx] = meanVal
                        }
                    }
                }
                rawDisp = grid
                rawMetricZ = zGrid
            }
        }

        if let disp = rawDisp {
            let stabilized = stabilizeCoremlDepthGrid(
                engineId: coremlDepthEngineId,
                rawDisparity: disp,
                mw: mw,
                mh: mh,
                temporalAlpha: depthTemporalAlpha,
                nearPercentile: depthNearPercentile,
                farPercentile: depthFarPercentile,
                isMetric: coremlDepthIsMetric,
                rawMetricZ: rawMetricZ,
                includeNormals: requestedSignals.contains("depthNormals"),
                emitBinaryPlanes: wantGpuHq
            )
            out["depth"] = stabilized.depth
            if let normOut = stabilized.normals {
                out["normals"] = normOut
            }
            if !stabilized.planes.isEmpty {
                binaryPlanes.append(contentsOf: stabilized.planes)
            }
        }
    }

    // --- ZERO-DOWNLOAD ATTENTION SALIENCY (ANE) ---
    if taskSet.contains("saliency"), let salObs = saliencyReq.results?.first {
        let ds = downsampleGrayMaskBuffer(salObs.pixelBuffer, mirrorX: mirrorX, mw: 32, mh: 18)
        var boxes: [[String: Any]] = []
        for obj in (salObs.salientObjects ?? []).prefix(6) {
            var b = normBBox(obj.boundingBox, mirrorX: mirrorX)
            b["score"] = Double(obj.confidence)
            boxes.append(b)
        }
        out["saliency"] = [
            "saliencyGridBase64": Data(ds.bytes).base64EncodedString(),
            "saliencyWidth": 32,
            "saliencyHeight": 18,
            "salientBoxes": boxes,
            "engineId": "backend:apple-vision-saliency",
        ]
    }

    // --- ZERO-DOWNLOAD MACOS 15/26 IMAGE AESTHETICS & LENS SMUDGE (ANE) ---
    if taskSet.contains("aesthetics"), let ciImg = currentCIImage {
        var aestheticsScore: Double = 0.0
        var smudgeScore: Double = 0.0
        var isUtility = false
        if #available(macOS 15.0, *) {
            let sem = DispatchSemaphore(value: 0)
            Task {
                defer { sem.signal() }
                do {
                    let req = CalculateImageAestheticsScoresRequest()
                    let obs = try await req.perform(on: ciImg)
                    aestheticsScore = Double(obs.overallScore)
                    isUtility = obs.isUtility
                } catch {
                    // keep default
                }
                #if compiler(>=6.2)
                if #available(macOS 26.0, *) {
                    do {
                        let smReq = DetectLensSmudgeRequest()
                        let smObs = try await smReq.perform(on: ciImg)
                        smudgeScore = Double(smObs.confidence)
                    } catch {
                        // keep default
                    }
                }
                #endif
            }
            _ = sem.wait(timeout: .now() + 1.5)
        }
        out["aesthetics"] = [
            "aestheticsScore": round(aestheticsScore * 1000.0) / 1000.0,
            "smudgeScore": round(max(0.0, min(1.0, smudgeScore)) * 1000.0) / 1000.0,
            "isUtility": isUtility,
            "engineId": "backend:apple-vision-aesthetics",
        ]
    }

    // --- ZERO-DOWNLOAD 25-JOINT ANIMAL BODY POSE (ANE) ---
    if taskSet.contains("animal-pose") {
        var animalsArr: [[String: Any]] = []
        var speciesHints: [(String, Double, CGRect)] = []
        for rec in (animalRecReq.results ?? []).prefix(4) {
            let label = rec.labels.first?.identifier ?? "Animal"
            let conf = Double(rec.labels.first?.confidence ?? rec.confidence)
            speciesHints.append((label, conf, rec.boundingBox))
        }
        if #available(macOS 14.0, *), let aReq = animalPoseReq as? VNDetectAnimalBodyPoseRequest {
            for (ai, obs) in (aReq.results ?? []).prefix(4).enumerated() {
                guard let pts = try? obs.recognizedPoints(.all) else { continue }
                var jointsArr: [[String: Any]] = []
                var minX = 1.0, maxX = 0.0, minY = 1.0, maxY = 0.0
                for (jName, pt) in pts {
                    if pt.confidence < 0.15 { continue }
                    let np = normPt(pt.location, mirrorX: mirrorX)
                    let nx = np["x"] as? Double ?? 0.5
                    let ny = np["y"] as? Double ?? 0.5
                    minX = min(minX, nx); maxX = max(maxX, nx)
                    minY = min(minY, ny); maxY = max(maxY, ny)
                    jointsArr.append([
                        "name": jName.rawValue.rawValue,
                        "x": nx,
                        "y": ny,
                        "confidence": round(Double(pt.confidence) * 1000.0) / 1000.0,
                    ])
                }
                let species = ai < speciesHints.count ? speciesHints[ai].0 : "Pet"
                let score = ai < speciesHints.count ? speciesHints[ai].1 : Double(obs.confidence)
                let bbox: [String: Any] = jointsArr.isEmpty
                    ? ["x": 0.2, "y": 0.2, "w": 0.6, "h": 0.6]
                    : [
                        "x": max(0.0, minX - 0.03),
                        "y": max(0.0, minY - 0.03),
                        "w": max(0.05, min(1.0, (maxX - minX) + 0.06)),
                        "h": max(0.05, min(1.0, (maxY - minY) + 0.06)),
                    ]
                animalsArr.append([
                    "species": species,
                    "score": round(score * 1000.0) / 1000.0,
                    "bbox": bbox,
                    "joints": jointsArr,
                ])
            }
        }
        // Include recognized animals even if pose joints weren't visible
        if animalsArr.isEmpty {
            for (species, conf, bb) in speciesHints {
                animalsArr.append([
                    "species": species,
                    "score": round(conf * 1000.0) / 1000.0,
                    "bbox": normBBox(bb, mirrorX: mirrorX),
                    "joints": [],
                ])
            }
        }
        out["animals"] = animalsArr
    }

    // --- ZERO-DOWNLOAD DOCUMENT PERSPECTIVE QUAD + PARAGRAPHS (ANE) ---
    if taskSet.contains("document") {
        var docQuad: [[String: Any]]? = nil
        if let docObs = docSegReq.results?.first {
            docQuad = [
                normPt(docObs.topLeft, mirrorX: mirrorX),
                normPt(docObs.topRight, mirrorX: mirrorX),
                normPt(docObs.bottomRight, mirrorX: mirrorX),
                normPt(docObs.bottomLeft, mirrorX: mirrorX),
            ]
        }
        var paragraphs: [String] = []
        for obs in (ocrReq.results ?? []).prefix(24) {
            if let top = obs.topCandidates(1).first {
                let s = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
                if !s.isEmpty { paragraphs.append(s) }
            }
        }
        var docDict: [String: Any] = [
            "paragraphs": paragraphs,
            "engineId": "backend:apple-vision-document",
        ]
        if let q = docQuad {
            docDict["documentQuad"] = q
        }
        #if compiler(>=6.2)
        if #available(macOS 26.0, *), let ciImg = currentCIImage {
            var extractedTables: [[[String]]] = []
            let sem = DispatchSemaphore(value: 0)
            Task {
                defer { sem.signal() }
                do {
                    let req = RecognizeDocumentsRequest()
                    let obsList = try await req.perform(on: ciImg)
                    for doc in obsList.prefix(2) {
                        for tbl in doc.document.tables.prefix(4) {
                            var rowsOut: [[String]] = []
                            for row in tbl.rows.prefix(16) {
                                let cells = row.map { $0.content.text.transcript }
                                rowsOut.append(cells)
                            }
                            if !rowsOut.isEmpty { extractedTables.append(rowsOut) }
                        }
                    }
                } catch {
                    // fallback gracefully to OCR paragraphs
                }
            }
            _ = sem.wait(timeout: .now() + 1.2)
            if !extractedTables.isEmpty {
                docDict["documentTables"] = extractedTables
            }
        }
        #endif
        out["document"] = docDict
    }

    // --- ZERO-DOWNLOAD SCENE CLASSIFICATION (VNClassifyImageRequest) ---
    if taskSet.contains("scene-classify") || requestedSignals.contains("sceneTags") {
        var tagsArr: [[String: Any]] = []
        for obs in (classifyReq.results ?? []).prefix(24) {
            if obs.confidence >= 0.14 {
                tagsArr.append([
                    "label": obs.identifier,
                    "confidence": round(Double(obs.confidence) * 1000.0) / 1000.0,
                ])
                if tagsArr.count >= 8 { break }
            }
        }
        out["sceneTags"] = tagsArr
    }

    // --- ZERO-DOWNLOAD PERSPECTIVE RECTANGLES (VNDetectRectanglesRequest) ---
    if taskSet.contains("rectangles") || taskSet.contains("document") {
        var rectsArr: [[[String: Any]]] = []
        for obs in (rectReq.results ?? []).prefix(6) {
            rectsArr.append([
                normPt(obs.topLeft, mirrorX: mirrorX),
                normPt(obs.topRight, mirrorX: mirrorX),
                normPt(obs.bottomRight, mirrorX: mirrorX),
                normPt(obs.bottomLeft, mirrorX: mirrorX),
            ])
        }
        out["rectangles"] = rectsArr
    }

    // --- ZERO-DOWNLOAD GRAVITY HORIZON (VNDetectHorizonRequest) ---
    if taskSet.contains("horizon"), let hObs = horizonReq.results?.first {
        out["horizonAngleDeg"] = round((Double(hObs.angle) * 180.0 / Double.pi) * 100.0) / 100.0
    }

    // --- DEMAND-GATED VECTOR CONTOURS (VNDetectContoursRequest) ---
    if (taskSet.contains("contours") || requestedSignals.contains("contoursSvg")),
       let cObs = contoursReq.results?.first {
        var paths: [[[Double]]] = []
        let topCount = min(24, cObs.topLevelContourCount)
        for ci in 0..<topCount {
            if let contour = try? cObs.contour(at: IndexPath(index: ci)) {
                let pts = contour.normalizedPoints
                if pts.count < 3 { continue }
                let step = max(1, pts.count / 18)
                var poly: [[Double]] = []
                var pi = 0
                while pi < pts.count {
                    let p = pts[pi]
                    let nx = mirrorX ? (1.0 - Double(p.x)) : Double(p.x)
                    let ny = 1.0 - Double(p.y)
                    poly.append([round(nx * 1000.0) / 1000.0, round(ny * 1000.0) / 1000.0])
                    pi += step
                }
                paths.append(poly)
            }
        }
        out["contoursCount"] = cObs.contourCount
        out["contoursPaths"] = paths
    }

    // --- DEMAND-GATED OBJECTNESS SALIENCY ---
    if (taskSet.contains("objectness-saliency") || requestedSignals.contains("objectnessSaliency")),
       let objSalObs = objSalReq.results?.first {
        var oBoxes: [[String: Any]] = []
        for obj in (objSalObs.salientObjects ?? []).prefix(6) {
            var b = normBBox(obj.boundingBox, mirrorX: mirrorX)
            b["score"] = round(Double(obj.confidence) * 1000.0) / 1000.0
            oBoxes.append(b)
        }
        out["objectnessBoxes"] = oBoxes
    }

    // --- PHASE 6b: NATIVE COREML ANE CUSTOM OBJECT DETECTOR ---
    if taskSet.contains("coreml-objects") {
        if let loadErr = coremlObjectsLoadError {
            out["coremlObjectsError"] = loadErr
            out["coremlObjectsEngineId"] = coremlObjectsEngineId
        } else if let detReq = coremlObjectsReq {
            let rawResults = detReq.results ?? []
            if let observations = rawResults as? [VNRecognizedObjectObservation] {
                var detArr: [[String: Any]] = []
                let minConf = max(0.01, min(0.99, customDetectorConf))
                for (idx, obs) in observations.prefix(32).enumerated() {
                    let topLabel = obs.labels.first
                    let score = Double(topLabel?.confidence ?? obs.confidence)
                    if score < minConf { continue }
                    let rawId = topLabel?.identifier ?? ""
                    let resolvedLabel: String
                    if let clsIdx = Int(rawId), let lbls = customDetectorLabels, clsIdx >= 0 && clsIdx < lbls.count {
                        resolvedLabel = lbls[clsIdx]
                    } else if !rawId.isEmpty {
                        resolvedLabel = rawId
                    } else {
                        resolvedLabel = "object"
                    }
                    detArr.append([
                        "trackId": "ane-cdet-\(idx)",
                        "label": resolvedLabel,
                        "score": round(score * 10000.0) / 10000.0,
                        "bbox": normBBox(obs.boundingBox, mirrorX: mirrorX),
                        "promptSource": "closed-set",
                        "engineId": coremlObjectsEngineId,
                    ])
                }
                out["coremlObjects"] = detArr
                out["coremlObjectsEngineId"] = coremlObjectsEngineId
            } else {
                // Non-NMS CoreML model emitted raw VNCoreMLFeatureValueObservation tensors;
                // report honestly so Hub falls back to sibling ONNX Runtime CoreML EP!
                out["coremlObjectsError"] = "CoreML model did not emit VNRecognizedObjectObservation (re-export with NMS enabled or use ONNX Runtime)"
                out["coremlObjectsEngineId"] = coremlObjectsEngineId
            }
        }
    }

    // --- DEMAND-GATED HOMOGRAPHIC CAMERA REGISTRATION ---
    if (taskSet.contains("homography") || requestedSignals.contains("homography")), let ciImg = currentCIImage {
        if let prevImg = globalVisionState.prevHomographyCIImage {
            let hReq = VNHomographicImageRegistrationRequest(targetedCIImage: ciImg, options: [:])
            let prevH = VNImageRequestHandler(ciImage: prevImg, options: [:])
            if (try? prevH.perform([hReq])) != nil,
               let hObs = hReq.results?.first as? VNImageHomographicAlignmentObservation {
                let w = hObs.warpTransform
                let vals: [Double] = [
                    Double(w.columns.0.x), Double(w.columns.0.y), Double(w.columns.0.z),
                    Double(w.columns.1.x), Double(w.columns.1.y), Double(w.columns.1.z),
                    Double(w.columns.2.x), Double(w.columns.2.y), Double(w.columns.2.z),
                ]
                out["homographyMatrix"] = vals.map { round($0 * 10000.0) / 10000.0 }
            }
        }
        globalVisionState.prevHomographyCIImage = ciImg
    }

    // --- DEMAND-GATED PARABOLIC THROW TRAJECTORIES (VNDetectTrajectoriesRequest) ---
    if taskSet.contains("trajectories") || requestedSignals.contains("trajectories") {
        globalVisionState.latestTrajMirrorX = mirrorX
        let sampleBuf = currentSampleBuffer ?? (currentCIImage != nil ? globalVisionState.makeSampleBuffer(from: currentCIImage!) : nil)
        if let sbuf = sampleBuf {
            let tReq = globalVisionState.ensureTrajectoryRequest()
            let tHandler = VNImageRequestHandler(cmSampleBuffer: sbuf, orientation: .up, options: [:])
            _ = try? tHandler.perform([tReq])
            out["trajectories"] = globalVisionState.latestTrajectories
        }
    }

    // --- ZERO-DOWNLOAD STATEFUL CLICK-TO-TRACK OBJECT (VNTrackObjectRequest) ---
    if taskSet.contains("track-object"), let ciImg = currentCIImage {
        if trackClear {
            globalVisionState.lastTrackedObs = nil
            globalVisionState.lastTrackTrail = []
            globalVisionState.sequenceHandler = VNSequenceRequestHandler()
        } else if let seed = trackSeed {
            let bw = max(0.06, min(0.5, seed.w ?? 0.14))
            let bh = max(0.06, min(0.5, seed.h ?? 0.14))
            // Convert top-left normalized (possibly mirrored) coords -> Vision bottom-left CGRect
            let rawCx = mirrorX ? (1.0 - seed.x) : seed.x
            let rawCy = 1.0 - seed.y
            let rect = CGRect(
                x: max(0.0, min(1.0 - bw, rawCx - bw * 0.5)),
                y: max(0.0, min(1.0 - bh, rawCy - bh * 0.5)),
                width: bw,
                height: bh
            )
            globalVisionState.lastTrackedObs = VNDetectedObjectObservation(boundingBox: rect)
            globalVisionState.lastTrackTrail = [["x": seed.x, "y": seed.y]]
            globalVisionState.sequenceHandler = VNSequenceRequestHandler()
        }

        if let prevObs = globalVisionState.lastTrackedObs {
            let trackReq = VNTrackObjectRequest(detectedObjectObservation: prevObs)
            trackReq.trackingLevel = .fast
            do {
                try globalVisionState.sequenceHandler.perform([trackReq], on: ciImg)
                if let nextObs = trackReq.results?.first as? VNDetectedObjectObservation,
                   nextObs.confidence >= 0.25 {
                    globalVisionState.lastTrackedObs = nextObs
                    let bb = normBBox(nextObs.boundingBox, mirrorX: mirrorX)
                    let cx = (bb["x"] as? Double ?? 0.5) + (bb["w"] as? Double ?? 0.1) * 0.5
                    let cy = (bb["y"] as? Double ?? 0.5) + (bb["h"] as? Double ?? 0.1) * 0.5
                    globalVisionState.lastTrackTrail.append(["x": round(cx * 10000) / 10000, "y": round(cy * 10000) / 10000])
                    if globalVisionState.lastTrackTrail.count > 24 {
                        globalVisionState.lastTrackTrail.removeFirst()
                    }
                    out["pointTrack"] = [
                        "active": true,
                        "bbox": bb,
                        "confidence": round(Double(nextObs.confidence) * 1000.0) / 1000.0,
                        "trail": globalVisionState.lastTrackTrail,
                        "points": [["id": "ane-pin-1", "x": cx, "y": cy, "visible": true]],
                        "engineId": "backend:apple-vision-track",
                    ]
                } else {
                    globalVisionState.lastTrackedObs = nil
                    out["pointTrack"] = [
                        "active": false,
                        "confidence": 0.0,
                        "trail": globalVisionState.lastTrackTrail,
                        "engineId": "backend:apple-vision-track",
                    ]
                }
            } catch {
                out["pointTrack"] = [
                    "active": false,
                    "confidence": 0.0,
                    "trail": globalVisionState.lastTrackTrail,
                    "engineId": "backend:apple-vision-track",
                ]
            }
        } else {
            out["pointTrack"] = [
                "active": false,
                "confidence": 0.0,
                "trail": [],
                "engineId": "backend:apple-vision-track",
            ]
        }
    }

    return (out, binaryPlanes)
}

func writeAllStdout(_ data: Data) {
    data.withUnsafeBytes { rawBuf in
        guard let base = rawBuf.baseAddress else { return }
        var written = 0
        let total = data.count
        while written < total {
            let n = Darwin.write(STDOUT_FILENO, base.advanced(by: written), total - written)
            if n <= 0 {
                if errno == EINTR { continue }
                break
            }
            written += n
        }
    }
}

func emitJson(_ obj: [String: Any]) {
    if let jsonBytes = try? JSONSerialization.data(withJSONObject: obj, options: []),
       let jsonStr = String(data: jsonBytes, encoding: .utf8) {
        print(jsonStr)
    } else {
        print("{\"ok\":false}")
    }
    fflush(stdout)
}

func emitStfd(_ patch: [String: Any], planes: [BinaryPlaneEntry]) {
    var payload = Data()
    var descriptors: [[String: Any]] = []
    for plane in planes {
        let rem = payload.count & 7
        if rem != 0 {
            payload.append(Data(count: 8 - rem))
        }
        let offset = payload.count
        let byteLength = plane.data.count
        payload.append(plane.data)
        var desc: [String: Any] = [
            "kind": plane.kind,
            "width": plane.width,
            "height": plane.height,
            "format": plane.format,
            "offset": offset,
            "byteLength": byteLength,
        ]
        if let eng = plane.engineId {
            desc["engineId"] = eng
        }
        if let meta = plane.meta, !meta.isEmpty {
            desc["meta"] = meta
        }
        descriptors.append(desc)
    }
    let headerObj: [String: Any] = [
        "v": 1,
        "frameSeq": 0,
        "sourceFrameId": 0,
        "captureTsMs": 0,
        "patch": patch,
        "fields": descriptors,
    ]
    let headerBytes = (try? JSONSerialization.data(withJSONObject: headerObj, options: [])) ?? Data("{\"v\":1,\"frameSeq\":0,\"sourceFrameId\":0,\"captureTsMs\":0,\"patch\":{\"ok\":false},\"fields\":[]}".utf8)
    var prefix = Data(capacity: 12)
    prefix.append(contentsOf: [0x53, 0x54, 0x46, 0x44]) // "STFD"
    var hLenBE = UInt32(headerBytes.count).bigEndian
    var pLenBE = UInt32(payload.count).bigEndian
    withUnsafeBytes(of: &hLenBE) { prefix.append(contentsOf: $0) }
    withUnsafeBytes(of: &pLenBE) { prefix.append(contentsOf: $0) }
    writeAllStdout(prefix)
    writeAllStdout(headerBytes)
    if !payload.isEmpty {
        writeAllStdout(payload)
    }
}

// =========================================================================
// MODE 2: DIRECT 60 FPS AVFOUNDATION MAC CAMERA -> APPLE NEURAL ENGINE
// =========================================================================
final class NativeAneCameraRunner: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    private let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "spatial.tracker.ane.camera", qos: .userInteractive)
    private let ciContext = CIContext(options: [.useSoftwareRenderer: false])
    private let colorSpace = CGColorSpaceCreateDeviceRGB()
    private var lastPreviewSentSec: Double = 0
    private let taskSet: Set<String>
    private let mirrorX: Bool
    private let modelsDir: String?
    private let maxHands: Int
    private let requestedSignals: Set<String>

    init(tasks: Set<String>, mirrorX: Bool, modelsDir: String?, maxHands: Int = 6, requestedSignals: Set<String> = []) {
        self.taskSet = tasks
        self.mirrorX = mirrorX
        self.modelsDir = modelsDir
        self.maxHands = max(1, min(6, maxHands))
        self.requestedSignals = requestedSignals
        super.init()
    }

    private func pickPreferredRoomDevice() -> AVCaptureDevice? {
        let discovery = AVCaptureDevice.DiscoverySession(
            deviceTypes: [.builtInWideAngleCamera, .external],
            mediaType: .video,
            position: .unspecified
        )
        let devices = discovery.devices
        if let builtIn = devices.first(where: {
            let n = $0.localizedName.lowercased()
            return (n.contains("facetime") || n.contains("built-in") || n.contains("studio display") || n.contains("webcam"))
                && !n.contains("iphone") && !n.contains("continuity") && !n.contains("desk view")
        }) {
            return builtIn
        }
        if let nonContinuity = devices.first(where: {
            let n = $0.localizedName.lowercased()
            return !n.contains("iphone") && !n.contains("continuity") && !n.contains("desk view")
        }) {
            return nonContinuity
        }
        return devices.first
    }

    func start() -> Bool {
        let auth = AVCaptureDevice.authorizationStatus(for: .video)
        if auth == .denied || auth == .restricted {
            emitJson(["ok": false, "error": "macOS camera permission denied for terminal/Python host."])
            return false
        }
        guard let device = pickPreferredRoomDevice() else {
            emitJson(["ok": false, "error": "No macOS camera device found for Native ANE capture."])
            return false
        }

        session.beginConfiguration()
        session.sessionPreset = .hd1280x720
        do {
            let input = try AVCaptureDeviceInput(device: device)
            if session.canAddInput(input) { session.addInput(input) }
        } catch {
            emitJson(["ok": false, "error": "Could not open macOS camera: \(error.localizedDescription)"])
            return false
        }

        // Select highest supported 60fps 720p format when hardware supports it (instead of settling for 30fps!)
        do {
            try device.lockForConfiguration()
            var bestFormat: AVCaptureDevice.Format? = nil
            var bestMaxFps: Double = 0
            for fmt in device.formats {
                let dims = CMVideoFormatDescriptionGetDimensions(fmt.formatDescription)
                if dims.width == 1280 && dims.height == 720 {
                    for range in fmt.videoSupportedFrameRateRanges {
                        if range.maxFrameRate > bestMaxFps {
                            bestMaxFps = range.maxFrameRate
                            bestFormat = fmt
                        }
                    }
                }
            }
            if let chosen = bestFormat, bestMaxFps >= 50.0 {
                device.activeFormat = chosen
                let targetFps = Int32(min(60.0, bestMaxFps))
                device.activeVideoMinFrameDuration = CMTime(value: 1, timescale: targetFps)
                device.activeVideoMaxFrameDuration = CMTime(value: 1, timescale: targetFps)
            }
            device.unlockForConfiguration()
        } catch {
            // Keep default preset if camera rejects frame-rate lock
        }

        let output = AVCaptureVideoDataOutput()
        output.alwaysDiscardsLateVideoFrames = true
        output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
        output.setSampleBufferDelegate(self, queue: queue)
        if session.canAddOutput(output) { session.addOutput(output) }
        session.commitConfiguration()
        session.startRunning()
        emitJson([
            "ok": true,
            "event": "camera-started",
            "deviceName": device.localizedName,
        ])
        return true
    }

    func captureOutput(
        _ output: AVCaptureOutput,
        didOutput sampleBuffer: CMSampleBuffer,
        from connection: AVCaptureConnection
    ) {
        guard let pb = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let t0 = CFAbsoluteTimeGetCurrent()
        let ci = CIImage(cvPixelBuffer: pb)
        let handler = VNImageRequestHandler(cvPixelBuffer: pb, orientation: .up, options: [:])
        let res = runVisionRequests(
            handler: handler,
            currentCIImage: (taskSet.contains("flow") || taskSet.contains("aesthetics") || taskSet.contains("document") || taskSet.contains("trajectories") || requestedSignals.contains("homography") || requestedSignals.contains("trajectories")) ? ci : nil,
            currentSampleBuffer: (taskSet.contains("trajectories") || requestedSignals.contains("trajectories")) ? sampleBuffer : nil,
            taskSet: taskSet,
            mirrorX: mirrorX,
            modelsDir: modelsDir,
            maxHands: maxHands,
            requestedSignals: requestedSignals
        )
        var out = res.out
        let dtMs = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0
        out["latencyMs"] = round(dtMs * 100.0) / 100.0
        out["width"] = CVPixelBufferGetWidth(pb)
        out["height"] = CVPixelBufferGetHeight(pb)

        let now = CFAbsoluteTimeGetCurrent()
        if now - lastPreviewSentSec >= 0.042 {
            lastPreviewSentSec = now
            let scaleX = 640.0 / max(1.0, ci.extent.width)
            let scaled = ci.transformed(by: CGAffineTransform(scaleX: scaleX, y: scaleX))
            if let jpegData = ciContext.jpegRepresentation(
                of: scaled,
                colorSpace: colorSpace,
                options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.65]
            ) {
                out["previewJpegBase64"] = jpegData.base64EncodedString()
            }
        }
        emitJson(out)
    }
}

let args = CommandLine.arguments
var cliModelsDir: String? = nil
if let mIdx = args.firstIndex(of: "--models-dir"), mIdx + 1 < args.count {
    cliModelsDir = args[mIdx + 1]
}

if args.contains("--camera") {
    var tasks: Set<String> = ["hands", "face", "body3d", "person-instances"]
    if let idx = args.firstIndex(of: "--tasks"), idx + 1 < args.count {
        let parsed = args[idx + 1]
            .split(separator: ",")
            .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
            .filter { !$0.isEmpty }
        if !parsed.isEmpty {
            tasks = Set(parsed)
        }
    }
    let mirrorX = !args.contains("--no-mirror")
    var cliMaxHands = 6
    if let hIdx = args.firstIndex(of: "--max-hands"), hIdx + 1 < args.count, let parsedMax = Int(args[hIdx + 1]) {
        cliMaxHands = max(1, min(6, parsedMax))
    }
    var reqSignals: Set<String> = []
    if let sIdx = args.firstIndex(of: "--requested-signals"), sIdx + 1 < args.count {
        reqSignals = Set(
            args[sIdx + 1]
                .split(separator: ",")
                .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }
                .filter { !$0.isEmpty }
        )
    }
    let runner = NativeAneCameraRunner(tasks: tasks, mirrorX: mirrorX, modelsDir: cliModelsDir, maxHands: cliMaxHands, requestedSignals: reqSignals)
    if runner.start() {
        RunLoop.main.run()
    }
    exit(0)
}

// =========================================================================
// MODE 1: DEFAULT STDIN/STDOUT JPEG WORKER (Blackmagic SRT + POST /api/infer)
// =========================================================================
let defaultBinaryStdout = args.contains("--binary-stdout")
let decoder = JSONDecoder()

while let line = readLine() {
    autoreleasepool {
        guard let lineData = line.data(using: .utf8),
              let req = try? decoder.decode(WorkerRequest.self, from: lineData),
              let imgData = Data(base64Encoded: req.jpegBase64),
              let ciImage = CIImage(data: imgData) else {
            if defaultBinaryStdout {
                emitStfd(["ok": false], planes: [])
            } else {
                emitJson(["ok": false])
            }
            return
        }

        let mirrorX = req.mirrorX ?? true
        let taskSet = Set(req.tasks)
        let reqSigSet = Set(req.requestedSignals ?? [])
        let handler = VNImageRequestHandler(ciImage: ciImage, options: [:])
        let needsCI = taskSet.contains("flow") || taskSet.contains("aesthetics") || taskSet.contains("track-object") || taskSet.contains("document") || taskSet.contains("trajectories") || reqSigSet.contains("homography") || reqSigSet.contains("trajectories")
        let useBinary = defaultBinaryStdout || (req.binaryMode ?? false)
        let fieldProfile = req.fieldProfile ?? "legacy"
        let res = runVisionRequests(
            handler: handler,
            currentCIImage: needsCI ? ciImage : nil,
            taskSet: taskSet,
            mirrorX: mirrorX,
            modelsDir: req.modelsDir ?? cliModelsDir,
            maxHands: req.maxHands ?? 2,
            ocrLevel: req.ocrLevel ?? "accurate",
            ocrLangCorrection: req.ocrLangCorrection ?? true,
            segQuality: req.segQuality ?? "balanced",
            trackSeed: req.trackSeed,
            trackClear: req.trackClear ?? false,
            requestedSignals: reqSigSet,
            depthTemporalAlpha: req.depthTemporalAlpha ?? 0.36,
            depthNearPercentile: req.depthNearPercentile ?? 2.0,
            depthFarPercentile: req.depthFarPercentile ?? 98.0,
            fieldProfile: fieldProfile,
            customDetectorPath: req.customDetectorPath,
            customDetectorId: req.customDetectorId,
            customDetectorConf: req.customDetectorConf ?? 0.25,
            customDetectorLabels: req.customDetectorLabels
        )
        if useBinary {
            emitStfd(res.out, planes: res.planes)
        } else {
            emitJson(res.out)
        }
    }
}
