---
name: spatial-tracker
description: Add, extend, test or debug camera-based interactions in a web app with Spatial Tracker. Use for webcam hand, face or body controls, custom browser inference plugins, and replayable interaction checks.
---

Identify the feature the person wants to control and its current input handlers. Keep their app structure, styling and conventional controls. If intent is ambiguous, clarify the one behavior that determines success. Use the host project's package manager and test scripts.

- **Build** — Follow [the integration guide](references/integration.md). Start from the smallest relevant example in the package. One tracker per active surface, created on the client. Avoid a separate camera stream.
- **Extend** — Read [the plugin guide](references/plugins.md) for adding a gesture, model, binding or app action. Prefer existing signals. If an input requires a new model, disclose its hardware, download and licensing requirements.
- **Evaluate** — Follow [the evaluation guide](references/eval.md). Use synthetic fixtures for regression tests. Real behavior needs independent observations.
- **Debug** — Check permission, asset loading, requested vs actual model, missing frames and normalized coordinates first. Trace a failing frame through gesture, action and application state before changing thresholds. Check that a fix doesn't introduce false activations.

For a new idea, name the physical signal, when to trigger, what should happen and what resets it. Make failures visible. Do not send frames to external services, record users, or start a paid API without an explicit request. Report the integration point, invocation, checks, limits and stop control.
