import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface WildlifeDocsStudioState {
  hasDocQuad: boolean;
  paragraphCount: number;
  tableCount: number;
  tableRowsPreview: string[][];
  animalCount: number;
  petPosture: string | null;
  lastExportSeq: number;
  exportToast: string | null;
}

function tablesToMarkdown(tables: string[][][], paragraphs: string[]): string {
  if (tables.length > 0) {
    return tables
      .map((tbl) => {
        if (tbl.length === 0) return "";
        const head = `| ${tbl[0].join(" | ")} |`;
        const sep = `| ${tbl[0].map(() => "---").join(" | ")} |`;
        const body = tbl.slice(1).map((r) => `| ${r.join(" | ")} |`).join("\n");
        return [head, sep, body].filter(Boolean).join("\n");
      })
      .join("\n\n");
  }
  return paragraphs.join("\n");
}

export const soloWildlifeDocsStudioScenario: GymScenarioPlugin<WildlifeDocsStudioState> = {
  id: "solo-wildlifeDocs-studio",
  kind: "solo",
  dimensionId: "wildlifeDocs:table-pet-lab",
  title: "Structured Table-to-Markdown/CSV Scanner & 25-Joint Pet Mood Lab",
  shortTitle: "Tables & Pet Mood",
  tagline: "Lock perspective document quads, extract macOS 26 structured tables into 1-click Markdown/CSV, and classify cat/dog posture from 25 ANE joints",
  coachingText: "Hold a printed table, receipt, or page in view for structured Markdown copy, OR point at a cat/dog to inspect 25-joint pet posture",
  categories: ["wildlifeDocs"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "workspace-objects-tags",
  badge: "MD/CSV",
  hideGlobalReticle: true,
  stageTools: ["copy-export"],
  stageLayerOverrides: { wildlifeDocs: true },
  createState: () => ({
    hasDocQuad: false,
    paragraphCount: 0,
    tableCount: 0,
    tableRowsPreview: [],
    animalCount: 0,
    petPosture: null,
    lastExportSeq: 0,
    exportToast: null,
  }),
  step: (state, frame, { exportTriggerSeq }) => {
    const wd = frame.wildlifeDocs;
    state.hasDocQuad = Boolean(wd?.documentQuad && wd.documentQuad.length >= 4);
    state.paragraphCount = wd?.paragraphs?.length ?? 0;
    const tables = wd?.tables ?? [];
    state.tableCount = tables.length;
    state.tableRowsPreview = tables[0]?.slice(0, 5) ?? [];

    const animals = wd?.animals ?? [];
    state.animalCount = animals.length;
    state.petPosture = null;
    if (animals[0]) {
      const a = animals[0];
      const joints = a.joints ?? [];
      const nose = joints.find((j) => j.name.toLowerCase().includes("nose"));
      const tail = joints.find((j) => j.name.toLowerCase().includes("tail"));
      const paw = joints.find((j) => j.name.toLowerCase().includes("paw"));
      if (nose && paw) {
        const span = Math.abs(paw.y - nose.y);
        const tailHigh = tail && nose ? tail.y < nose.y + 0.08 : false;
        state.petPosture = `${a.species} · ${span > 0.22 ? "Standing" : "Resting"}${tailHigh ? " · Tail Alert" : ""}`;
      } else {
        state.petPosture = `${a.species} (${joints.length} joints)`;
      }
    }

    if (exportTriggerSeq && exportTriggerSeq !== state.lastExportSeq) {
      state.lastExportSeq = exportTriggerSeq;
      const md = tablesToMarkdown(tables, wd?.paragraphs ?? []);
      if (md && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(md).catch(() => {});
      }
      state.exportToast = tables.length
        ? `Copied ${tables.length} Markdown table(s)!`
        : state.paragraphCount
          ? `Copied ${state.paragraphCount} scanned lines`
          : "No document text captured yet";
    }

    return {
      statusLine: `${state.hasDocQuad ? "Page Quad Locked ✓" : "Searching doc/pet"} · ${state.tableCount} tables · ${state.paragraphCount} lines${state.petPosture ? ` · ${state.petPosture}` : ""}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;
    const wd = frame.wildlifeDocs;

    ctx.save();
    // 1. Perspective document quad overlay
    if (wd?.documentQuad && wd.documentQuad.length >= 4) {
      ctx.strokeStyle = "#34d399";
      ctx.fillStyle = "rgba(52, 211, 153, 0.14)";
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      wd.documentQuad.forEach((pt, idx) => {
        const s = viewport.toPt(pt.x, pt.y);
        if (idx === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // 2. 25-Joint Cat/Dog Skeleton points
    for (const animal of wd?.animals ?? []) {
      if (animal.bbox) {
        const tl = viewport.toPt(animal.bbox.x, animal.bbox.y);
        const br = viewport.toPt(animal.bbox.x + animal.bbox.w, animal.bbox.y + animal.bbox.h);
        ctx.strokeStyle = "#fbbf24";
        ctx.lineWidth = 2;
        strokeRoundRect(ctx, tl.x, tl.y, Math.max(20, br.x - tl.x), Math.max(20, br.y - tl.y), 10);
      }
      for (const j of animal.joints) {
        const p = viewport.toPt(j.x, j.y);
        ctx.fillStyle = "#fde047";
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 3. Top-Right Structured Table / Paragraph Preview Card
    const boxW = 248;
    const boxH = 148;
    const ox = w - boxW - 16;
    const oy = 48;
    ctx.fillStyle = "rgba(8, 12, 20, 0.92)";
    ctx.strokeStyle = "rgba(52, 211, 153, 0.42)";
    fillRoundRect(ctx, ox, oy, boxW, boxH, 12);
    strokeRoundRect(ctx, ox, oy, boxW, boxH, 12);
    ctx.fillStyle = "#6ee7b7";
    ctx.font = "700 9.5px ui-monospace, monospace";
    ctx.fillText(
      state.tableCount > 0 ? `STRUCTURED TABLE (${state.tableCount})` : `SCANNED PAGE (${state.paragraphCount} LINES)`,
      ox + 10,
      oy + 18,
    );
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "500 8.5px ui-monospace, monospace";
    if (state.tableRowsPreview.length > 0) {
      state.tableRowsPreview.forEach((row, rIdx) => {
        ctx.fillText(row.join(" | ").slice(0, 34), ox + 10, oy + 38 + rIdx * 18);
      });
    } else if (wd?.paragraphs?.length) {
      wd.paragraphs.slice(0, 5).forEach((line, lIdx) => {
        ctx.fillText(line.slice(0, 34), ox + 10, oy + 38 + lIdx * 18);
      });
    } else {
      ctx.fillStyle = "#94a3b8";
      ctx.fillText("Hold a document/receipt in view...", ox + 10, oy + 46);
    }

    // 4. Bottom-Left Pet Activity & Copy Status Card
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = "rgba(251, 191, 36, 0.4)";
    fillRoundRect(ctx, 16, h - 84, 304, 68, 12);
    strokeRoundRect(ctx, 16, h - 84, 304, 68, 12);
    ctx.fillStyle = "#fde047";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(
      state.petPosture ? `PET LAB: ${state.petPosture}` : `PET & DOC STUDIO · ${state.animalCount} PETS · ${state.tableCount} TABLES`,
      26,
      h - 62,
    );
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "600 9px ui-monospace, monospace";
    ctx.fillText(state.exportToast ?? "Click 'Copy / Export' above to copy Markdown table/text", 26, h - 38);
    ctx.restore();
  },
};
