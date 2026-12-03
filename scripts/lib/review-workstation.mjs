/**
 * The review workstation (synced original + run videos, gold vs. run lanes, IN/OUT Gantt and table,
 * leaderboard): one template, `review-workstation.html`, filled with a JSON payload.
 *
 * Producers: the hub's QA study and clip pages (service/datasets/study_pages.py) and consumer QA
 * runners such as telescope's sim-suite. The payload shape is the one telescope's review.html has
 * always used (name, leaderboard[], scenarios[{id, label, durationSec, originalVideoRel,
 * idealSegments[], runs[{rank, modelId, compositeScore, videoRel, actualSegments[], inOutRows[],
 * selectEvents[], skyCurve?}]}]) plus optional study fields: subtitle, gold {locked, noteHtml},
 * run grade / ticks[] / curves[], goldLabel, overlayLabel, leaderboardNote, emptyLeaderboardNote.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TEMPLATE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "review-workstation.html");
// The design shared with the hub's study, recording and labelling pages.
export const STYLE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "qa-pages.css");

export function renderReviewWorkstation(data, { headerHtml = "", footerHtml = "" } = {}) {
  const template = fs.readFileSync(TEMPLATE_PATH, "utf8");
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  return template
    .replace("/*__QA_PAGES_CSS__*/", () => fs.readFileSync(STYLE_PATH, "utf8"))
    .replace("/*__WORKSTATION_DATA__*/null", () => json)
    .replace("<!--__WORKSTATION_HEADER__-->", () => headerHtml)
    .replace("<!--__WORKSTATION_FOOTER__-->", () => footerHtml);
}
