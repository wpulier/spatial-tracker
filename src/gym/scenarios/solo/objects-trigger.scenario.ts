import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { drawObjectBoxes, fillRoundRect, strokeRoundRect } from "../../helpers";

interface ObjectSwitchSlot {
  prompt: string;
  label: string;
  latched: boolean;
  present: boolean;
  holdSec: number;
  cooldownSec: number;
  toggles: number;
  lastConfidence: number;
}

interface ObjectsTriggerState {
  slots: ObjectSwitchSlot[];
  appliedPromptKey: string;
  totalToggles: number;
  lastTriggeredLabel: string | null;
  lastFlashUntilMs: number;
  detectedCount: number;
}

const DEFAULT_PROMPTS = ["phone", "cup", "book", "bottle"] as const;
const HOLD_THRESHOLD_SEC = 0.5;
const REARM_COOLDOWN_SEC = 1.25;

const SYNONYM_MAP: Readonly<Record<string, readonly string[]>> = {
  phone: ["phone", "cell phone", "smartphone", "mobile", "iphone"],
  cup: ["cup", "mug", "coffee", "glass", "tumbler"],
  book: ["book", "notebook", "journal", "magazine"],
  bottle: ["bottle", "water bottle", "flask", "thermos"],
};

function normalizePrompt(raw: string): string {
  return raw.trim().toLowerCase();
}

function titleCase(raw: string): string {
  const clean = raw.trim();
  if (!clean) return "Object";
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function buildSlots(prompts: readonly string[]): ObjectSwitchSlot[] {
  const unique: string[] = [];
  for (const p of prompts) {
    const clean = normalizePrompt(p);
    if (clean && !unique.includes(clean)) unique.push(clean);
    if (unique.length >= 4) break;
  }
  for (const fallback of DEFAULT_PROMPTS) {
    if (unique.length >= 4) break;
    if (!unique.includes(fallback)) unique.push(fallback);
  }
  return unique.slice(0, 4).map((prompt) => ({
    prompt,
    label: titleCase(prompt),
    latched: false,
    present: false,
    holdSec: 0,
    cooldownSec: 0,
    toggles: 0,
    lastConfidence: 0,
  }));
}

function matchesSlot(detectedLabel: string, slotPrompt: string): boolean {
  const det = normalizePrompt(detectedLabel);
  if (!det || !slotPrompt) return false;
  if (det === slotPrompt || det.includes(slotPrompt) || slotPrompt.includes(det)) {
    return true;
  }
  const syns = SYNONYM_MAP[slotPrompt];
  if (syns) {
    return syns.some((s) => det === s || det.includes(s));
  }
  return false;
}

export const soloObjectsTriggerScenario: GymScenarioPlugin<ObjectsTriggerState> = {
  id: "solo-objects-trigger",
  kind: "solo",
  dimensionId: "objects:show-trigger",
  title: "Show & Trigger — Physical Object Switches",
  shortTitle: "Show & Trigger",
  tagline:
    "Hold up real desk objects (phone, cup, book, bottle, or custom YOLOE-26 prompts) to latch virtual switches",
  coachingText:
    "Hold a phone, cup, book, or bottle steady in frame for 0.5s to flip its switch — or enter custom labels above",
  categories: ["objects"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "workspace-objects-tags",
  stageTools: ["objects-prompt"],
  badge: "AR",
  stageLayerOverrides: { objects: true, fiducials: true },
  createState: () => ({
    slots: buildSlots(DEFAULT_PROMPTS),
    appliedPromptKey: DEFAULT_PROMPTS.join("|"),
    totalToggles: 0,
    lastTriggeredLabel: null,
    lastFlashUntilMs: 0,
    detectedCount: 0,
  }),
  step: (state, frame, { dtSec, nowMs }) => {
    const safeDt = Math.max(0.008, Math.min(0.1, dtSec));
    const applied = frame.routingStatus?.objects?.appliedParams;
    const rawExemplars = applied?.exemplarBound ? applied?.activeExemplarLabels : null;
    const rawCustomClasses = applied?.classes;
    const rawPrompts = applied?.openVocabPrompts;
    const cleanList = (src: unknown): string[] =>
      Array.isArray(src) ? src.map((p) => String(p).trim()).filter(Boolean) : [];
    const exemplarLabels = cleanList(rawExemplars);
    const customClasses = cleanList(rawCustomClasses);
    const appliedPrompts = cleanList(rawPrompts);
    const targetPrompts =
      exemplarLabels.length > 0
        ? exemplarLabels
        : customClasses.length > 0
          ? customClasses
          : appliedPrompts.length > 0
            ? appliedPrompts
            : [...DEFAULT_PROMPTS];
    const promptKey = targetPrompts.slice(0, 4).map(normalizePrompt).join("|");
    if (promptKey && promptKey !== state.appliedPromptKey) {
      state.appliedPromptKey = promptKey;
      state.slots = buildSlots(targetPrompts);
    }

    const objects = frame.objects ?? [];
    state.detectedCount = objects.length;

    for (const slot of state.slots) {
      if (slot.cooldownSec > 0) {
        slot.cooldownSec = Math.max(0, slot.cooldownSec - safeDt);
      }
      let bestScore = 0;
      for (const obj of objects) {
        if (obj.score >= 0.32 && matchesSlot(obj.label, slot.prompt)) {
          bestScore = Math.max(bestScore, obj.score);
        }
      }
      slot.present = bestScore > 0;
      slot.lastConfidence = bestScore;

      if (slot.present) {
        if (slot.cooldownSec <= 0) {
          slot.holdSec = Math.min(HOLD_THRESHOLD_SEC, slot.holdSec + safeDt);
          if (slot.holdSec >= HOLD_THRESHOLD_SEC) {
            slot.latched = !slot.latched;
            slot.toggles += 1;
            slot.holdSec = 0;
            slot.cooldownSec = REARM_COOLDOWN_SEC;
            state.totalToggles += 1;
            state.lastTriggeredLabel = `${slot.label} ${slot.latched ? "ON" : "OFF"}`;
            state.lastFlashUntilMs = nowMs + 1200;
          }
        }
      } else {
        slot.holdSec = Math.max(0, slot.holdSec - safeDt * 2.2);
      }
    }

    const activeSwitches = state.slots.filter((s) => s.latched).length;
    return {
      statusLine: `${activeSwitches}/${state.slots.length} Switches ON · ${state.totalToggles} Triggers · ${state.detectedCount} Objects live`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;
    drawObjectBoxes(ctx, frame, viewport);

    const now = performance.now();
    const count = state.slots.length;
    const gap = 12;
    const padX = 24;
    const cardW = Math.min(182, Math.max(118, (w - padX * 2 - gap * (count - 1)) / count));
    const totalW = cardW * count + gap * (count - 1);
    const startX = (w - totalW) * 0.5;
    const cardH = 82;
    const cardY = h - cardH - 22;

    ctx.save();
    // Flash toast when a physical object flips a switch
    if (state.lastTriggeredLabel && state.lastFlashUntilMs > now) {
      const toastW = 246;
      const toastX = (w - toastW) * 0.5;
      ctx.fillStyle = "rgba(6, 20, 16, 0.9)";
      ctx.strokeStyle = "rgba(52, 211, 153, 0.7)";
      ctx.lineWidth = 1.4;
      fillRoundRect(ctx, toastX, 20, toastW, 38, 12);
      strokeRoundRect(ctx, toastX, 20, toastW, 38, 12);
      ctx.fillStyle = "#6ee7b7";
      ctx.font = "700 11px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText(`TRIGGERED · ${state.lastTriggeredLabel.toUpperCase()}`, w * 0.5, 43);
    }

    // 4 physical-object switch tiles
    for (let i = 0; i < state.slots.length; i++) {
      const slot = state.slots[i];
      const x = startX + i * (cardW + gap);
      const holdPct = Math.max(0, Math.min(1, slot.holdSec / HOLD_THRESHOLD_SEC));

      ctx.fillStyle = slot.latched
        ? "rgba(6, 40, 30, 0.9)"
        : slot.present
          ? "rgba(18, 28, 44, 0.9)"
          : "rgba(8, 12, 20, 0.84)";
      ctx.strokeStyle = slot.latched
        ? "#34d399"
        : slot.present
          ? "#fbbf24"
          : "rgba(255, 255, 255, 0.14)";
      ctx.lineWidth = slot.latched || slot.present ? 1.8 : 1;
      fillRoundRect(ctx, x, cardY, cardW, cardH, 14);
      strokeRoundRect(ctx, x, cardY, cardW, cardH, 14);

      // Status dot + label
      ctx.beginPath();
      ctx.arc(x + 16, cardY + 22, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = slot.latched ? "#34d399" : slot.present ? "#fbbf24" : "rgba(148,163,184,0.45)";
      ctx.fill();

      ctx.textAlign = "left";
      ctx.fillStyle = "#f8fafc";
      ctx.font = "600 12px ui-sans-serif, system-ui, sans-serif";
      ctx.fillText(slot.label.slice(0, 14), x + 28, cardY + 26);

      ctx.textAlign = "right";
      ctx.fillStyle = slot.latched ? "#6ee7b7" : "#94a3b8";
      ctx.font = "700 10px ui-monospace, monospace";
      ctx.fillText(slot.latched ? "ON" : "OFF", x + cardW - 14, cardY + 25);

      ctx.textAlign = "left";
      ctx.fillStyle = slot.present ? "#fde68a" : "#94a3b8";
      ctx.font = "10px ui-monospace, monospace";
      const subText =
        slot.cooldownSec > 0
          ? "LATCHED · REMOVE"
          : slot.present
            ? `HOLDING ${Math.round(holdPct * 100)}% (${Math.round(slot.lastConfidence * 100)}%)`
            : `SHOW ${slot.prompt.toUpperCase()}`;
      ctx.fillText(subText.slice(0, 20), x + 14, cardY + 48);

      // Stability progress track
      const trackX = x + 14;
      const trackW = cardW - 28;
      const trackY = cardY + cardH - 18;
      ctx.fillStyle = "rgba(255, 255, 255, 0.09)";
      fillRoundRect(ctx, trackX, trackY, trackW, 6, 3);
      if (holdPct > 0.01) {
        ctx.fillStyle = slot.latched ? "#34d399" : "#fbbf24";
        fillRoundRect(ctx, trackX, trackY, Math.max(6, trackW * holdPct), 6, 3);
      } else if (slot.latched) {
        ctx.fillStyle = "rgba(52, 211, 153, 0.65)";
        fillRoundRect(ctx, trackX, trackY, trackW, 6, 3);
      }
    }
    ctx.textAlign = "left";
    ctx.restore();
  },
};
