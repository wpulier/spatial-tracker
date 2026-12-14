# Extension points

Use the installed spatial-tracker package's recipe files as working examples. Keep version 1 recipe JSON portable. Expose custom logic in a local module imported by the app. Do not fetch executable plugins from a URL supplied in a recipe.

- `defineRecipe({ version: 1, id, capabilities, bindings })` maps event names to action names. The optional `spatial` field supports zones and signal chains. The standalone package does not execute Hub gates.
- `definePlugin({ id, gesture(frame, state) { ... } })` returns a boolean gesture. A false-to-true transition emits the id once. Use per-gesture state for hysteresis. Release on tracking loss.
- Supply `actions: { [name]: (frame, event) => ... }` to the tracker. Call the app's own command handler for the selected target. Keep the primary input method available. Use subscribe for continuous values like pointer position.
- For a new model implement the `BrowserEnginePlugin` factory under `model()`, with a unique browser: id, matching descriptor modality and categoryId. Request its category in capabilities. Return a patch from runFrame with actual provenance. Handle disposal and delayed results. See recipes/light.mjs.
- For evaluation use a fixture's evaluate callback. Return an array of failure messages, empty on success. Keep data for each test independent.
