import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface WildlifeDocsState {
  animalsDetected: number;
  docsDetected: number;
  lastParagraph: string;
}

export const soloWildlifeDocsScenario: GymScenarioPlugin<WildlifeDocsState> = {
  id: "solo-wildlifeDocs",
  kind: "solo",
  title: "Pet Skeleton & Document Table Scanner",
  shortTitle: "Pets & Docs",
  tagline: "Zero-download Apple Vision 25-joint cat/dog animal pose & perspective document scanner",
  coachingText: "Hold up a printed page/receipt (Document Scanner) or bring a cat/dog into view (Animal Pose ANE)",
  categories: ["wildlifeDocs"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "workspace-objects-tags",
  badge: "ANE",
  stageLayerOverrides: { wildlifeDocs: true },
  createState: () => ({
    animalsDetected: 0,
    docsDetected: 0,
    lastParagraph: "",
  }),
  step: (state, frame) => {
    const wd = frame.wildlifeDocs;
    if (wd) {
      state.animalsDetected = wd.animals.length;
      state.docsDetected = wd.documentQuad && wd.documentQuad.length >= 4 ? 1 : 0;
      if (wd.paragraphs && wd.paragraphs.length > 0) {
        state.lastParagraph = wd.paragraphs[0];
      }
    }
    return {
      statusLine: wd
        ? `Animals: ${wd.animals.length}${wd.animals[0] ? ` (${wd.animals[0].species})` : ""} · Page Quad: ${state.docsDetected ? "Locked" : "—"} · Lines: ${wd.paragraphs?.length ?? 0}`
        : "Hold up a document page or pet — Apple Vision ANE detects both with 0 downloads",
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { height: h } = viewport;
    const wd = frame.wildlifeDocs;
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = "rgba(45, 212, 191, 0.4)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 94, 344, 78, 12);
    strokeRoundRect(ctx, 16, h - 94, 344, 78, 12);
    ctx.fillStyle = "#5eead4";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(
      `PETS: ${state.animalsDetected} · DOC QUAD: ${state.docsDetected ? "LOCKED" : "SEARCHING"} · LINES: ${wd?.paragraphs?.length ?? 0}`,
      28,
      h - 72,
    );
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(
      (state.lastParagraph || "Hold up a receipt, book page, or pet in frame").slice(0, 48),
      28,
      h - 50,
    );
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(
      wd?.animals[0]
        ? `Species: ${wd.animals[0].species} (${wd.animals[0].joints.length} joints)`
        : "Switch between Document Scanner & Animal Pose pills above",
      28,
      h - 30,
    );
    ctx.restore();
  },
};
