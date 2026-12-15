# Contributing to Spatial Tracker

Please read our [code of conduct](CODE_OF_CONDUCT.md). Start with a small reproducible behavior. A failing test for a false click is useful on its own. Open a pull request from a branch, describe the use case, and include a sample that works without access to your hardware.

## Share a stack without a checkout

Pick a [recipe](https://wpulier.github.io/spatial-tracker/), choose an action and adjust the slider. **Copy recipe link** includes the gesture, action and threshold.

For a custom experiment, open the [advanced builder](https://wpulier.github.io/spatial-tracker/?mode=build), choose models, combine signals in a rule, and name an event. Give it a useful name and include a test that should fire and another that should stay idle. Add steps to reproduce timing problems. A copied experiment link includes every configured test input. Use only synthetic data. Recipients start in synthetic mode and can run, edit and re-share the experiment.

**Submit to community** runs your synthetic checks and prepares a public GitHub issue. Review the draft, describe what worked, and click **Create** on GitHub. Leave the `[Stack]` title prefix and the generated gallery link intact. Keep the issue open to make it discoverable. The [community page](https://wpulier.github.io/spatial-tracker/?mode=community) reads recent open submissions on demand. Search indexing can take time. The gallery accepts only built-in settings and never runs code from an issue. Do not post footage or private application data.

To add a new underlying gesture, model or evaluator, use a code PR. Maintainers review code and tests before including new recipes.

## Run locally

Fork the repository and clone your fork. With Node.js 24 installed, run these commands at the repository root.

```sh
git switch -c my-recipe
npm ci
npm run dev
```

Open the printed Local URL. Changes to the gallery reload in the browser. Restart after changing the SDK to rebuild the package. `npm run gallery` and `npm start` are aliases. See [troubleshooting](SUPPORT.md) if setup fails. Changes to the full SDK follow [AGENTS.md](AGENTS.md) and [the architecture guide](ARCHITECTURE.md).

## Share an interaction

1. Add a unique lowercase id to [the library](web/recipes/library.mjs). Include the user task, capability, category, action, tuning control, instructions, a signal example and a known failure. Keep reusable recipe data JSON-compatible. Put executable behavior in a separate trusted plugin.
2. Add a representative synthetic input and rendering to [the gallery](gallery/draw.js). Show the intended effect, tracking loss and reset. Keep the camera opt-in. Describe any additional device, asset, latency, networking or cost requirements in the UI and PR.
3. Include a positive example, a held gesture that fires only once and a negative control. Cover an edge case of your own. Test the smallest and largest slider settings too. Use explicit expected actions from the user story.
4. Link the example and explain which native input it complements. Include a short preview with synthetic inputs. A maintainer reviews the code, tests, compatibility and redistribution rights before adding it to a release.

A standalone model, gesture, action or evaluator can also ship without a gallery entry. Start with [light.mjs](web/recipes/light.mjs) and the [plugin guide](skills/spatial-tracker/references/plugins.md). A model must actually run, release its resources and identify the engine that produced each output. Include a deterministic test. Keep app-specific code in the consuming app or examples.

## Check your change

```sh
npx playwright install chromium
npm run dev:smoke
npm run web:verify
make check
```

The development check starts the documented command and opens a recipe in Chromium. The web checks cover the packed SDK, declarations, CLI failure codes, recipe metadata, gallery, simulated camera and three clean app builds. For a connected browser check run `SPATIAL_MODEL_SMOKE=1 npm run web:smoke`. Follow [AGENTS.md](AGENTS.md) for the macOS model audit and live Hub stress test. State which checks you ran and which require a maintainer's hardware.

Use generated inputs for public tests. Keep recordings, private app traces, weights, secrets and identifying data out of issues and commits. Read [QA studies](docs/QA_STUDIES.md) before any real-footage work. Report rights and third-party terms for contributions. By submitting original code you agree to license it under [Apache-2.0](LICENSE).
