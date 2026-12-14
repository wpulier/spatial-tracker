# spatial-tracker

Camera controls for web apps, with a local test runner. Install with `npm install spatial-tracker@1.0.0`. The same archive is available from the [v1 release](https://github.com/wpulier/spatial-tracker/releases/tag/v1.0.0) after publication.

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
