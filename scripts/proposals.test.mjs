import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createUpstreamProposal } from "./propose-to-tracker.mjs";
import {
  adoptionChecklistFor,
  listProposalsLocal,
  updateProposalLocal,
} from "./triage-proposals.mjs";

test("downstream proposal round-trips from consumer repo into Tracker inbox and triage", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-proposals-"));
  const consumerDir = path.join(tmp, "consumer-app");
  const inboxDir = path.join(tmp, "inbox");
  fs.mkdirSync(path.join(consumerDir, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(consumerDir, "spatial-project.json"),
    JSON.stringify({ id: "consumer-app", defaultsPath: "src/tracker-project.defaults.json" }),
  );
  fs.writeFileSync(
    path.join(consumerDir, "src/tracker-project.defaults.json"),
    JSON.stringify({
      schemaVersion: "1.0",
      id: "consumer-app-defaults",
      projectId: "consumer-app",
      categories: ["hands", "pose"],
      modelOverrides: { pose: "backend:apple-vision-body3d" },
      calibrationOverrides: { minCutoffHz: 2.2, betaSpeed: 0.18 },
    }),
  );

  try {
    // 1. config-tuning auto-captures single-home defaults JSON
    const cfgRes = await createUpstreamProposal({
      cwd: consumerDir,
      kind: "config-tuning",
      title: "Faster beta for rapid arm swings",
      summary: "Cuts wrist tracking lag during high-velocity arm swings.",
      study: "hands-pose-baseline",
      grade: "A (94)",
      proposalsDir: inboxDir,
      offlineOnly: true,
    });
    assert.equal(cfgRes.ok, true);
    assert.equal(fs.existsSync(cfgRes.localPath), true);
    assert.equal(fs.existsSync(cfgRes.inboxPath), true);
    assert.equal(cfgRes.proposal.payload.calibrationOverrides.betaSpeed, 0.18);
    assert.equal(cfgRes.proposal.qaEvidence.grade, "A (94)");

    // 2. new-model validates required fields & produces Tracker adoption checklist
    const modelRes = await createUpstreamProposal({
      cwd: consumerDir,
      kind: "new-model",
      title: "Add 3D Ball & Wrist Tracker ONNX",
      modelId: "backend:fast-ball-3d",
      category: "objects",
      runtime: "onnx",
      pool: "worker-onnx",
      dims: "objects:detect,objects:6dof-wand",
      proposalsDir: inboxDir,
      offlineOnly: true,
    });
    assert.equal(modelRes.ok, true);
    assert.equal(modelRes.proposal.payload.proposedModelId, "backend:fast-ball-3d");

    const listed = listProposalsLocal(inboxDir, { project: "consumer-app" });
    assert.equal(listed.length, 2);

    const checklist = adoptionChecklistFor(modelRes.proposal);
    assert.ok(checklist.some((line) => line.includes("builtin_plugins.py")));
    assert.ok(checklist.some((line) => line.includes("make manifest-sync")));

    // 3. Triage updates status cleanly
    const shipped = updateProposalLocal(inboxDir, modelRes.proposal.id, {
      status: "shipped",
      pr: "https://github.com/wpulier/spatial-tracker/pull/42",
      note: "Merged and audited on macOS.",
    });
    assert.equal(shipped.status, "shipped");
    assert.equal(shipped.triage.trackerPr, "https://github.com/wpulier/spatial-tracker/pull/42");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
