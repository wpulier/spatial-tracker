# Contributing to Spatial Tracker

Start with a small reproducible behavior. A failing test for a false click is useful on its own. Open a pull request from a branch, describe the use case, and include a sample that works without access to your hardware.

## Run locally

Use Node 24. Run `npm ci`, `npm run web:pack`, then `npm run gallery`. Repack after changing the SDK. The package comes from web/dist. Changes to the legacy SDK follow [AGENTS.md](AGENTS.md) and [the architecture guide](ARCHITECTURE.md).

## Share an interaction

1. Add a unique lowercase id to [the library](web/recipes/library.mjs). Include the user task, capability, category, action, tuning control, instructions, a signal example and a known failure. Keep reusable recipe data JSON-compatible. Put executable behavior in a separate trusted plugin.
2. Add a representative synthetic input and rendering to [the gallery](gallery/draw.js). Show the intended effect, tracking loss and reset. Keep the camera opt-in. Describe any additional device, asset, latency, networking or cost requirements in the UI and PR.
3. Include a positive example, a held gesture that fires only once and a negative control. Cover an edge case of your own. Test the smallest and largest slider settings too. Use explicit expected actions from the user story.
4. Link the example and explain which native input it complements. Include a short preview with synthetic inputs. A maintainer reviews the code, tests, compatibility and redistribution rights before adding it to a release.

A standalone model, gesture, action or evaluator can also ship without a gallery entry. Start with [light.mjs](web/recipes/light.mjs) and the [plugin guide](skills/spatial-tracker/references/plugins.md). A model must actually run, release its resources and identify the engine that produced each output. Include a deterministic test. Keep app-specific code in the consuming app or examples.

## Check your change

```sh
npm run web:pack
npx playwright install chromium
npm run web:verify
make check
```

The web checks cover the packed SDK, declarations, CLI failure codes, recipe metadata, gallery, simulated camera and three clean app builds. For a connected browser check run `SPATIAL_MODEL_SMOKE=1 npm run web:smoke`. Follow [AGENTS.md](AGENTS.md) for the macOS model audit and live Hub stress test. State which checks you ran and which require a maintainer's hardware.

Use generated inputs for public tests. Keep recordings, private app traces, weights, secrets and identifying data out of issues and commits. Read [QA studies](docs/QA_STUDIES.md) before any real-footage work. Report rights and third-party terms for contributions. By submitting original code you agree to license it under [Apache-2.0](LICENSE).
