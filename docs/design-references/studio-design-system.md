# Spatial Tracker Studio — Visual Design System Reference

Standalone HTML reference: [studio-sandbox-reference.html](./studio-sandbox-reference.html)

> Reference-only specification extracted directly from the Sandbox workspace reference. No application code in `src/` or `studio/` has been modified.

---

## Core Idea

A quiet, high-clarity **light precision-instrument workbench** (`#ffffff` / `#fafafa` / `#f7f7f7`) anchored by hairline borders (`#dddddd` / `#cccccc`), crisp monospace telemetry (`Roboto Mono`), and muted ceramic indicator dots per perception modality—so the live 16:9 camera feed and spatial overlays remain the sole high-contrast focal point.

---

## Typography

| Role | Family | Weight | Size | Tracking / Notes |
| --- | --- | --- | --- | --- |
| Brand title | `Inter` | 500 | `15px` | `-0.4px` |
| Section heading (`Spatial Recipe`) | `Inter` | 500 | `14px` | `-0.3px` |
| Base UI / Nav tabs | `Inter` | 400 (500 active) | `13px` | `line-height: 1.4` |
| Controls / Lane names / Recipe items | `Inter` | 400–500 | `12px` | `height: 30px` topbar btns, `28px` toolbar |
| Compact chips / Selects / Code | `Inter` / `Roboto Mono` | 400–500 | `11px` | `uppercase; letter-spacing: 0.2px` for `.mono-label` |
| Runtime badges / Latency / Pill tags | `Roboto Mono` / `Inter` | 400–600 | `10px` | `9px` inside micro `ON`/`OFF` lane toggle |

---

## Palette & Semantic Roles

### Surfaces & Hairlines
| Token | Hex | Role |
| --- | --- | --- |
| `--bg-page` | `#ffffff` | App canvas, top navigation bar, panel headers, inputs |
| `--bg-panel` | `#fafafa` | Context strip, Stacker panel, Spatial Recipe cards |
| `--bg-stage` | `#f7f7f7` | 16:9 camera stage frame background |
| `--bg-toolbar` | `#f6f6f6` | Stage action toolbar strip |
| `--bg-btn-subtle` / `--bg-btn-active` | `#f8f8f8` / `#f4f4f4` | Default / hover control surfaces |
| `--bg-toggle` / `--bg-badge` / `--bg-well` | `#f5f5f5` / `#f1f1f1` / `#f0f0f0` | Micro toggles, runtime chips, meter tracks |
| `--rule-soft` / `--rule-main` / `--rule-strong` | `#eeeeee` / `#dddddd` / `#cccccc` | Row dividers / card borders / header & active borders |
| `--border-window` | `#e9e9e9` | Camera stage outer hairline |

### Ink Scale
| Token | Hex | Role |
| --- | --- | --- |
| `--ink-primary` | `#222222` | Primary headings, lane names, controls |
| `--ink-active` | `#333333` | Active tab text & bottom `1.5px` rule |
| `--ink-secondary` | `#555555` | Inactive tabs, FPS readout, selects, code |
| `--ink-muted` | `#777777` | Uppercase mono labels, latencies, sleeping states |
| `--ink-placeholder` | `#aaaaaa` | Paused live dot / inactive hints |

### Functional Accents & Status
| Token | Hex | Role |
| --- | --- | --- |
| `--accent-link` | `#2779aa` | Local repo links (`repo ↗`) |
| `--accent-ane` | `#277bbd` | Apple ANE source indicator, `ANE` runtime badge, `Visual Pack Active` status |
| `--status-dot` / `--status-live` / `--status-green` | `#57b89a` / `#3fb27f` / `#5aa876` | Live indicator dot, `LIVE` pill, live lane status, active meters, object box stroke |
| `--status-green-bg` / `--status-green-border` | `rgba(90,168,118,0.10)` / `0.28` | Verdict & recipe status pills (text `#2c7a4d`) |
| `--status-ochre` | `#cf7c39` | Gold clip tag, Spatial Recipe section dot |
| `--status-stop` | `#c9482e` | Primary `Stop` capture action (`#b53d25` hover) |

### Modality Indicator Dots (`8px × 8px` circles)
- Hands: `#9b87c9` (also hand joint fills with `#ffffff` stroke)
- Face & Gaze: `#d99a6a`
- 3D Body: `#7fb3c8` (also polygon zone fill `rgba(127,179,200,0.22)` / stroke `#4e8da8`)
- Depth: `#c86b6b`
- Cutout: `#8fbf8a`
- Objects: `#b88fd6`
- Custom Temporal: `#d6c06a`

---

## Geometry, Shadows & Layout Rhythm

- **Radii:** `--radius-sm: 3px` (badges, selects, micro toggles, overlay tags), `--radius-md: 5px` (buttons, toolbar, HUD pills), `--radius-lg: 6px` (stage frame, stacker panel, recipe cards, dropdowns), `--radius-pill: 10px` (status pills).
- **Shadows:** `--shadow-card: 0 2px 6px rgba(221,221,221,0.33)`, `--shadow-window: 0 2px 8px rgba(221,221,221,0.40)`.
- **Chrome heights:** Top navigation bar `58px` (`padding: 0 20px`), Project Context strip `40px` (`padding: 0 20px`).
- **Workspace grid:** Centered `max-width: 1440px`, `padding: 16px 20px 20px`, `gap: 16px`.
  - Primary row: `grid-template-columns: minmax(0, 1fr) 368px` (collapses to `330px` at `<=1180px` and single column at `<=960px`).
  - Bottom Spatial Recipe strip: `grid-template-columns: repeat(3, minmax(0, 1fr))` with `14px` gap and `14px 16px` card padding.
- **Stage overlays:** Subtle desaturated feed (`contrast(0.98) saturate(0.92)`), dark translucent floating callout tags (`rgba(34,34,34,0.78)` + `blur(6px)`) for high contrast over live video, and light frosted top HUD pills (`rgba(250,250,250,0.92)`).

---

## Extending to Other Studio Tabs

When porting other tabs (`Gym`, `Compare`, `Studies & Training`, `Defaults`, `Powering`) to this direction:
1. Reuse the exact `58px` top bar, `40px` context strip, `368px` right inspector column, and `--bg-panel` hairline cards.
2. Keep tables, forms, training progress strips, and model scoreboards in the same `12px`/`11px` density with `4px` `--bg-well` / `--status-green` meters and `Roboto Mono` numeric readouts.
3. Introduce no new fonts, gradients, heavy drop shadows, or extra saturated colors outside the tokens above.
