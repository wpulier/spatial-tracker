# Spatial Tracker

**Add camera controls to an existing web app.** Use a pinch to select, turn your head to steer, or define your own gesture. Test what happens when someone holds a gesture, lets go, or leaves the frame.

[Try the gallery](https://wpulier.github.io/spatial-tracker/) · [Browser API](web/README.md) · [Example apps](examples/) · [Full SDK and Studio](docs/FULL_SDK.md) · [Contribute](CONTRIBUTING.md)

## Try it in your browser

[Open the gallery](https://wpulier.github.io/spatial-tracker/) or try [raising a hand to change slides](https://wpulier.github.io/spatial-tracker/?stack=motion-mirror&level=35&effect=slide). The demo starts with synthetic input. No install, API key or camera permission is needed to explore.

1. **Build a stack.** Choose a gesture and an action. Tune the slider, run the synthetic tests or try your camera.
2. **Share a working link.** Copy stack link restores the same controls and threshold. Use **Submit to community** to open a prefilled GitHub issue. Add your use case and click **Create** to post. Keep the stack link and the `[Stack]` title prefix.
3. **Remix and reuse.** Open [Community](https://wpulier.github.io/spatial-tracker/#community) to load public experiments. Choose **Use in my app** for JavaScript and a coding agent prompt. [Contribute a new model, gesture or evaluator](CONTRIBUTING.md) through a pull request.

## Run the gallery locally

The hosted gallery serves a preview archive. The npm and tagged GitHub releases are pending. To build from source, use Node 24 and run these commands from this repository.

```sh
npm ci
npm run web:pack
npm run gallery
```

Open the printed localhost URL. Pick a recipe, change its sensitivity and run its tests. The demo starts with synthetic input. Choose **Try my camera** to run the models. The local **Copy agent prompt** button includes a direct install URL for this build. Keep the server running while installing.

## Describe what you want

Use **Copy agent prompt** in the gallery for an instruction that includes the current package URL. Or paste a request like this into Codex or Claude Code.

> Use Spatial Tracker (install https://wpulier.github.io/spatial-tracker/spatial-tracker-1.0.0.tgz) to advance slides in this app when I open my palm. Trigger once until I close it. Keep arrow keys working, add Start and Stop camera controls, and run positive and idle tests with spatial-tracker eval. Follow the installed README and recipes.

The optional [agent skill](skills/spatial-tracker/SKILL.md) also handles custom models, debugging and evaluation.

```sh
npx skills add wpulier/spatial-tracker --skill spatial-tracker
```

Use `$spatial-tracker` in Codex or `/spatial-tracker` in Claude Code, followed by your request.

## Add it yourself

For the preview run `npm install https://wpulier.github.io/spatial-tracker/spatial-tracker-1.0.0.tgz`. After publication run `npm install spatial-tracker@1.0.0`. For a local build run `npm install /path/to/spatial-tracker-1.0.0.tgz`. The same package will be attached to the [GitHub release](https://github.com/wpulier/spatial-tracker/releases/tag/v1.0.0).

```js
import { createTracker } from "spatial-tracker";

const tracker = createTracker({
  capabilities: ["hands"],
  actions: { select: () => nextSlide() },
});
startButton.onclick = () => tracker.start().catch(showError);
stopButton.onclick = tracker.stop;
// When removing this UI, call tracker.dispose().
```

Your app owns the UI and its actions. Use the [vanilla JS](examples/vanilla), [React + Vite](examples/react) or [Next.js](examples/next) example for a complete setup. The browser package uses JavaScript modules with TypeScript declarations. It needs no API key, account, paid inference or local Python service. Start on desktop Chrome with WebGL and a webcam, on HTTPS or localhost. Default model and WASM files download on demand. Camera frames stay in the browser by default.

## Start with a recipe

| Recipe | What to change in your app |
| --- | --- |
| [Air Cursor](https://wpulier.github.io/spatial-tracker/#air-cursor) | Point at a target, pinch and drag it |
| [Infinite Canvas](https://wpulier.github.io/spatial-tracker/#infinite-canvas) | Pan with one hand and zoom with two |
| [Motion Mirror](https://wpulier.github.io/spatial-tracker/#motion-mirror) | Map shoulder and wrist positions to a drawing |
| [Head Controller](https://wpulier.github.io/spatial-tracker/#head-controller) | Steer with head rotation |
| [Interactive Zones](https://wpulier.github.io/spatial-tracker/#interactive-zones) | Trigger an action as a fingertip enters a region |
| [Custom Gesture](https://wpulier.github.io/spatial-tracker/#custom-gesture) | Advance once for each open palm |

[Read the six recipes](web/recipes/library.mjs) or [implement a new browser model](web/recipes/light.mjs). To replay the bundled interaction checks from an app with the package installed, run

```sh
npx spatial-tracker eval node_modules/spatial-tracker/recipes/check.mjs --json
```

A failed expectation exits with code 1. Add a test that reproduces a real problem using synthetic signals. Measuring tracking accuracy needs a separate [footage study](docs/QA_STUDIES.md).

## Deeper tracking and evaluation

The original `@spatial-tracker/sdk` remains available to existing integrations. Use the [full SDK](docs/FULL_SDK.md) for capture, overlays and the local Hub. See [architecture](ARCHITECTURE.md), [new project setup](docs/CREATING_A_PROJECT.md), [replay fidelity](docs/REPLAY_FIDELITY.md) and [evaluation](docs/FOOTAGE_EVAL_AND_INSIGHTS.md).

[Apache-2.0](LICENSE) covers the project's original code. [Third-party terms](THIRD_PARTY.md) apply to dependencies and model assets. Read the [security policy](SECURITY.md) before reporting sensitive issues and the [release checklist](docs/LAUNCH.md) before publishing.
