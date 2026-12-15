# Spatial Tracker

**Try computer vision recipes in your browser.** Turn hand gestures, head movements and body poses into app controls. Every recipe includes a playable demo, adjustable settings, tests and JavaScript you can use in your own app.

[Recipes](https://wpulier.github.io/spatial-tracker/) · [Community](https://wpulier.github.io/spatial-tracker/?mode=community) · [Docs](https://wpulier.github.io/spatial-tracker/?mode=docs) · [Browser API](web/README.md) · [Full SDK and Studio](docs/FULL_SDK.md)

## Run locally

Use Node.js 24 with npm. From the root of a checkout containing the gallery, run

```sh
npm ci
npm run dev
```

Open the **Local** URL printed by Vite. The first run builds the browser SDK and install archive. Future starts reuse them until their inputs change. Use Ctrl+C to stop. No API key, Python service, camera or model download is needed for the synthetic demos.

[Copy the complete setup commands](https://wpulier.github.io/spatial-tracker/?mode=docs#local) to check out the exact revision behind the live preview. See [local troubleshooting](SUPPORT.md) or [start the optional Hub and Studio](docs/FULL_SDK.md).

## Try a recipe

1. Open [Air Cursor](https://wpulier.github.io/spatial-tracker/?stack=air-cursor) and watch the demo. Select **Try my camera** to pinch and drag the disc yourself. No installation is required.
2. Change the action or adjust the pinch threshold. **Run tests** checks a held gesture and an idle scene with synthetic inputs.
3. **Copy recipe link** to send a playable version to a friend. **Submit to community** prepares a GitHub issue with your settings and checks. Review it and choose **Create** to post publicly.
4. Under **Use this recipe in your app**, copy the install command and JavaScript or send the generated prompt to a coding agent. See the [example apps](examples/) and [contribution guide](CONTRIBUTING.md).

| Recipe | What to change in your app |
| --- | --- |
| [Air Cursor](https://wpulier.github.io/spatial-tracker/#air-cursor) | Point at a target, pinch and drag it |
| [Infinite Canvas](https://wpulier.github.io/spatial-tracker/#infinite-canvas) | Pan with one hand and zoom with two |
| [Motion Mirror](https://wpulier.github.io/spatial-tracker/#motion-mirror) | Map shoulder and wrist positions to a drawing |
| [Head Controller](https://wpulier.github.io/spatial-tracker/#head-controller) | Steer with head rotation |
| [Interactive Zones](https://wpulier.github.io/spatial-tracker/#interactive-zones) | Trigger an action as a fingertip enters a region |
| [Custom Gesture](https://wpulier.github.io/spatial-tracker/#custom-gesture) | Advance once for each open palm |

## Describe what you want

Use **Copy agent prompt** in the gallery for an instruction that includes the current package URL. Or paste a request like this into Codex or Claude Code.

> Use the Spatial Tracker package from the gallery to advance slides in this app when I open my palm. Trigger once until I close it. Keep arrow keys working, add Start and Stop camera controls, and run positive and idle tests with spatial-tracker eval. Follow the installed README and recipes.

The optional [agent skill](skills/spatial-tracker/SKILL.md) also handles custom models, debugging and evaluation. Install it from your local checkout with the following command.

```sh
npx skills add . --skill spatial-tracker
```

Use `$spatial-tracker` in Codex or `/spatial-tracker` in Claude Code, followed by your request.

## Add it yourself

Select **Copy install** in a [recipe](https://wpulier.github.io/spatial-tracker/) to install the tested preview. Keep the server running when installing from localhost. You can also use `npm install /path/to/spatial-tracker-1.0.0.tgz` in your app after starting the local gallery. The npm and tagged releases are pending.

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

[Read the six recipes](web/recipes/library.mjs) or [implement a new browser model](web/recipes/light.mjs). To replay the bundled interaction checks from an app with the package installed, run

```sh
npx spatial-tracker eval node_modules/spatial-tracker/recipes/check.mjs --json
```

A failed expectation exits with code 1. Add a test that reproduces a real problem using synthetic signals. Measuring tracking accuracy needs a separate [footage study](docs/QA_STUDIES.md).

## Advanced experiments

[Open the experiment builder](https://wpulier.github.io/spatial-tracker/?mode=build) without installing anything. The first example advances a slide when someone faces the screen and pinches for 200 ms.

```text
hands.pinch > 0.7 && abs(face.yaw) < 18
```

1. **Combine models.** Select one or more models. Add a signal with **Add condition** or edit the rule directly. Name the app event, tune hold and cooldown, then watch the signals or try your camera.
2. **Test a change.** Raise the pinch threshold to 0.95 and run the tests. The forward-facing example fails because its pinch value is 0.9. Restore the threshold, then add your own inputs and expected event counts.
3. **Share the entire experiment.** Copy a link or export JSON with the model selection, rule, timing, event, preview and synthetic test sequences. **Submit to community** checks for passing positive and idle tests, then opens a GitHub draft. Review it and choose **Create** to post publicly.
4. **Remix or integrate.** Load community experiments from [Community](https://wpulier.github.io/spatial-tracker/?mode=community), or use the [SDK and CLI](web/README.md) with the exported JSON.

## Contribute

[Share a remix](https://wpulier.github.io/spatial-tracker/?mode=community), [report a problem](https://github.com/wpulier/spatial-tracker/issues/new/choose) or follow the [contribution guide](CONTRIBUTING.md) to submit code. A useful first contribution is a failing synthetic example with the behavior you expected. See [support](SUPPORT.md) and our [code of conduct](CODE_OF_CONDUCT.md).

## Deeper tracking and evaluation

The original `@spatial-tracker/sdk` remains available to existing integrations. Use the [full SDK](docs/FULL_SDK.md) for capture, overlays and the local Hub. See [architecture](ARCHITECTURE.md), [new project setup](docs/CREATING_A_PROJECT.md), [replay fidelity](docs/REPLAY_FIDELITY.md) and [evaluation](docs/FOOTAGE_EVAL_AND_INSIGHTS.md).

[Apache-2.0](LICENSE) covers the project's original code. [Third-party terms](THIRD_PARTY.md) apply to dependencies and model assets. Read the [security policy](SECURITY.md) before reporting sensitive issues and the [release checklist](docs/LAUNCH.md) before publishing.
