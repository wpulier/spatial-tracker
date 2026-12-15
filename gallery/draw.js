import { span } from "../web/recipes/library.mjs";

const tau = Math.PI * 2;
const clamp = (x) => Math.min(1, Math.max(0, x));
const ink = "#fcfcff",
  lime = "#d7ff62";
const ribs = [
  [0, 1, 2, 3, 4],
  [0, 5, 6, 7, 8],
  [5, 9, 10, 11, 12],
  [9, 13, 14, 15, 16],
  [13, 17, 18, 19, 20],
  [17, 0],
];
const skeleton = [
  [11, 12, 14, 16],
  [11, 13, 15],
  [11, 23, 24, 12],
  [23, 25, 27],
  [24, 26, 28],
];

const palettes = {
  "air-cursor": ["#263cd9", "#455dfe"],
  "infinite-canvas": ["#072f40", "#107768"],
  "motion-mirror": ["#51269d", "#9254df"],
  "head-controller": ["#9e284c", "#df6054"],
  "interactive-zones": ["#19234b", "#364a79"],
  "custom-gesture": ["#1053a3", "#0d8ca7"],
};

// A procedural frame stream keeps every example playable before camera permission.
export function sample(id, t) {
  const p = t * 0.001;
  const reach = id === "interactive-zones" ? 0.42 : 0.26;
  const x = 0.5 + reach * Math.sin(p * 1.25),
    y = 0.39 + 0.12 * Math.cos(p * 2.5);
  const pinch = clamp(0.5 + 1.8 * Math.sin(p * 2.5));
  const frame = {
    timestampMs: t,
    controls: { pointer: { x, y }, pinchStrength: pinch, primaryTapSeq: 0, dismissSeq: 0 },
    hands: [],
  };
  if (id === "head-controller") frame.face = { yawDeg: 36 * Math.sin(p * 1.6) };
  else if (id === "motion-mirror") {
    const joints = Array.from({ length: 29 }, () => ({ x: 0.5, y: 0.25 }));
    for (const side of [0, 1]) {
      const dir = side ? 1 : -1,
        wave = Math.sin(2 * p + side * 2);
      for (const [i, w, h] of [
        [11, 0.095, 0.37],
        [13, 0.18, 0.4 + wave * 0.1],
        [15, 0.26, 0.37 + wave * 0.29],
        [23, 0.07, 0.61],
        [25, 0.1, 0.78],
        [27, 0.13, 0.98],
      ]) {
        joints[i + side] = { x: 0.5 + w * dir, y: h };
      }
    }
    frame.pose = { landmarks: joints };
  } else {
    const openness = 0.5 + 0.49 * Math.cos(2 * p);
    const bend = id === "custom-gesture" ? 1 - openness : 0;
    const points = [
      [0, 230],
      [-57, 208],
      [-116, 160],
      [-149 + pinch * 59, 88],
      [-144 + pinch * 102, 28 - pinch * 26],
      [-42, 95],
      [-48, 48],
      [-47, 20],
      [-42, 0],
      [-1, 91],
      [3, 30],
      [7, -6],
      [11, -35],
      [38, 101],
      [49, 44],
      [57, 17],
      [63, -10],
      [72, 120],
      [91, 85],
      [102, 65],
      [112, 46],
    ];
    const hands =
      id === "infinite-canvas"
        ? [0.5 - (0.2 + 0.135 * Math.cos(2 * p)), 0.5 + (0.2 + 0.135 * Math.cos(2 * p))]
        : [x];
    for (const [i, cx] of hands.entries()) {
      const scale = hands.length === 1 ? 1 : 0.72;
      const cy = hands.length === 1 ? y + 0.02 : 0.32 + 0.045 * Math.sin(p + i);
      const landmarks = points.map(([u, v], j) => {
        const fold = j > 4 && (j - 1) % 4 ? bend : 0;
        return {
          x: cx + ((i ? -1 : 1) * (u + 42) * scale) / 760,
          y: cy + ((v + (140 - v) * fold) * scale) / 500,
        };
      });
      frame.hands.push({
        id: "h" + i,
        indexTip: landmarks[8],
        palmCenter: landmarks[9],
        landmarks,
        openness,
      });
    }
  }
  return frame;
}

export function draw(canvas, item, f, setting, state, thumbnail = false) {
  const ctx = canvas.getContext("2d");
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  if (!w || !h) return;
  const scale = Math.min(2, devicePixelRatio || 1);
  if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
  }
  const W = 760,
    H = (W * h) / w;
  ctx.setTransform((scale * w) / W, 0, 0, (scale * w) / W, 0, 0);
  const bg = ctx.createLinearGradient(0, 0, W, H);
  const colors =
    state.effect === "color"
      ? [
          ["#263cd9", "#455dfe"],
          ["#026251", "#08997a"],
          ["#8c225d", "#ca4686"],
        ][state.count % 3]
      : state.effect === "light" && state.count % 2 === 0
        ? ["#0a1027", "#182442"]
        : (palettes[item.id] ?? palettes["air-cursor"]);
  bg.addColorStop(0, colors[0]);
  bg.addColorStop(1, colors[1]);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  const dot = (x, y, r, color = ink) => {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, tau);
    ctx.fillStyle = color;
    ctx.fill();
  };
  const line = (points, color = ink, width = 2) => {
    ctx.beginPath();
    for (const [i, [x, y]] of points.entries()) i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  };
  const ring = (x, y, r, color = ink, width = 2) => {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, tau);
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke();
  };
  ctx.lineCap = ctx.lineJoin = "round";
  const focus = f.controls.pointer ?? f.hands?.[0]?.indexTip;
  const point = (pt) => [pt.x * W, pt.y * H];
  const skeletonDraw = (joints, chains, hand = false) => {
    if (!joints?.length) return;
    const positions = joints.map(point);
    for (const chain of chains) {
      const pts = chain.map((i) => positions[i]).filter(Boolean);
      line(pts, "#101d8035", hand ? 30 : 38);
      line(pts, "#a5c2ff55", hand ? 23 : 29);
      line(pts, "#f0fbff", thumbnail ? 5 : 2.3);
    }
    for (const i of new Set(chains.flat())) {
      if (!positions[i]) continue;
      const [x, y] = positions[i];
      dot(x, y, thumbnail ? 11 : 7, "#142a9c");
      dot(x, y, thumbnail ? 8 : 4.8, ink);
    }
  };
  const z = !state.effect && item.id === "infinite-canvas" ? 1 + span(f) * (setting / 35) : 1;
  const step = 32 * z;
  const pan = !state.effect && item.id === "infinite-canvas" && focus;
  const dx = pan ? focus.x * W : 0,
    dy = pan ? focus.y * H : 0;
  for (let x = dx % step; x < W; x += step)
    for (let y = dy % step; y < H; y += step) dot(x, y, 1.22, "#ffffff54");
  if (!state.effect && item.id === "infinite-canvas") {
    const px = focus ? focus.x * W : W / 2,
      py = focus ? focus.y * H : H / 2;
    ctx.save();
    ctx.translate(px, py);
    ctx.scale(z, z);
    for (let i = 0; i < 15; i++) {
      const path = [];
      for (let j = 0; j <= 100; j++) {
        const a = (j * tau) / 100,
          r = (i + 3) * 12 + 11 * Math.sin(a * 3 + i * 0.18) + 15 * Math.sin(5 * a);
        path.push([Math.cos(a) * r * 1.35, Math.sin(a) * r]);
      }
      line(path, i % 4 ? "#d0dcff82" : lime, 1.2);
    }
    ctx.restore();
  }
  if (item.id === "interactive-zones") {
    const side = 0.2 + (0.64 * setting) / 100;
    const active = f.zones?.pad?.inside;
    ctx.fillStyle = active ? "#e0ff7440" : "#14136645";
    ctx.strokeStyle = active ? lime : ink;
    ctx.lineWidth = 4;
    ctx.setLineDash([10, 10]);
    ctx.beginPath();
    ctx.roundRect((W * (1 - side)) / 2, (H * (1 - side)) / 2, W * side, H * side, 12);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (item.id === "head-controller") {
    const yaw = f.face?.yawDeg ?? 0;
    const x = W / 2 + Math.max(-260, Math.min(260, yaw * 7));
    const cy = H * 0.49;
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI;
      ctx.beginPath();
      ctx.ellipse(x, cy, Math.max(1, 100 * Math.abs(Math.cos(a))), 134, yaw * 0.008, 0, tau);
      ctx.strokeStyle = "#eef4ffba";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    line(
      [
        [90, H * 0.83],
        [670, H * 0.83],
      ],
      ink,
      2,
    );
    dot(x, H * 0.83, 12, lime);
    for (const side of [-1, 1]) dot(x + side * 39 + yaw, cy - 18, 12, lime);
    ring(x + yaw, cy + 36, 15, lime, 5);
  }
  if (item.id === "motion-mirror" && f.pose) {
    const nose = f.pose.landmarks[0];
    if (nose) {
      dot(...point(nose), 40, item.gesture(f, setting / 100) ? lime : ink);
      ring(...point(nose), 48, "#e3ff76aa");
    }
    skeletonDraw(f.pose.landmarks, skeleton);
  }
  if (state.effect === "slide" || (!state.effect && item.id === "custom-gesture")) {
    ctx.save();
    ctx.translate(W * 0.22, H * 0.5);
    for (let i = 0; i < 4; i++) {
      ctx.rotate(-0.12);
      ctx.fillStyle = i === 3 ? lime : "#c1d3ff";
      ctx.fillRect(-60, -80, 120, 160);
      ctx.strokeStyle = "#233cda";
      ctx.lineWidth = 3;
      ctx.strokeRect(-60, -80, 120, 160);
    }
    ctx.fillStyle = "#1a289c";
    ctx.textAlign = "center";
    ctx.font = "600 58px monospace";
    ctx.fillText(String(state.count % 100).padStart(2, "0"), 0, 19);
    ctx.restore();
  }
  if (!state.effect && item.id === "air-cursor") {
    const down = item.gesture(f, setting / 100);
    if (focus && down) state.target = focus;
    const [x, y] = point(state.target ?? { x: 0.69, y: 0.36 });
    ring(x, y, 74, "#dafe8c85", 1.4);
    ring(x, y, 62, "#dafe8cd0", 1.6);
    dot(x, y, 50, lime);
    line(
      [
        [x - 11, y],
        [x + 11, y],
      ],
      "#2032a0",
      3,
    );
    line(
      [
        [x, y - 11],
        [x, y + 11],
      ],
      "#2032a0",
      3,
    );
    if (focus) {
      const [a, b] = point(focus);
      if (!down) {
        ctx.setLineDash([4, 9]);
        line(
          [
            [a, b],
            [x, y],
          ],
          "#ffffffa8",
          1.6,
        );
        ctx.setLineDash([]);
      }
      ring(a, b, down ? 21 : 27, ink, 2);
    }
  }
  for (const hand of f.hands ?? []) {
    skeletonDraw(hand.landmarks, ribs, true);
    if (hand.indexTip) {
      const [x, y] = point(hand.indexTip);
      dot(x, y, 9, lime);
      ring(x, y, 15, ink, 1.5);
    }
  }
}
