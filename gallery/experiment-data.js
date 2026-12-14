import { parseExperiment, testExperiment } from "../web/dist/experiments.js";
import { github, publicSite } from "./stack.js";

function test(name, expected, values, ms = 650) {
  return { name, expected, steps: [{ ms, values }] };
}
const base = { type: "spatial-experiment", version: 1, holdMs: 200, cooldownMs: 350 };
export const starters = [
  {
    ...base,
    name: "Focus pinch",
    models: ["hands", "face"],
    rule: "hands.pinch > 0.7 && abs(face.yaw) < 18",
    event: "next-slide",
    effect: "slide",
    tests: [
      test("Facing forward", 1, { "hands.pinch": 0.9, "face.yaw": 5 }),
      test("Looking away", 0, { "hands.pinch": 0.9, "face.yaw": 40 }),
      test("Brief pinch", 0, { "hands.pinch": 0.9, "face.yaw": 5 }, 100),
    ],
  },
  {
    ...base,
    name: "Two-arm light switch",
    models: ["pose", "optics"],
    rule: "pose.left > 0.12 && pose.right > 0.12 && optics.sharpness > 0.25",
    event: "lights",
    effect: "light",
    tests: [
      test("Both arms", 1, { "pose.left": 0.2, "pose.right": 0.3, "optics.sharpness": 0.6 }),
      test("Blurry frame", 0, { "pose.left": 0.2, "pose.right": 0.3, "optics.sharpness": 0.1 }),
    ],
  },
  {
    ...base,
    name: "Frame finder",
    models: ["geometry", "hands"],
    rule: "geometry.lines >= 5 && hands.open > 0.6",
    event: "frame-found",
    effect: "color",
    tests: [
      test("Scene with edges", 1, { "geometry.lines": 10, "hands.open": 0.8 }),
      test("No edges", 0, { "geometry.lines": 0, "hands.open": 0.8 }),
    ],
  },
];

export function experimentURL(input, origin = publicSite) {
  const data = parseExperiment(input);
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  if (bytes.length > 4400)
    throw new Error("This link is too long. Export JSON or shorten the test sequences.");
  const encoded = btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  const url = new URL("./", origin);
  url.searchParams.set("experiment", encoded);
  return url.href;
}

export function decodeExperiment(href) {
  const token = new URL(href).searchParams.get("experiment");
  if (!token || token.length > 5900 || !/^[\w-]+$/.test(token)) throw new Error("Invalid experiment link.");
  const text = atob(token.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = Uint8Array.from(text, (c) => c.charCodeAt(0));
  return parseExperiment(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
}

export function experimentSubmission(input) {
  const data = parseExperiment(input);
  if (!data.tests.some((t) => t.expected > 0) || !data.tests.some((t) => !t.expected))
    throw new Error("Include a test that fires and one that stays idle.");
  if (!testExperiment(data).every((test) => test.pass))
    throw new Error("Resolve the failing tests before submitting.");
  const url = new URL(github + "/issues/new");
  url.searchParams.set("title", "[Stack] " + data.name.replace(/[@#]/g, ""));
  url.searchParams.set(
    "body",
    [
      "[Run this experiment](" + experimentURL(data) + ")",
      "",
      "Models: " + data.models.join(", "),
      "Rule: `" + data.rule.replace(/\s+/g, " ") + "`",
      "Event: `" + data.event + "` · Hold " + data.holdMs + " ms · Cooldown " + data.cooldownMs + " ms",
      "Synthetic tests passed: " + data.tests.length,
      "",
      "### What I built",
      "<!-- Describe your use case and limitations. Keep the experiment link for remixes. -->",
    ].join("\n"),
  );
  if (url.href.length > 7800) throw new Error("Shorten the experiment to fit in a GitHub draft.");
  return url.href;
}

export function communityExperiment(issue) {
  if (!Number.isSafeInteger(issue.number) || !issue.title?.startsWith("[Stack]")) return null;
  const match = issue.body?.match(/\[Run this experiment\]\((https:[^\s)]+)\)/);
  if (!match?.[1].startsWith(publicSite + "?experiment=")) return null;
  try {
    return { number: issue.number, experiment: decodeExperiment(match[1]) };
  } catch {
    return null;
  }
}

export function demoSignals(t) {
  const u = t / 1000;
  return {
    "hands.pinch": 0.5 + 0.48 * Math.sin(u * 2.9),
    "hands.open": 0.5 + 0.48 * Math.cos(u * 2.9),
    "hands.x": 0.5 + 0.35 * Math.sin(u * 1.5),
    "hands.y": 0.5 + 0.36 * Math.cos(u * 1.2),
    "hands.count": 1 + Number(Math.sin(u * 1.8) > 0.3),
    "face.yaw": 34 * Math.sin(u * 1.1),
    "face.pitch": 18 * Math.cos(u * 0.9),
    "face.roll": 20 * Math.cos(u * 1.6),
    "pose.left": 0.28 * Math.sin(u * 1.8),
    "pose.right": 0.28 * Math.sin(u * 1.8 + 0.32),
    "optics.sharpness": 0.55 + 0.35 * Math.sin(u * 1.2),
    "optics.kelvin": 5000 + 1200 * Math.cos(u * 0.7),
    "geometry.lines": Math.round(9 + 7 * Math.sin(u * 2.2)),
  };
}
