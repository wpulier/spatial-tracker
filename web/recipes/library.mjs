// These recipes ship unchanged in the gallery and the npm package.
// A recipe is JSON data. Callbacks live in separate trusted JavaScript.
export const library = [
  {
    id: "air-cursor",
    title: "Air Cursor",
    category: "Hands",
    capability: "hands",
    task: "Move a cursor with one hand, then pinch and drag to move the target.",
    cue: "Move your hand. Pinch to pick up the disc and release to drop it.",
    setting: "Pinch threshold",
    initial: 60,
    action: "pick-up",
    gesture: (f, k) => (f.controls.pinchStrength ?? 0) >= k && !!f.controls.pointer,
    example: { controls: { pointer: { x: 0.5, y: 0.5, confidence: 1 }, pinchStrength: 1 } },
    failure: "A hand turned edge-on can hide fingertip contact.",
  },
  {
    id: "infinite-canvas",
    title: "Infinite Canvas",
    category: "Hands",
    capability: "hands",
    task: "Pan a workspace with one hand and zoom by changing the distance between two hands.",
    cue: "Move one hand to pan. Spread both hands apart to zoom.",
    setting: "Zoom sensitivity",
    initial: 50,
    action: "zoom",
    gesture: (f, k) => span(f) > 0.58 - 0.45 * k,
    example: { hands: [{ palmCenter: { x: 0.1, y: 0.5 } }, { palmCenter: { x: 0.9, y: 0.5 } }] },
    failure: "Overlapping hands can temporarily interrupt zoom.",
  },
  {
    id: "motion-mirror",
    title: "Motion Mirror",
    category: "Body",
    capability: "pose",
    task: "Draw a real-time mirror of the user's upper body and light it up when a hand is raised.",
    cue: "Step back until your shoulders are visible. Raise either wrist.",
    setting: "Raise height",
    initial: 35,
    action: "raise",
    gesture: (f, k) => {
      const p = f.pose?.landmarks;
      return [15, 16].some((i) => p?.[i] && p[i - 4] && p[i - 4].y - p[i].y > k * 0.3);
    },
    example: {
      pose: { landmarks: Array.from({ length: 17 }, (_, i) => ({ x: 0.5, y: i === 15 ? 0.1 : 0.55 })) },
    },
    failure: "Wrists outside the frame can produce uncertain poses.",
  },
  {
    id: "head-controller",
    title: "Head Controller",
    category: "Face",
    capability: "face",
    task: "Steer an on-screen object by turning your head left and right.",
    cue: "Face the camera, then turn your head slowly to either side.",
    setting: "Turn threshold",
    initial: 45,
    action: "turn",
    gesture: (f, k) => Math.abs(f.face?.yawDeg ?? 0) > k * 36,
    example: { face: { yawDeg: 40 } },
    failure: "Large rotations can move the face outside the tracking range.",
  },
  {
    id: "interactive-zones",
    title: "Interactive Zones",
    category: "Space",
    capability: "hands",
    task: "Trigger an action when a fingertip enters a region of the camera view.",
    cue: "Place your index finger inside the marked area, then move it out.",
    setting: "Zone size",
    initial: 50,
    action: "activate",
    example: { hands: [{ id: "h", indexTip: { x: 0.5, y: 0.5 } }] },
    failure: "A fingertip resting on the boundary may trigger repeated entries.",
  },
  {
    id: "custom-gesture",
    title: "Custom Gesture",
    category: "Plugin",
    capability: "hands",
    task: "Create a custom open-palm gesture that advances the current slide once per opening.",
    cue: "Open your hand to advance. Close it before opening again.",
    setting: "Openness threshold",
    initial: 60,
    action: "advance",
    gesture: (f, k) => (f.hands?.[0]?.openness ?? 0) >= k,
    example: { hands: [{ openness: 1 }] },
    failure: "Partially closed hands may require a different threshold.",
  },
];

export function span(frame) {
  const [a, b] = frame.hands ?? [];
  if (!a?.palmCenter || !b?.palmCenter) return 0;
  return Math.hypot(a.palmCenter.x - b.palmCenter.x, a.palmCenter.y - b.palmCenter.y);
}

export function interaction(item, setting = item.initial) {
  const k = setting / 100;
  const lo = 0.5 - (0.1 + 0.32 * k),
    hi = 1 - lo;
  const recipe = { id: item.id, version: 1, capabilities: [item.capability] };
  const plugins = [];
  if (item.gesture) {
    plugins.push({ id: item.action, gesture: (frame) => item.gesture(frame, k) });
  } else {
    recipe.spatial = {
      version: 1,
      signalChains: [],
      routerGates: [],
      zones: [
        {
          kind: "polygon-2d",
          id: "pad",
          label: "Pad",
          targets: ["hand-index"],
          points: [
            { x: lo, y: lo },
            { x: hi, y: lo },
            { x: hi, y: hi },
            { x: lo, y: hi },
          ],
        },
      ],
    };
    recipe.bindings = { "zone.pad.enter": item.action };
  }
  return { recipe, plugins };
}

export function tests(item, setting = item.initial) {
  const neutral = { timestampMs: 0 };
  const hit = { ...item.example, timestampMs: 50 };
  return [
    {
      ...interaction(item, setting),
      name: item.title + " · held once",
      frames: [neutral, hit, { ...hit, timestampMs: 100 }],
      expected: [item.action],
    },
    {
      ...interaction(item, setting),
      name: item.title + " · empty scene",
      frames: [neutral, { timestampMs: 60 }],
      expected: [],
    },
  ];
}
