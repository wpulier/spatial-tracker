# spatial-tracker

Camera controls for web apps, with a local test runner. Open a [recipe](https://wpulier.github.io/spatial-tracker/) and choose **Copy install** to use the preview package. After publication, install with `npm install spatial-tracker@1.0.0`. The gallery’s Docs page links to examples for vanilla JavaScript, React and Next.js.

## Use in a browser

Use an HTTPS page or localhost. This example assumes a Start button, a Stop button and an output element. Call `dispose()` when removing the feature. In React, create one instance inside the effect and return its cleanup. In Next.js use a client component.

```js
import { createTracker } from "spatial-tracker";

const output = document.querySelector("output");
const tracker = createTracker({
  capabilities: ["hands"],
  actions: { select() { output.textContent = "Selected"; } },
});
tracker.subscribe(frame => {
  const point = frame.controls.pointer;
  if (point) output.style.left = point.x * 100 + "%";
});
document.querySelector("#start").onclick = () =>
  tracker.start().catch(error => { output.textContent = error.message; });
document.querySelector("#stop").onclick = tracker.stop;
```

Camera frames are processed in the browser. The default models and WASM assets download on demand. Network requests for these assets are visible to their hosts. Use `assets` for your own authorized URLs. There is no default frame upload, analytics or cloud AI bill. Desktop Chrome is the primary target. Use a keyboard or mouse fallback. Monitor `frame.routingStatus` for loading, fallbacks and model errors. A successful start means the camera opened. Model warmup can take longer.

## Use a gallery recipe

```js
import { createTracker } from "spatial-tracker";
import { getRecipe } from "spatial-tracker/recipes";

const tracker = createTracker({
  ...getRecipe("custom-gesture", 60),
  actions: { advance: () => nextSlide() },
});
```

Use the same Start and Stop handlers as above. The optional second argument is the slider value from 10 to 90. Recipes provide the input and action names. Your app draws the output. Subscribe to frames for continuous motion. The [gallery source](https://github.com/wpulier/spatial-tracker/tree/main/gallery) shows how to draw each interaction.

## Run a shared experiment

Open the [builder](https://wpulier.github.io/spatial-tracker/?mode=build), export experiment.json and copy the install command from **Use your stack**. Keep that file next to the importing module. The preview package URL is pinned to the gallery build. In a Vite project with buttons named start and stop, connect it to your app like this.

```js
import { createTracker } from "spatial-tracker";
import { experimentOptions } from "spatial-tracker/experiments";
import experiment from "./experiment.json";

const tracker = createTracker({
  ...experimentOptions(experiment),
  actions: { [experiment.event]: () => nextSlide() },
});
document.querySelector("#start").onclick = () => tracker.start().catch(console.error);
document.querySelector("#stop").onclick = tracker.stop;
// Call tracker.dispose() when removing the view.
```

Run the same cases locally with `npx spatial-tracker eval experiment.json --json`. The CLI exits 1 if an expectation fails and 2 for invalid input. You can also import `parseExperiment`, `testExperiment` and `createRunner` from `spatial-tracker/experiments`. Each runner owns its timing state. Call `runner.step(values, timestampMs)` with increasing timestamps and signal names as keys.

### Write a rule

Combine comparisons using `&&`, `||`, `!`, parentheses, `abs()` and arithmetic. For example, `hands.open > 0.7 && (pose.left > 0.1 || pose.right > 0.1)` combines two models. Angle signals use degrees. Image coordinates and strengths use normalized values. The builder lists the full range for each signal.

| Browser model or processor | Signals |
| --- | --- |
| MediaPipe Hands | hands.pinch, hands.open, hands.x, hands.y, hands.count |
| MediaPipe Face | face.yaw, face.pitch, face.roll |
| MediaPipe Holistic | pose.left, pose.right (wrist height relative to shoulder) |
| Light probe | optics.sharpness, optics.kelvin |
| Sobel / Hough | geometry.lines |

A rule fires once when true for the configured hold time. Release it before triggering again. A completed hold in cooldown is suppressed until release. Missing inputs remain unknown, including under negation. An independent true branch of an OR can still match. Only live model results drive the camera preview. These are frame-level signals. The first hand, face and pose may belong to different people.

Each test starts fresh. A step supplies a complete set of synthetic values held for its duration in milliseconds. Omit a signal to simulate loss. The expected value is the number of events in the whole sequence. The CLI and browser evaluate the same rules. Synthetic tests do not measure real camera accuracy.

A version 1 experiment is data. Share links contain model choices, the rule, timing, event, preview effect and test sequences. Very large experiments can be exchanged as JSON. Keep private inputs out of links. The effect demonstrates the event in the gallery. Your app implements its own event handler. For arbitrary JavaScript and custom inference models, use trusted local plugins as described below and submit code for review separately.

## Build your own interaction

- `createTracker({ capabilities, recipe, plugins, actions, assets, onError })` supports hands (default), pose, face, geometry, optics and custom browser plugins. Explicit capabilities override recipe capabilities. Camera and model resources belong to that instance.
- `start()` opens the webcam from a user action. `stop()` releases it and allows restart. `dispose()` also removes listeners and is final. `subscribe((frame, events) => …)` returns an unsubscribe function. Coordinates are normalized, with the origin at top left.
- `defineRecipe({ version: 1, id, capabilities, bindings, spatial })` holds data. Bindings map event names to app actions. The defaults include select, dismiss and grab.start/end when supplied by the engine. A spatial zone emits zone.ID.enter, zone.ID.exit and zone.ID.cross. Model wake rules require the full SDK.
- `definePlugin({ id, gesture, model, actions })` adds behavior. A gesture fires on a rising boolean edge. A model factory returns a fresh BrowserEnginePlugin per session. App handlers take priority over plugin actions. Use a unique id for each plugin. A model id starts with browser: and its category matches its descriptor modality.
- `createInteraction(options)` returns a synchronous step function for **complete** SpatialFrame inputs, used for live dispatch and fixtures. Read the bundled recipes/library.mjs for all six examples, or recipes/light.mjs for a CPU model, gesture, binding and custom evaluator.

```js
import { definePlugin, defineRecipe } from "spatial-tracker";

export const options = {
  recipe: defineRecipe({ version: 1, id: "slides", capabilities: ["face"],
    bindings: { turn: "next" } }),
  plugins: [definePlugin({ id: "turn", gesture: frame => (frame.face?.yawDeg ?? 0) > 25 })],
};
// In the app, pass { ...options, actions: { next: advanceSlide } } to createTracker.
```

## Test locally without a camera

From a project with the package installed run
`npx spatial-tracker eval node_modules/spatial-tracker/recipes/check.mjs node_modules/spatial-tracker/recipes/light.mjs --json`.
Or export your own fixtures from a trusted local module. The CLI accepts JSON too.

```js
// slides.test.mjs
import { options } from "./slides.mjs";
export default [
  { ...options, name: "one turn", expected: ["next"],
    frames: [0, 32, 33].map((yawDeg, i) => ({ timestampMs: i * 40, face: { yawDeg } })),
    evaluate: ({ events }) => events[0]?.timestampMs === 40 ? [] : ["Late turn"] },
  { ...options, name: "empty", frames: [{ timestampMs: 0 }], expected: [] },
];
```

Run `npx spatial-tracker eval slides.test.mjs` or import `evaluate` from `spatial-tracker/eval`. Exit codes are 0 for pass, 1 for a failed expectation and 2 for invalid input. These fixtures exercise app logic on supplied signals. They do not measure camera accuracy.

## Real footage

Use the [full SDK's capture workflow](https://github.com/wpulier/spatial-tracker/blob/main/docs/QA_STUDIES.md) to run a real study in the local Hub. Capture only with permission, approve labels from original footage, and compare changes on fresh data. [Replay fidelity](https://github.com/wpulier/spatial-tracker/blob/main/docs/REPLAY_FIDELITY.md) explains what is reproducible. See the bundled skill/references directory for integration and debugging instructions.
