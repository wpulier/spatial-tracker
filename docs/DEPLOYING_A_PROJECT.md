# Deploying a Spatial Tracker project to the web

How to ship an app built with `@spatial-tracker/sdk` as a public website that runs **entirely in the visitor's browser**, while local development keeps using the hub (`:8770`) and Studio.

This was learned shipping Hand Tremor (a Vite + React app) to Cloudflare Workers. In that repo, see:
- `src/lib/runtime-mode.ts`
- `cloudflare.config.ts`
- `scripts/fetch-tracker-assets.mjs`
- `package.json` → `deploy`

---

## The one idea: two runtimes

| | Local dev | Deployed web |
|---|---|---|
| Models | Anything: Mac ANE, CoreML, Python backends, browser | **Browser engines only** |
| Hub (`:8770`) | Live: Studio, model switching, defaults sync | **Must never be contacted** |
| Settings | Project record on the hub, plus your Tracker Global Defaults | Only what is bundled into the app |
| Model files | CDNs are fine | Ship them with the app (deterministic, private) |

Pick the runtime once at startup and drive everything from it:

```ts
// src/lib/runtime-mode.ts
const param = new URLSearchParams(location.search).get("tracker");
export const IS_STANDALONE = import.meta.env.PROD ? param !== "local" : param === "standalone";
export const TRACKER_SERVICE_URL = IS_STANDALONE ? "/_tracker-offline" : "http://127.0.0.1:8770";
export const TRACKER_ASSETS = IS_STANDALONE
  ? { wasmBaseUrl: "/tracker-assets/wasm", handModelUrl: "/tracker-assets/hand_landmarker.task" }
  : undefined; // module scope: the provider memoizes on this object
```

```tsx
<SpatialTrackerProvider project={MANIFEST} serviceUrl={TRACKER_SERVICE_URL} assets={TRACKER_ASSETS}>
```

- `?tracker=standalone` previews the web runtime in dev.
- `?tracker=local` attaches a deployed build to your local hub for debugging. It is explicit only, never automatic.

---

## Checklist: what bites, and the fix

### 1. Don't let the SDK reach for localhost

The SDK probes `http://127.0.0.1:8770` on every page load, re-probes on focus, and polls every 20 s while any enabled category points at a `backend:*` model.
- **On a public HTTPS site this triggers Chrome's Local Network Access permission prompt**, and Safari treats it as mixed content.
- **Fix today:** pass a dead same-origin `serviceUrl` (e.g. `/_tracker-offline`) and serve the site with a single-page-app fallback. The probes then get the app's own HTML back, and the SDK quietly marks itself offline: no prompt, no console errors, no loopback traffic.
- **Better, SDK work:** a real `serviceUrl: null` standalone mode that skips the probe, listeners and polling entirely (see the roadmap).

### 2. Only declare categories that can run in the browser

With the hub offline, a category whose model is `backend:*` falls back only if `DEFAULT_ROUTER_CONFIG[category].fallbackEngineId` is a browser engine.

| Category | Browser fallback? |
|---|---|
| `hands`, `subjects`, `depth` (`depth-proxy`), `geometry`, `audio`, `preprocess`, `acoustic`, `affect`, `biometrics`, `optics`, `pointTrack` | Yes |
| `grounding` | Yes (`florence2-webgpu`) |
| `face`, `pose`, `segmentation` | **No.** A browser engine exists, but there is no automatic fallback, so they produce nothing if pinned to `backend:*` |
| `motion`, `objects`, `semantics`, `scene3d`, `wildlifeDocs` | **No browser engine at all** |

- Leave out (in the web build) any category that can't run in the browser. A dead `backend:*` slot also keeps the background polling alive.
- Pin the browser model you want in `recommendedModels`.

```ts
categories: IS_STANDALONE ? ["hands", "depth"] : ["hands", "depth", "motion"],
recommendedModels: { hands: "browser:mediapipe-hands" },
```

### 3. What you tuned on your Mac does not automatically ship

- **Inherited models.** A category without a project override resolves from *your* Tracker Global Defaults, which live on your Mac's hub and in Studio's localStorage. On the web they resolve to factory defaults. **Pin what matters** in the manifest or project file.
- **Per-project model params** (`modelParamOverrides`) only reach the pipeline through the hub today. On the web they are dropped.
- **Returning visitors keep their old localStorage project record.** A new origin starts clean, but a redeploy with changed settings is ignored for people who already visited.
- **Pinning trap:** choosing in Studio a model equal to the current global default *removes* the pin, so the project silently follows the default from then on.

The roadmap below fixes all four.

### 4. Ship the model files with the app

- Browser engines load MediaPipe wasm from jsDelivr and models from Google Storage by default.
- **Copy them into the build instead:** wasm from `node_modules/@mediapipe/tasks-vision/wasm` at the pinned version, and models downloaded once from the same pinned URLs.
- Point the provider's `assets` prop at them: `wasmBaseUrl`, `handModelUrl`, `faceModelUrl`, `holisticModelUrl`, `depthOnnxUrl`.
- **Not overridable yet:** the gesture recognizer model, the ONNX Runtime wasm path (depth-anything), and the transformers.js hosts (RMBG, Florence/OWL-ViT, Moonshine).
- **Cloudflare limit:** 25 MiB per file. The two MediaPipe wasm files are about 9.5 MB each and `hand_landmarker.task` about 7.8 MB, so ~27 MB total is fine.
- **If the app also imports `@mediapipe/tasks-vision`**, add it to Vite's `resolve.dedupe`, or the library ships twice (~140 kB each).

### 5. Hide hub-only UI on the web

The SDK's `TrackerServiceBadge` offers "Copy start command → `make tracker`", and the camera controls list Mac ANE, Blackmagic and Phone QR.
- **Phone QR** needs a same-origin signaling route, which a static site doesn't have.
- **On the web:** render a simple "On-device" pill instead, and keep the full badge for dev.
- **Also** grep your app for `:8770` and "Start Tracker" copy.

### 6. Don't call dev-only server routes

Anything your dev server provides, such as Vite middleware like an LLM summary endpoint, does not exist on a static host. Skip the request when `IS_STANDALONE`, and fall back locally.

### 7. Capture quality comes first: never add a category just to check something

Every enabled category runs its model **synchronously in the same per-frame loop**, with no throttle option. That lowers capture fps for everything. Two further traps:
- Enabling `subjects` silently adds Holistic and Face helper models.
- Declared categories are **union-merged** into the stored project and are never removed by editing the manifest. Use `resetProjectDefaults(id)`, or PATCH `/api/projects/<id>` with `categories`.

**Example:** for an "only one person in view" check, don't enable `face`, which runs a full face mesh every frame. Run a tiny detector in the app instead (MediaPipe BlazeFace short-range, boxes only), and keep it off the capture path:
- a few times a second, never every frame;
- on a ~192-px downscaled copy of the frame;
- scheduled just after a tracker frame, never two at once;
- on the CPU delegate, so it doesn't fight the hand model's GPU context.

---

## Cloudflare recipe (cf CLI, assets-only Worker)

Use the `cf` CLI, not Wrangler, for projects without a Wrangler config.

```ts
// cloudflare.config.ts   (needs `cf` as a devDependency: it imports "cf/config")
import { defineConfig } from "cf/config";
export default defineConfig({
  worker: {
    name: "my-app",
    compatibilityDate: "2026-12-01",
    assets: { notFoundHandling: "single-page-application" }, // also keeps the dead-path probes quiet
    workersDev: true,   // https://my-app.<account>.workers.dev
    previewUrls: true,  // every version also gets its own preview URL
    // domains: ["app.example.com"],  // optional custom domain on a zone you own
  },
});
```

```jsonc
// package.json
"build":  "node scripts/fetch-tracker-assets.mjs && tsc --noEmit && vite build",
"deploy": "npm run build && cf deploy ./dist"
```

Gitignore `public/tracker-assets/`, `.cloudflare/`, `.wrangler/` and `.env.local`.

**Gotchas:**
- **Build the SDK locally.** `file:../spatial-tracker` and Tailwind's `@source "../../spatial-tracker/src"` both need the sibling repo, so build and deploy from your machine. Git-connected or CI builds need a GitHub-pinned SDK and an `@source` pointing into `node_modules`.
- **`cf deploy ./dist` deploys exactly that folder** and skips `cf`'s own build, which would otherwise run `vite build` but not your `tsc`/asset steps.
- **The `cf` OAuth token refreshes about hourly.** A `401 Authentication error` exactly at expiry: run it again.
- **Removing `domains` from the config does not detach a custom domain.** Delete it via the API (`DELETE /accounts/{account_id}/workers/domains/{id}`).
- **The workers.dev URL includes your account subdomain.** Renaming that subdomain changes the URL of every Worker on the account.
- **Camera permission is per origin**, so each new URL asks once.

---

## Verify a deploy (2 minutes)

1. The live `index.html` script hash equals your local `dist/index.html`.
2. DevTools Network shows **only same-origin requests**: nothing to `127.0.0.1`, jsDelivr or Google Storage. A quick check:
   ```js
   performance.getEntriesByType("resource").map(e => e.name).filter(n => !n.startsWith(location.origin))
   ```
3. No console errors on load and after starting the camera.
4. Turn on the camera (allow it once per origin): the model files load from your own `/tracker-assets/`, and frame rate matches dev.
5. Before sharing, open it in a private window: no local-network prompt, and it starts clean.

---

## Roadmap: make "tune in Studio → ship it" first-class

1. **Standalone mode in the SDK.** `serviceUrl: null` skips the monitor, probes, listeners and polling, and starts `"offline"`. Hub-only UI hides itself.
2. **Project settings file v2.** Extend `ProjectDefaultsFile` (`src/core/project-defaults.ts`) with:
   - `config`: what you chose;
   - `resolved`: fully resolved models and params, so production never depends on your Global Defaults;
   - `production`: per category, the browser model it runs on the web, or off;
   - a content `hash`.
3. **Dev auto-mirror.** While the app runs in dev, every Studio change is written into the app's settings file (a `./vite` plugin endpoint), so `git diff` shows exactly what you changed.
4. **Deterministic registration.** On registration, the file's hash decides who wins: a repo change (pull or branch switch) is adopted by the hub, and a Studio change is written back. Categories can then be removed, not only added.
5. **"Save to project…" from Gym and Sandbox**, so experiments flow into an app and ship on its next deploy.
6. **Production resolution from the bundled file**, which also fixes stale settings for returning visitors.
7. **A generic deploy script.** If the hub is up it captures the latest settings, then prints a short summary of what changed, what runs on the web and any warnings, and deploys. It never blocks.
