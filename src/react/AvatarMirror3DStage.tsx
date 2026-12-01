"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  CheckCircle2,
  FlipHorizontal2,
  Orbit,
  Radio,
  ScanLine,
  Upload,
  UserRound,
} from "lucide-react";
import type { SpatialStreamChannel } from "../channel";
import {
  DEFAULT_TRACKER_SERVICE_URL,
  type BodyActionKind,
  type BodyLocomotionState,
  type HumanoidBoneName,
  type ProjectorStageCalibration,
  type SpatialAvatarPose,
  type SpatialFrame,
  type Vec3,
} from "../protocol";
import {
  createDefaultProjectorCalibration,
  getCalibrationCornerLayout,
  solveProjectorCalibrationFromTags,
} from "../processors/projector-calibration";
import { SpatialTrackerServiceClient } from "../sources/backend-client";

export interface AvatarMirror3DStageProps {
  channel: SpatialStreamChannel;
  serviceUrl?: string;
  mirrorX?: boolean;
  stageCalibration?: ProjectorStageCalibration | null;
  onChangeMirrorX?: (next: boolean) => void;
  onSaveCalibration?: (cal: ProjectorStageCalibration) => void;
  className?: string;
}

type AvatarFormatKind = "builtin" | "vrm" | "glb";

interface AvatarHudSnapshot {
  present: boolean;
  sourceRig: string;
  engineId: string;
  locomotion: BodyLocomotionState;
  activeActions: BodyActionKind[];
  recentEvent: string | null;
  footSkateMmPerSec: number;
  leftFootLocked: boolean;
  rightFootLocked: boolean;
  hasNativeRotations: boolean;
  lowerBodyTracked: boolean;
  stageZone: "inside" | "entering" | "outside";
  turnYawDeg: number;
  wallCursor: { u: number; v: number; distanceM: number } | null;
  bonesCount: number;
}

const EMPTY_HUD: AvatarHudSnapshot = {
  present: false,
  sourceRig: "—",
  engineId: "—",
  locomotion: "idle",
  activeActions: [],
  recentEvent: null,
  footSkateMmPerSec: 0,
  leftFootLocked: false,
  rightFootLocked: false,
  hasNativeRotations: false,
  lowerBodyTracked: true,
  stageZone: "outside",
  turnYawDeg: 0,
  wallCursor: null,
  bonesCount: 0,
};

/**
 * Maps common Mixamo (`mixamorig*`) and Ready Player Me / Wolf3D GLB bone names
 * to canonical VRM/Humanoid bone names.
 */
const RPM_MIXAMO_BONE_ALIASES: Readonly<Record<string, HumanoidBoneName>> = {
  hips: "hips",
  spine: "spine",
  spine1: "chest",
  spine2: "upperChest",
  chest: "chest",
  neck: "neck",
  head: "head",
  leftshoulder: "leftShoulder",
  leftarm: "leftUpperArm",
  leftupperarm: "leftUpperArm",
  leftforearm: "leftLowerArm",
  leftlowerarm: "leftLowerArm",
  lefthand: "leftHand",
  rightshoulder: "rightShoulder",
  rightarm: "rightUpperArm",
  rightupperarm: "rightUpperArm",
  rightforearm: "rightLowerArm",
  rightlowerarm: "rightLowerArm",
  righthand: "rightHand",
  leftupleg: "leftUpperLeg",
  leftupperleg: "leftUpperLeg",
  leftleg: "leftLowerLeg",
  leftlowerleg: "leftLowerLeg",
  leftfoot: "leftFoot",
  lefttoebase: "leftToes",
  rightupleg: "rightUpperLeg",
  rightupperleg: "rightUpperLeg",
  rightleg: "rightLowerLeg",
  rightlowerleg: "rightLowerLeg",
  rightfoot: "rightFoot",
  righttoebase: "rightToes",
};

function normalizeExternalBoneName(rawName: string): HumanoidBoneName | null {
  const cleaned = rawName
    .replace(/^mixamorig[:_]?/i, "")
    .replace(/^armature[:_|.]?/i, "")
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase();
  return RPM_MIXAMO_BONE_ALIASES[cleaned] ?? null;
}

function canUseWebGL(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  if (typeof WebGLRenderingContext === "undefined") return false;
  if (typeof navigator !== "undefined" && /happy-dom|jsdom/i.test(navigator.userAgent)) {
    return false;
  }
  try {
    const probe = document.createElement("canvas");
    const gl = probe.getContext("webgl2") || probe.getContext("webgl");
    return Boolean(gl);
  } catch {
    return false;
  }
}

/** Deterministic SVG miniature pattern for visual corner AprilTag calibration markers */
function CornerTagSvg({ id }: { id: number }) {
  const cells: boolean[] = [];
  let seed = (id + 1) * 2654435761;
  for (let i = 0; i < 36; i++) {
    const r = Math.floor(i / 6);
    const c = i % 6;
    if (r === 0 || r === 5 || c === 0 || c === 5) {
      cells.push(true);
    } else {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      cells.push(((seed >> 24) & 1) === 1);
    }
  }
  return (
    <svg viewBox="0 0 8 8" className="h-14 w-14 rounded bg-white p-1 shadow-lg">
      {cells.map((filled, idx) => {
        const r = Math.floor(idx / 6);
        const c = idx % 6;
        return filled ? (
          <rect key={idx} x={c + 1} y={r + 1} width={1} height={1} fill="#05070D" />
        ) : null;
      })}
    </svg>
  );
}

/**
 * Full-Body 3D Avatar Mirror Stage built on raw `three` (zero `@react-three/fiber` dependency).
 *
 * Supports:
 * - Built-in zero-download 3D articulated humanoid with live face blink/smile, floor-locked feet & projector wall reticle
 * - Drag-and-drop `.vrm` avatars via `@pixiv/three-vrm`
 * - Drag-and-drop Ready Player Me / Mixamo `.glb` avatars via `three`'s `GLTFLoader`
 * - Outbound VMC/OSC UDP relay toggle, 4-Corner AprilTag projector wall calibration & 1/120s Blackmagic preset
 * - Clean WebGL resource disposal & headless `happy-dom` non-WebGL fallback with zero console errors
 */
export function AvatarMirror3DStage({
  channel,
  serviceUrl = DEFAULT_TRACKER_SERVICE_URL,
  mirrorX = true,
  stageCalibration,
  onChangeMirrorX,
  onSaveCalibration,
  className = "",
}: AvatarMirror3DStageProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const client = useMemo(() => new SpatialTrackerServiceClient(serviceUrl), [serviceUrl]);

  const [webglSupported] = useState<boolean>(() => canUseWebGL());
  const [cameraMode, setCameraMode] = useState<"mirror" | "orbit">("mirror");
  const [avatarFormat, setAvatarFormat] = useState<AvatarFormatKind>("builtin");
  const [avatarLabel, setAvatarLabel] = useState<string>("Built-in 3D Humanoid");
  const [dropActive, setDropActive] = useState(false);
  const [calibrating, setCalibrating] = useState(false);
  const [vmcOutbound, setVmcOutbound] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [hud, setHud] = useState<AvatarHudSnapshot>(EMPTY_HUD);

  const cameraModeRef = useRef(cameraMode);
  const vmcOutboundRef = useRef(vmcOutbound);
  const calibratingRef = useRef(calibrating);
  const calibrationRef = useRef<ProjectorStageCalibration>(
    stageCalibration ?? createDefaultProjectorCalibration(mirrorX),
  );
  const orbitAnglesRef = useRef<{ yaw: number; pitch: number; dist: number }>({
    yaw: 0.38,
    pitch: 0.22,
    dist: 3.3,
  });
  const dragOrbitRef = useRef<{ x: number; y: number } | null>(null);
  const loadExternalAvatarRef = useRef<((file: File) => Promise<void>) | null>(null);
  const resetBuiltinAvatarRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    cameraModeRef.current = cameraMode;
  }, [cameraMode]);
  useEffect(() => {
    vmcOutboundRef.current = vmcOutbound;
  }, [vmcOutbound]);
  useEffect(() => {
    calibratingRef.current = calibrating;
  }, [calibrating]);
  useEffect(() => {
    calibrationRef.current = stageCalibration ?? createDefaultProjectorCalibration(mirrorX);
  }, [stageCalibration, mirrorX]);

  // Auto-hydrate persisted 4-corner projector wall calibration from :8770 when prop is unset
  useEffect(() => {
    if (stageCalibration) return;
    let alive = true;
    void client
      .getStageCalibration()
      .then((res) => {
        if (!alive || !res?.calibration) return;
        calibrationRef.current = res.calibration;
        onSaveCalibration?.(res.calibration);
      })
      .catch(() => {
        // Silent when local :8770 backend is offline
      });
    return () => {
      alive = false;
    };
  }, [client, stageCalibration, onSaveCalibration]);

  const flashNotice = useCallback((msg: string) => {
    setStatusNotice(msg);
    if (typeof window !== "undefined") {
      window.setTimeout(() => {
        setStatusNotice((prev) => (prev === msg ? null : prev));
      }, 2800);
    }
  }, []);

  // Subscribe to channel for throttled HUD updates + auto AprilTag calibration + optional VMC outbound relay
  useEffect(() => {
    let lastHudMs = 0;
    let lastVmcMs = 0;

    const handleFrame = (frame: SpatialFrame) => {
      const now = frame.timestampMs || performance.now();

      // Auto-solve 4-corner AprilTag calibration when calibration overlay is active
      if (calibratingRef.current && frame.semantics?.fiducials && frame.semantics.fiducials.length >= 4) {
        const solved = solveProjectorCalibrationFromTags(frame.semantics.fiducials, {
          mirrorMode: mirrorX,
          nowMs: Date.now(),
        });
        if (solved.ok && solved.calibration) {
          calibratingRef.current = false;
          setCalibrating(false);
          calibrationRef.current = solved.calibration;
          onSaveCalibration?.(solved.calibration);
          void client.saveStageCalibration(solved.calibration).catch(() => {});
          flashNotice(
            `Calibrated ${solved.calibration.wallPlane.widthM}m × ${solved.calibration.wallPlane.heightM}m projector wall`,
          );
        }
      }

      // Stream VMC outbound UDP (~30Hz) when enabled
      if (vmcOutboundRef.current && frame.avatar && now - lastVmcMs >= 33) {
        lastVmcMs = now;
        void client.sendVmcAvatar(frame.avatar).catch(() => {});
      }

      if (now - lastHudMs >= 160) {
        lastHudMs = now;
        const av = frame.avatar ?? null;
        const act = frame.bodyActions ?? null;
        const lastEvt = act?.events && act.events.length > 0 ? act.events[act.events.length - 1] : null;
        setHud({
          present: Boolean(av && av.presenceAlpha > 0.1),
          sourceRig: av?.sourceRig ?? frame.pose?.rigFormat ?? "—",
          engineId: av?.engineId ?? frame.activeEngines.pose ?? "—",
          locomotion: act?.locomotion ?? "idle",
          activeActions: act?.activeActions ?? [],
          recentEvent: lastEvt
            ? `${lastEvt.kind}${lastEvt.objectLabel ? ` (${lastEvt.objectLabel})` : ""}`
            : null,
          footSkateMmPerSec: av?.footSkateMmPerSec ?? 0,
          leftFootLocked: Boolean(av?.footLock.left.locked),
          rightFootLocked: Boolean(av?.footLock.right.locked),
          hasNativeRotations: Boolean(av?.hasNativeRotations),
          lowerBodyTracked: av?.lowerBodyTracked !== false,
          stageZone: av?.stageZone ?? "outside",
          turnYawDeg: av?.turnYawDeg ?? 0,
          wallCursor: act?.wallCursor
            ? {
                u: act.wallCursor.u,
                v: act.wallCursor.v,
                distanceM: act.wallCursor.distanceM,
              }
            : null,
          bonesCount: av ? Object.keys(av.bones).length : 0,
        });
      }
    };

    const unsub = channel.subscribe(handleFrame);
    handleFrame(channel.getLatestFrame());
    return unsub;
  }, [channel, client, flashNotice, mirrorX, onSaveCalibration]);

  // Raw Three.js WebGL Stage (lazy-imported, cleanly disposed, skipped safely in happy-dom)
  useEffect(() => {
    if (!webglSupported) return;
    const host = mountRef.current;
    if (!host) return;

    let cancelled = false;
    let rafId = 0;
    let resizeObs: ResizeObserver | null = null;
    let unsubChannel: (() => void) | null = null;
    let activeObjectUrl: string | null = null;

    let cleanupFn: (() => void) | null = null;

    void (async () => {
      try {
        const THREE = await import("three");
        if (cancelled) return;

        const renderer = new THREE.WebGLRenderer({
          antialias: true,
          alpha: true,
          powerPreference: "high-performance",
        });
        renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
        renderer.setClearColor(0x050811, 1);
        renderer.domElement.style.width = "100%";
        renderer.domElement.style.height = "100%";
        renderer.domElement.style.display = "block";
        host.innerHTML = "";
        host.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        scene.fog = new THREE.FogExp2(0x050811, 0.085);

        const camera = new THREE.PerspectiveCamera(44, 16 / 9, 0.08, 40);
        camera.position.set(0, 1.45, 3.6);
        camera.lookAt(0, 1.05, 0);

        // Lighting
        scene.add(new THREE.AmbientLight(0xdbeafe, 0.72));
        const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
        keyLight.position.set(2.2, 4.2, 3.0);
        scene.add(keyLight);
        const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.85);
        rimLight.position.set(-2.5, 2.4, -2.2);
        scene.add(rimLight);
        const floorFill = new THREE.PointLight(0x34d399, 0.55, 8);
        floorFill.position.set(0, 0.25, 1.4);
        scene.add(floorFill);

        // Room Floor Grid (Y = 0)
        const floorGrid = new THREE.GridHelper(8, 16, 0x38bdf8, 0x1e293b);
        floorGrid.position.y = 0;
        scene.add(floorGrid);

        // 3D Stage-Box Perimeter (active performer zone on floor)
        const stageBoxGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(3.2, 0.02, 3.6));
        const stageBoxMat = new THREE.LineBasicMaterial({
          color: 0x34d399,
          transparent: true,
          opacity: 0.45,
        });
        const stageBoxMesh = new THREE.LineSegments(stageBoxGeo, stageBoxMat);
        stageBoxMesh.position.set(0, 0.01, 2.15);
        scene.add(stageBoxMesh);

        // Projector Wall Plane Frame (at Z = 0) + Live 3D Wall Pointing Reticle
        const wallGroup = new THREE.Group();
        const wallFrameGeo = new THREE.EdgesGeometry(new THREE.PlaneGeometry(2.6, 1.46));
        const wallFrameMat = new THREE.LineBasicMaterial({
          color: 0x38bdf8,
          transparent: true,
          opacity: 0.45,
        });
        const wallFrame = new THREE.LineSegments(wallFrameGeo, wallFrameMat);
        wallFrame.position.set(0, 1.35, 0);
        wallGroup.add(wallFrame);

        const reticleGeo = new THREE.RingGeometry(0.035, 0.06, 24);
        const reticleMat = new THREE.MeshBasicMaterial({
          color: 0xf43f5e,
          side: THREE.DoubleSide,
        });
        const wallReticle = new THREE.Mesh(reticleGeo, reticleMat);
        wallReticle.visible = false;
        wallGroup.add(wallReticle);
        scene.add(wallGroup);

        // Foot-Lock Contact Rings (Left & Right)
        const footRingGeo = new THREE.RingGeometry(0.08, 0.11, 28);
        footRingGeo.rotateX(-Math.PI / 2);
        const leftFootRingMat = new THREE.MeshBasicMaterial({
          color: 0x34d399,
          transparent: true,
          opacity: 0.85,
          side: THREE.DoubleSide,
        });
        const rightFootRingMat = new THREE.MeshBasicMaterial({
          color: 0x34d399,
          transparent: true,
          opacity: 0.85,
          side: THREE.DoubleSide,
        });
        const leftFootRing = new THREE.Mesh(footRingGeo, leftFootRingMat);
        const rightFootRing = new THREE.Mesh(footRingGeo, rightFootRingMat);
        leftFootRing.position.y = 0.006;
        rightFootRing.position.y = 0.006;
        leftFootRing.visible = false;
        rightFootRing.visible = false;
        scene.add(leftFootRing, rightFootRing);

        // Built-in Procedural Articulated 3D Humanoid (zero external asset needed!)
        const builtinGroup = new THREE.Group();
        const jointMat = new THREE.MeshStandardMaterial({
          color: 0x38bdf8,
          roughness: 0.3,
          metalness: 0.45,
          emissive: 0x0ea5e9,
          emissiveIntensity: 0.25,
        });
        const boneMat = new THREE.MeshStandardMaterial({
          color: 0xe2e8f0,
          roughness: 0.35,
          metalness: 0.35,
        });
        const torsoMat = new THREE.MeshStandardMaterial({
          color: 0x1e293b,
          roughness: 0.4,
          metalness: 0.5,
          emissive: 0x0f172a,
        });
        const headMat = new THREE.MeshStandardMaterial({
          color: 0xf8fafc,
          roughness: 0.25,
          metalness: 0.2,
        });
        const eyeMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });

        const JOINT_NAMES: HumanoidBoneName[] = [
          "hips",
          "spine",
          "chest",
          "neck",
          "head",
          "leftUpperArm",
          "leftLowerArm",
          "leftHand",
          "rightUpperArm",
          "rightLowerArm",
          "rightHand",
          "leftUpperLeg",
          "leftLowerLeg",
          "leftFoot",
          "rightUpperLeg",
          "rightLowerLeg",
          "rightFoot",
        ];

        const jointSphereGeo = new THREE.SphereGeometry(0.042, 16, 12);
        const jointMeshes = new Map<HumanoidBoneName, InstanceType<typeof THREE.Mesh>>();
        for (const name of JOINT_NAMES) {
          const m = new THREE.Mesh(jointSphereGeo, jointMat);
          if (name === "head") m.scale.set(0.001, 0.001, 0.001);
          builtinGroup.add(m);
          jointMeshes.set(name, m);
        }

        // Stylized Head with Eyes (blink) + Smile Bar (blendshapes!)
        const headGroup = new THREE.Group();
        const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.115, 22, 18), headMat);
        headMesh.scale.set(0.88, 1.04, 0.94);
        headGroup.add(headMesh);
        const eyeGeo = new THREE.SphereGeometry(0.017, 12, 10);
        const leftEye = new THREE.Mesh(eyeGeo, eyeMat);
        const rightEye = new THREE.Mesh(eyeGeo, eyeMat);
        leftEye.position.set(0.038, 0.02, 0.095);
        rightEye.position.set(-0.038, 0.02, 0.095);
        const mouthBar = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.012, 0.014), eyeMat);
        mouthBar.position.set(0, -0.04, 0.098);
        headGroup.add(leftEye, rightEye, mouthBar);
        builtinGroup.add(headGroup);

        // Stylized Torso Core
        const torsoMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.125, 0.28, 10, 18), torsoMat);
        builtinGroup.add(torsoMesh);

        // Articulated Limb Capsules connecting joints
        const LIMB_PAIRS: Array<[HumanoidBoneName, HumanoidBoneName, number]> = [
          ["hips", "chest", 0.055],
          ["chest", "neck", 0.042],
          ["chest", "leftUpperArm", 0.044],
          ["leftUpperArm", "leftLowerArm", 0.042],
          ["leftLowerArm", "leftHand", 0.034],
          ["chest", "rightUpperArm", 0.044],
          ["rightUpperArm", "rightLowerArm", 0.042],
          ["rightLowerArm", "rightHand", 0.034],
          ["hips", "leftUpperLeg", 0.05],
          ["leftUpperLeg", "leftLowerLeg", 0.052],
          ["leftLowerLeg", "leftFoot", 0.04],
          ["hips", "rightUpperLeg", 0.05],
          ["rightUpperLeg", "rightLowerLeg", 0.052],
          ["rightLowerLeg", "rightFoot", 0.04],
        ];
        const unitCylGeo = new THREE.CylinderGeometry(1, 0.85, 1, 14);
        const limbMeshes = LIMB_PAIRS.map(([a, b, r]) => ({
          a,
          b,
          radius: r,
          mesh: new THREE.Mesh(unitCylGeo, boneMat),
        }));
        for (const l of limbMeshes) builtinGroup.add(l.mesh);

        // Stylized Feet Shoes
        const shoeGeo = new THREE.BoxGeometry(0.095, 0.055, 0.21);
        const leftShoe = new THREE.Mesh(shoeGeo, torsoMat);
        const rightShoe = new THREE.Mesh(shoeGeo, torsoMat);
        builtinGroup.add(leftShoe, rightShoe);

        scene.add(builtinGroup);

        // External loaded VRM or GLB state
        let activeVrm: {
          scene: InstanceType<typeof THREE.Object3D>;
          humanoid?: { getNormalizedBoneNode: (name: string) => InstanceType<typeof THREE.Object3D> | null };
          expressionManager?: { setValue: (name: string, val: number) => void };
          update: (dt: number) => void;
        } | null = null;
        let activeGlbRoot: InstanceType<typeof THREE.Object3D> | null = null;
        let activeGlbBones = new Map<HumanoidBoneName, InstanceType<typeof THREE.Object3D>>();

        const disposeExternalAvatar = () => {
          if (activeVrm) {
            scene.remove(activeVrm.scene);
            activeVrm = null;
          }
          if (activeGlbRoot) {
            scene.remove(activeGlbRoot);
            activeGlbRoot = null;
          }
          activeGlbBones.clear();
          if (activeObjectUrl) {
            URL.revokeObjectURL(activeObjectUrl);
            activeObjectUrl = null;
          }
        };

        resetBuiltinAvatarRef.current = () => {
          disposeExternalAvatar();
          builtinGroup.visible = true;
          setAvatarFormat("builtin");
          setAvatarLabel("Built-in 3D Humanoid");
        };

        loadExternalAvatarRef.current = async (file: File) => {
          const lower = file.name.toLowerCase();
          if (!lower.endsWith(".vrm") && !lower.endsWith(".glb") && !lower.endsWith(".gltf")) {
            flashNotice("Drop a .vrm or .glb avatar file");
            return;
          }
          const url = URL.createObjectURL(file);
          try {
            const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
            const loader = new GLTFLoader();
            if (lower.endsWith(".vrm")) {
              const { VRMLoaderPlugin } = await import("@pixiv/three-vrm");
              loader.register((parser) => new VRMLoaderPlugin(parser));
            }
            const gltf = await loader.loadAsync(url);
            if (cancelled) {
              URL.revokeObjectURL(url);
              return;
            }
            disposeExternalAvatar();
            activeObjectUrl = url;

            const vrmObj = (gltf.userData as { vrm?: typeof activeVrm }).vrm;
            if (vrmObj) {
              activeVrm = vrmObj;
              scene.add(vrmObj.scene);
              builtinGroup.visible = false;
              setAvatarFormat("vrm");
              setAvatarLabel(file.name);
              flashNotice(`Loaded VRM avatar: ${file.name}`);
            } else {
              activeGlbRoot = gltf.scene;
              activeGlbBones = new Map();
              gltf.scene.traverse((obj) => {
                const mapped = normalizeExternalBoneName(obj.name);
                if (mapped && !activeGlbBones.has(mapped)) {
                  activeGlbBones.set(mapped, obj);
                }
              });
              scene.add(gltf.scene);
              builtinGroup.visible = false;
              setAvatarFormat("glb");
              setAvatarLabel(`${file.name} (${activeGlbBones.size} bones)`);
              flashNotice(`Loaded GLB avatar (${activeGlbBones.size} bones mapped)`);
            }
          } catch (err) {
            URL.revokeObjectURL(url);
            flashNotice(`Avatar load error: ${err instanceof Error ? err.message : String(err)}`);
          }
        };

        // Default rest standing joints when idle before first person walks in
        const REST_JOINTS: Record<HumanoidBoneName, Vec3> = {
          hips: { x: 0, y: 0.94, z: 0 },
          spine: { x: 0, y: 1.12, z: 0 },
          chest: { x: 0, y: 1.34, z: 0 },
          upperChest: { x: 0, y: 1.4, z: 0 },
          neck: { x: 0, y: 1.48, z: 0 },
          head: { x: 0, y: 1.64, z: 0 },
          leftShoulder: { x: 0.1, y: 1.38, z: 0 },
          leftUpperArm: { x: 0.2, y: 1.36, z: 0 },
          leftLowerArm: { x: 0.26, y: 1.09, z: 0.03 },
          leftHand: { x: 0.28, y: 0.84, z: 0.06 },
          rightShoulder: { x: -0.1, y: 1.38, z: 0 },
          rightUpperArm: { x: -0.2, y: 1.36, z: 0 },
          rightLowerArm: { x: -0.26, y: 1.09, z: 0.03 },
          rightHand: { x: -0.28, y: 0.84, z: 0.06 },
          leftUpperLeg: { x: 0.11, y: 0.9, z: 0 },
          leftLowerLeg: { x: 0.11, y: 0.46, z: 0.02 },
          leftFoot: { x: 0.11, y: 0.04, z: 0 },
          leftToes: { x: 0.11, y: 0.02, z: 0.14 },
          rightUpperLeg: { x: -0.11, y: 0.9, z: 0 },
          rightLowerLeg: { x: -0.11, y: 0.46, z: 0.02 },
          rightFoot: { x: -0.11, y: 0.04, z: 0 },
          rightToes: { x: -0.11, y: 0.02, z: 0.14 },
          leftThumbMetacarpal: { x: 0, y: 0, z: 0 },
          leftThumbProximal: { x: 0, y: 0, z: 0 },
          leftThumbDistal: { x: 0, y: 0, z: 0 },
          leftIndexProximal: { x: 0, y: 0, z: 0 },
          leftIndexIntermediate: { x: 0, y: 0, z: 0 },
          leftIndexDistal: { x: 0, y: 0, z: 0 },
          leftMiddleProximal: { x: 0, y: 0, z: 0 },
          leftMiddleIntermediate: { x: 0, y: 0, z: 0 },
          leftMiddleDistal: { x: 0, y: 0, z: 0 },
          leftRingProximal: { x: 0, y: 0, z: 0 },
          leftRingIntermediate: { x: 0, y: 0, z: 0 },
          leftRingDistal: { x: 0, y: 0, z: 0 },
          leftLittleProximal: { x: 0, y: 0, z: 0 },
          leftLittleIntermediate: { x: 0, y: 0, z: 0 },
          leftLittleDistal: { x: 0, y: 0, z: 0 },
          rightThumbMetacarpal: { x: 0, y: 0, z: 0 },
          rightThumbProximal: { x: 0, y: 0, z: 0 },
          rightThumbDistal: { x: 0, y: 0, z: 0 },
          rightIndexProximal: { x: 0, y: 0, z: 0 },
          rightIndexIntermediate: { x: 0, y: 0, z: 0 },
          rightIndexDistal: { x: 0, y: 0, z: 0 },
          rightMiddleProximal: { x: 0, y: 0, z: 0 },
          rightMiddleIntermediate: { x: 0, y: 0, z: 0 },
          rightMiddleDistal: { x: 0, y: 0, z: 0 },
          rightRingProximal: { x: 0, y: 0, z: 0 },
          rightRingIntermediate: { x: 0, y: 0, z: 0 },
          rightRingDistal: { x: 0, y: 0, z: 0 },
          rightLittleProximal: { x: 0, y: 0, z: 0 },
          rightLittleIntermediate: { x: 0, y: 0, z: 0 },
          rightLittleDistal: { x: 0, y: 0, z: 0 },
        };

        const tmpA = new THREE.Vector3();
        const tmpDir = new THREE.Vector3();
        const tmpMid = new THREE.Vector3();
        const upY = new THREE.Vector3(0, 1, 0);
        const tmpQuat = new THREE.Quaternion();
        const tmpTargetQuat = new THREE.Quaternion();
        const tmpEuler = new THREE.Euler(0, 0, 0, "YXZ");
        const tmpShoeOffset = new THREE.Vector3();

        // 60fps render-time smoothing state so 4–25Hz 3D pose engines animate like butter
        const smoothJoints = new Map<HumanoidBoneName, InstanceType<typeof THREE.Vector3>>();
        const smoothTorsoQuat = new THREE.Quaternion();
        const smoothHeadQuat = new THREE.Quaternion();
        const smoothRootPos = new THREE.Vector3(0, 0.94, 1.2);
        let smoothInit = false;

        let latestFrame: SpatialFrame = channel.getLatestFrame();
        unsubChannel = channel.subscribe((f) => {
          latestFrame = f;
        });

        const resize = () => {
          const w = Math.max(10, host.clientWidth);
          const h = Math.max(10, host.clientHeight);
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h, false);
        };
        resize();
        resizeObs = new ResizeObserver(resize);
        resizeObs.observe(host);

        let lastAnimMs = performance.now();

        const animate = (nowMs: number) => {
          if (cancelled) return;
          rafId = window.requestAnimationFrame(animate);
          if (typeof document !== "undefined" && document.hidden) return;
          const dtSec = Math.min(0.05, Math.max(0.004, (nowMs - lastAnimMs) / 1000));
          lastAnimMs = nowMs;

          const av: SpatialAvatarPose | null = latestFrame.avatar ?? null;
          const cal = latestFrame.stageCalibration ?? calibrationRef.current;

          if (!av) {
            smoothInit = false;
          }
          const smoothAlpha = smoothInit ? 1 - Math.exp(-dtSec * 16) : 1;

          // Center stage-centered Z offset so the avatar stands cleanly near world origin in Mirror view
          const zBias = av ? av.rootPositionM.z - 1.2 : 0;
          const mapPos = (p: Vec3): Vec3 => ({ x: p.x, y: p.y, z: p.z - zBias });

          // Update wall pointing reticle
          const wc = latestFrame.bodyActions?.wallCursor;
          if (wc) {
            wallReticle.visible = true;
            const wx = (wc.u - 0.5) * cal.wallPlane.widthM;
            const wy = cal.wallPlane.originM.y + (0.5 - wc.v) * cal.wallPlane.heightM;
            wallReticle.position.set(wx, wy, 0.02);
          } else {
            wallReticle.visible = false;
          }

          // Update built-in humanoid
          if (builtinGroup.visible) {
            const jMap = av?.worldJointsM ?? REST_JOINTS;
            const breathe = av ? 0 : Math.sin(nowMs * 0.0022) * 0.012;
            const getJ = (b: HumanoidBoneName): InstanceType<typeof THREE.Vector3> => {
              const raw = jMap[b] ?? REST_JOINTS[b];
              const target = av
                ? mapPos(raw)
                : { x: raw.x, y: raw.y + breathe, z: raw.z + 1.2 };
              let cur = smoothJoints.get(b);
              if (!cur) {
                cur = new THREE.Vector3(target.x, target.y, target.z);
                smoothJoints.set(b, cur);
              } else if (av) {
                cur.lerp(tmpA.set(target.x, target.y, target.z), smoothAlpha);
              } else {
                cur.set(target.x, target.y, target.z);
              }
              return cur;
            };

            for (const [b, mesh] of jointMeshes.entries()) {
              const pt = getJ(b);
              mesh.position.copy(pt);
            }

            for (const l of limbMeshes) {
              const pa = getJ(l.a);
              const pb = getJ(l.b);
              const dist = Math.max(0.02, pa.distanceTo(pb));
              tmpMid.addVectors(pa, pb).multiplyScalar(0.5);
              tmpDir.subVectors(pb, pa).normalize();
              tmpQuat.setFromUnitVectors(upY, tmpDir);
              l.mesh.position.copy(tmpMid);
              l.mesh.quaternion.copy(tmpQuat);
              l.mesh.scale.set(l.radius, dist, l.radius);
            }

            const hipsP = getJ("hips");
            const chestP = getJ("chest");
            torsoMesh.position.set(
              (hipsP.x + chestP.x) * 0.5,
              (hipsP.y + chestP.y) * 0.5,
              (hipsP.z + chestP.z) * 0.5,
            );
            const torsoLen = Math.max(0.24, Math.min(0.65, hipsP.distanceTo(chestP)));
            torsoMesh.scale.set(1, torsoLen / 0.52, 0.78);
            if (av) {
              const tq = av.worldBones?.chest ?? av.rootRotationQuat;
              tmpTargetQuat.set(tq[0], tq[1], tq[2], tq[3]).normalize();
              if (smoothInit) smoothTorsoQuat.slerp(tmpTargetQuat, smoothAlpha);
              else smoothTorsoQuat.copy(tmpTargetQuat);
              torsoMesh.quaternion.copy(smoothTorsoQuat);
            } else {
              torsoMesh.quaternion.identity();
            }

            const headP = getJ("head");
            headGroup.position.copy(headP);
            if (av) {
              const hq = av.worldBones?.head ?? av.rootRotationQuat;
              tmpTargetQuat.set(hq[0], hq[1], hq[2], hq[3]).normalize();
              if (smoothInit) smoothHeadQuat.slerp(tmpTargetQuat, smoothAlpha);
              else smoothHeadQuat.copy(tmpTargetQuat);
              headGroup.quaternion.copy(smoothHeadQuat);
            } else {
              headGroup.quaternion.identity();
            }

            // Animate eyes & mouth from 52 ARKit blendshapes
            const bs = av?.blendshapes;
            const blinkL = bs?.eyeBlinkLeft ?? 0;
            const blinkR = bs?.eyeBlinkRight ?? 0;
            const jawOpen = bs?.jawOpen ?? 0;
            const smile = ((bs?.mouthSmileLeft ?? 0) + (bs?.mouthSmileRight ?? 0)) * 0.5;
            leftEye.scale.y = Math.max(0.12, 1 - blinkL * 0.9);
            rightEye.scale.y = Math.max(0.12, 1 - blinkR * 0.9);
            mouthBar.scale.set(1 + smile * 0.6, 1 + jawOpen * 3.0, 1);

            // Orient shoes along pelvis horizontal yaw so feet point in the avatar's facing direction
            tmpEuler.setFromQuaternion(smoothTorsoQuat, "YXZ");
            const footYawQuat = tmpQuat.setFromAxisAngle(upY, av ? tmpEuler.y : 0);
            tmpShoeOffset.set(0, 0, 0.045).applyQuaternion(footYawQuat);
            const lFootP = getJ("leftFoot");
            const rFootP = getJ("rightFoot");
            leftShoe.position.set(lFootP.x + tmpShoeOffset.x, Math.max(0.028, lFootP.y), lFootP.z + tmpShoeOffset.z);
            rightShoe.position.set(rFootP.x + tmpShoeOffset.x, Math.max(0.028, rFootP.y), rFootP.z + tmpShoeOffset.z);
            leftShoe.quaternion.copy(footYawQuat);
            rightShoe.quaternion.copy(footYawQuat);
          }

          // Drive loaded VRM avatar (60fps slerped bone rotations)
          if (activeVrm && av) {
            const rootP = mapPos(av.rootPositionM);
            smoothRootPos.lerp(tmpA.set(rootP.x, 0, rootP.z), smoothAlpha);
            activeVrm.scene.position.copy(smoothRootPos);
            if (activeVrm.humanoid) {
              for (const [bName, q] of Object.entries(av.bones)) {
                if (!q) continue;
                const node = activeVrm.humanoid.getNormalizedBoneNode(bName);
                if (node) {
                  tmpTargetQuat.set(q[0], q[1], q[2], q[3]).normalize();
                  if (smoothInit) node.quaternion.slerp(tmpTargetQuat, smoothAlpha);
                  else node.quaternion.copy(tmpTargetQuat);
                }
              }
            }
            if (activeVrm.expressionManager && av.blendshapes) {
              activeVrm.expressionManager.setValue("blinkLeft", av.blendshapes.eyeBlinkLeft ?? 0);
              activeVrm.expressionManager.setValue("blinkRight", av.blendshapes.eyeBlinkRight ?? 0);
              activeVrm.expressionManager.setValue(
                "happy",
                ((av.blendshapes.mouthSmileLeft ?? 0) + (av.blendshapes.mouthSmileRight ?? 0)) * 0.5,
              );
              activeVrm.expressionManager.setValue("aa", av.blendshapes.jawOpen ?? 0);
            }
            activeVrm.update(dtSec);
          }

          // Drive loaded Ready Player Me / Mixamo GLB avatar (60fps slerped bone rotations)
          if (activeGlbRoot && av) {
            const rootP = mapPos(av.rootPositionM);
            smoothRootPos.lerp(tmpA.set(rootP.x, 0, rootP.z), smoothAlpha);
            activeGlbRoot.position.copy(smoothRootPos);
            for (const [bName, q] of Object.entries(av.bones) as Array<[HumanoidBoneName, [number, number, number, number] | undefined]>) {
              if (!q) continue;
              const node = activeGlbBones.get(bName);
              if (node) {
                tmpTargetQuat.set(q[0], q[1], q[2], q[3]).normalize();
                if (smoothInit) node.quaternion.slerp(tmpTargetQuat, smoothAlpha);
                else node.quaternion.copy(tmpTargetQuat);
              }
            }
          }

          if (av) {
            smoothInit = true;
          }

          // Foot-lock contact rings
          if (av) {
            const lf = mapPos(av.footLock.left.anchorM);
            const rf = mapPos(av.footLock.right.anchorM);
            leftFootRing.visible = av.footLock.left.weight > 0.15;
            rightFootRing.visible = av.footLock.right.weight > 0.15;
            leftFootRing.position.set(lf.x, 0.008, lf.z);
            rightFootRing.position.set(rf.x, 0.008, rf.z);
            leftFootRingMat.color.setHex(av.footLock.left.locked ? 0x34d399 : 0xfbbf24);
            rightFootRingMat.color.setHex(av.footLock.right.locked ? 0x34d399 : 0xfbbf24);
          } else {
            leftFootRing.visible = false;
            rightFootRing.visible = false;
          }

          // Camera positioning (Mirror vs 3D Orbit)
          const focusY = av ? Math.max(0.75, av.rootPositionM.y + 0.1) : 1.05;
          const focusZ = 1.2;
          if (cameraModeRef.current === "mirror") {
            camera.position.set(0, 1.38, 3.65);
            camera.lookAt(0, focusY, focusZ);
          } else {
            const { yaw, pitch, dist } = orbitAnglesRef.current;
            camera.position.set(
              Math.sin(yaw) * Math.cos(pitch) * dist,
              focusY + Math.sin(pitch) * dist,
              focusZ + Math.cos(yaw) * Math.cos(pitch) * dist,
            );
            camera.lookAt(0, focusY, focusZ);
          }

          renderer.render(scene, camera);
        };

        rafId = window.requestAnimationFrame(animate);

        cleanupFn = () => {
          window.cancelAnimationFrame(rafId);
          resizeObs?.disconnect();
          unsubChannel?.();
          disposeExternalAvatar();
          scene.traverse((obj) => {
            const mesh = obj as { geometry?: { dispose: () => void }; material?: unknown };
            mesh.geometry?.dispose?.();
            const mat = mesh.material;
            if (Array.isArray(mat)) {
              for (const m of mat) (m as { dispose?: () => void }).dispose?.();
            } else if (mat) {
              (mat as { dispose?: () => void }).dispose?.();
            }
          });
          renderer.dispose();
          renderer.domElement.remove();
        };
      } catch {
        // Silent graceful degradation if WebGL context creation fails
      }
    })();

    return () => {
      cancelled = true;
      loadExternalAvatarRef.current = null;
      resetBuiltinAvatarRef.current = null;
      cleanupFn?.();
    };
  }, [channel, flashNotice, webglSupported]);

  const handleToggleVmc = async () => {
    const next = !vmcOutbound;
    setVmcOutbound(next);
    try {
      await client.configureVmcOutput({ enabled: next, host: "127.0.0.1", port: 39540 });
      flashNotice(next ? "VMC Outbound ON (127.0.0.1:39540)" : "VMC Outbound OFF");
    } catch {
      flashNotice("Local tracker :8770 offline — VMC relay queued");
    }
  };

  const handleProjectorShutter = async () => {
    try {
      const res = await client.applyProjectorCameraPreset({
        shutterDenom: 120,
        iso: 1600,
        wbKelvin: 5000,
      });
      flashNotice(res.ok ? "Blackmagic locked: 1/120s · ISO 1600 · 5000K" : (res.error ?? "Phone not connected"));
    } catch {
      flashNotice("Connect iPhone Blackmagic Camera on :8770 to lock 1/120s shutter");
    }
  };

  const handleFileSelected = async (file: File | null | undefined) => {
    if (!file) return;
    if (loadExternalAvatarRef.current) {
      await loadExternalAvatarRef.current(file);
    } else {
      flashNotice(`Selected ${file.name} (WebGL preview inactive in headless mode)`);
    }
  };

  const cornerTags = useMemo(() => getCalibrationCornerLayout(), []);

  return (
    <div
      data-testid="avatar-mirror-3d-stage"
      className={`relative h-full w-full select-none overflow-hidden bg-[#050811] ${className}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDropActive(true);
      }}
      onDragLeave={() => setDropActive(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDropActive(false);
        void handleFileSelected(e.dataTransfer.files?.[0]);
      }}
      onPointerDown={(e) => {
        if (cameraMode !== "orbit") return;
        const target = e.target as HTMLElement;
        if (target.closest("button") || target.closest("input")) return;
        dragOrbitRef.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerMove={(e) => {
        if (!dragOrbitRef.current || cameraMode !== "orbit") return;
        const dx = e.clientX - dragOrbitRef.current.x;
        const dy = e.clientY - dragOrbitRef.current.y;
        dragOrbitRef.current = { x: e.clientX, y: e.clientY };
        orbitAnglesRef.current.yaw += dx * 0.008;
        orbitAnglesRef.current.pitch = Math.max(
          -0.25,
          Math.min(1.15, orbitAnglesRef.current.pitch + dy * 0.006),
        );
      }}
      onPointerUp={() => {
        dragOrbitRef.current = null;
      }}
      onPointerLeave={() => {
        dragOrbitRef.current = null;
      }}
    >
      {/* WebGL Canvas Host (or zero-error headless fallback card) */}
      {webglSupported ? (
        <div
          ref={mountRef}
          className={`h-full w-full ${cameraMode === "orbit" ? "cursor-grab active:cursor-grabbing" : ""}`}
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[#050811] p-6 text-center text-white/80">
          <UserRound size={32} className="text-sky-400" />
          <p className="text-xs font-semibold text-white">3D Avatar Mirror Stage ({avatarLabel})</p>
          <p className="max-w-sm font-mono text-[10px] text-white/55">
            Rig: {hud.sourceRig} · Locomotion: {hud.locomotion} · Skate: {hud.footSkateMmPerSec.toFixed(1)} mm/s · Bones: {hud.bonesCount}
          </p>
        </div>
      )}

      {/* Hidden File Picker for .vrm and .glb */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".vrm,.glb,.gltf"
        className="hidden"
        onChange={(e) => {
          void handleFileSelected(e.target.files?.[0]);
          e.target.value = "";
        }}
      />

      {/* Drag-and-Drop Overlay */}
      {dropActive && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center border-2 border-dashed border-sky-400 bg-sky-950/60 backdrop-blur-sm">
          <div className="rounded-xl border border-sky-400/50 bg-[#070B14]/90 px-4 py-2.5 text-xs font-semibold text-sky-100">
            Drop `.vrm` or Ready Player Me / Mixamo `.glb` Avatar
          </div>
        </div>
      )}

      {/* 4-Corner AprilTag Full-Stage Calibration Markers */}
      {calibrating && (
        <div className="pointer-events-none absolute inset-0 z-25 bg-black/55">
          {cornerTags.map((tag) => (
            <div
              key={tag.id}
              className="absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-1"
              style={{ left: `${tag.norm.x * 100}%`, top: `${tag.norm.y * 100}%` }}
            >
              <CornerTagSvg id={tag.id} />
              <span className="rounded bg-black/80 px-1.5 py-0.5 font-mono text-[9px] text-sky-200">
                {tag.label}
              </span>
            </div>
          ))}
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-xl border border-sky-400/40 bg-[#070A12]/92 px-4 py-2.5 text-center backdrop-blur-xl">
            <p className="text-xs font-semibold text-sky-100">4-Corner Projector Wall Calibration</p>
            <p className="mt-0.5 text-[10px] text-white/65">
              Point your iPhone at all 4 AprilTags (enable Objects → AprilTag 6DoF) to lock physical wall &amp; floor planes.
            </p>
          </div>
        </div>
      )}

      {/* TOP-RIGHT Controls (Top-Left stays 100% clear for <ActiveGesturePill />!) */}
      <div className="absolute top-3 right-3 z-20 flex flex-wrap items-center justify-end gap-1.5">
        <button
          type="button"
          onClick={() => setCameraMode((m) => (m === "mirror" ? "orbit" : "mirror"))}
          title="Switch between Projector Mirror camera and interactive 3D Orbit"
          className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-[#070A12]/88 px-2 py-1 text-[10px] font-semibold text-white/85 backdrop-blur-xl hover:bg-white/12"
        >
          {cameraMode === "mirror" ? <Orbit size={11} /> : <UserRound size={11} />}
          {cameraMode === "mirror" ? "Orbit 3D" : "Mirror View"}
        </button>

        {onChangeMirrorX && (
          <button
            type="button"
            onClick={() => onChangeMirrorX(!mirrorX)}
            title="Toggle anatomical X-mirror mode for projector facing"
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold backdrop-blur-xl transition ${
              mirrorX
                ? "border-emerald-400/45 bg-emerald-500/20 text-emerald-100"
                : "border-white/15 bg-[#070A12]/88 text-white/75"
            }`}
          >
            <FlipHorizontal2 size={11} />
            Mirror {mirrorX ? "ON" : "OFF"}
          </button>
        )}

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          title="Load a .vrm or Ready Player Me / Mixamo .glb avatar"
          className="inline-flex items-center gap-1 rounded-lg border border-sky-400/40 bg-sky-500/18 px-2 py-1 text-[10px] font-semibold text-sky-100 backdrop-blur-xl hover:bg-sky-500/28"
        >
          <Upload size={11} />
          Load .VRM/.GLB
        </button>

        {avatarFormat !== "builtin" && (
          <button
            type="button"
            onClick={() => resetBuiltinAvatarRef.current?.()}
            className="rounded-lg border border-white/15 bg-[#070A12]/88 px-2 py-1 text-[10px] text-white/75 hover:text-white"
          >
            Reset Rig
          </button>
        )}

        <button
          type="button"
          onClick={() => setCalibrating((v) => !v)}
          title="Display 4-corner AprilTags to calibrate the physical projector wall & 3D stage box"
          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold backdrop-blur-xl transition ${
            calibrating
              ? "border-amber-400/60 bg-amber-500/25 text-amber-100"
              : "border-white/15 bg-[#070A12]/88 text-white/80 hover:bg-white/12"
          }`}
        >
          <ScanLine size={11} />
          {calibrating ? "Stop Calibrate" : "Calibrate Wall"}
        </button>

        <button
          type="button"
          onClick={() => void handleProjectorShutter()}
          title="Lock iPhone Blackmagic Camera to 1/120s shutter · ISO 1600 · 5000K for blur-free projector-room mocap"
          className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-[#070A12]/88 px-2 py-1 text-[10px] font-medium text-white/80 backdrop-blur-xl hover:bg-white/12"
        >
          <Camera size={11} />
          1/120s Preset
        </button>

        <button
          type="button"
          onClick={() => void handleToggleVmc()}
          title="Relay solved 55-bone avatar out over VMC/OSC UDP :39540 (VSeeFace, Blender, Unreal, Unity)"
          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold backdrop-blur-xl transition ${
            vmcOutbound
              ? "border-violet-400/55 bg-violet-500/25 text-violet-100"
              : "border-white/15 bg-[#070A12]/88 text-white/75 hover:bg-white/12"
          }`}
        >
          <Radio size={11} />
          VMC Out {vmcOutbound ? "ON" : "OFF"}
        </button>
      </div>

      {/* Transient Status Toast */}
      {statusNotice && (
        <div className="pointer-events-none absolute top-14 right-3 z-30 inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-[#070B14]/92 px-3 py-1.5 text-[10.5px] font-medium text-emerald-100 backdrop-blur-xl">
          <CheckCircle2 size={12} className="text-emerald-400" />
          {statusNotice}
        </div>
      )}

      {/* BOTTOM-LEFT Compact Avatar & Action Telemetry HUD */}
      <div className="pointer-events-none absolute bottom-3 left-3 z-20 flex flex-col gap-1.5 rounded-xl border border-white/12 bg-[#070A12]/88 px-3 py-2 text-[10px] backdrop-blur-xl">
        <div className="flex flex-wrap items-center gap-2 font-mono">
          <span className="font-semibold text-white">{avatarLabel}</span>
          <span className="rounded bg-white/10 px-1.5 py-0.5 text-[9px] text-sky-200">
            {hud.sourceRig}
          </span>
          {hud.hasNativeRotations && (
            <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-200">
              6DoF QUATS
            </span>
          )}
          {hud.present && !hud.lowerBodyTracked && (
            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-amber-200">
              UPPER-BODY
            </span>
          )}
          <span className="text-white/60">
            Skate <strong className={hud.footSkateMmPerSec < 8 ? "text-emerald-300" : "text-amber-300"}>{hud.footSkateMmPerSec.toFixed(1)}</strong> mm/s
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-[9.5px]">
          <span className="rounded-full border border-sky-400/35 bg-sky-500/15 px-2 py-0.5 font-semibold uppercase text-sky-100">
            {hud.locomotion}
          </span>
          <span className="text-white/70">
            Feet:{" "}
            <span className={hud.leftFootLocked ? "text-emerald-300" : "text-white/45"}>L●</span>{" "}
            <span className={hud.rightFootLocked ? "text-emerald-300" : "text-white/45"}>R●</span>
          </span>
          <span className="text-white/60">Yaw {hud.turnYawDeg.toFixed(0)}°</span>
          <span className="text-white/55">Stage: {hud.stageZone}</span>
          {hud.wallCursor && (
            <span className="text-rose-300">
              Wall ({Math.round(hud.wallCursor.u * 100)}%, {Math.round(hud.wallCursor.v * 100)}%) · {hud.wallCursor.distanceM.toFixed(1)}m
            </span>
          )}
        </div>

        {(hud.activeActions.length > 0 || hud.recentEvent) && (
          <div className="flex flex-wrap items-center gap-1">
            {hud.activeActions.map((act) => (
              <span
                key={act}
                className="rounded-md border border-emerald-400/45 bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-emerald-100"
              >
                {act}
              </span>
            ))}
            {hud.recentEvent && (
              <span className="font-mono text-[9px] text-white/55">Last: {hud.recentEvent}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
