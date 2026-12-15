import { options } from "./gesture.mjs";

export default [
  {
    ...options,
    name: "held palm",
    expected: ["next"],
    frames: [0.1, 0.9, 0.9, 0.1].map((openness, i) => ({ timestampMs: i * 40, hands: [{ openness }] })),
  },
  { ...options, name: "idle", frames: [{ timestampMs: 0 }], expected: [] },
];
