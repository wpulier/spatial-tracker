"use client";

import type { ReactNode } from "react";

export interface DiscoverCardFigureProps {
  cardId: string;
}

function FigureStage({ cardId, children }: { cardId: string; children: ReactNode }) {
  return (
    <div
      data-testid={`discover-figure-${cardId}`}
      style={{
        backgroundImage: "radial-gradient(#2c2c2c 0.85px, transparent 0.85px)",
        backgroundSize: "14px 14px",
      }}
      className="relative flex h-[118px] w-full items-center justify-center overflow-hidden rounded-[4px] border border-[#2c2c2c] bg-[#161616] px-2 py-1.5"
    >
      {/* Subtle viewport corner ticks spanning the full container */}
      <span className="pointer-events-none absolute top-1.5 left-1.5 h-2 w-2 border-t border-l border-[#333333]" />
      <span className="pointer-events-none absolute top-1.5 right-1.5 h-2 w-2 border-t border-r border-[#333333]" />
      <span className="pointer-events-none absolute bottom-1.5 left-1.5 h-2 w-2 border-b border-l border-[#333333]" />
      <span className="pointer-events-none absolute right-1.5 bottom-1.5 h-2 w-2 border-r border-b border-[#333333]" />
      <svg
        viewBox="0 0 280 112"
        className="h-full w-full max-w-[340px]"
        aria-hidden="true"
        preserveAspectRatio="xMidYMid meet"
      >
        {children}
      </svg>
    </div>
  );
}

/**
 * Bespoke animated vector micro-figures for every Explore / Discover card.
 * Studio-only component (fenced in `src/boundary.test.ts`).
 */
export function DiscoverCardFigure({ cardId }: DiscoverCardFigureProps) {
  switch (cardId) {
    case "discover-flow-particles":
      return (
        <FigureStage cardId={cardId}>
          {/* Swirling WebGL2 fluid curl-vortex streamlines */}
          <path
            d="M18 82 C 66 80, 92 28, 144 54 C 194 78, 220 30, 264 36"
            fill="none"
            stroke="#ff7a2c"
            strokeWidth="2"
            strokeDasharray="10 6"
            className="st-fig-dash"
          />
          <path
            d="M18 58 C 72 48, 100 84, 150 56 C 198 30, 226 76, 264 66"
            fill="none"
            stroke="#32b877"
            strokeWidth="1.6"
            strokeDasharray="8 6"
            className="st-fig-dash"
          />
          <path
            d="M24 32 C 80 26, 114 48, 144 54 C 176 60, 214 92, 260 88"
            fill="none"
            stroke="#38bdf8"
            strokeWidth="1.2"
            strokeOpacity="0.65"
            strokeDasharray="6 6"
            className="st-fig-dash"
          />
          <g className="st-fig-orbit">
            <circle cx="144" cy="54" r="19" fill="none" stroke="#ff7a2c" strokeOpacity="0.45" strokeDasharray="4 4" />
            <circle cx="163" cy="54" r="3" fill="#ff7a2c" />
            <circle cx="125" cy="54" r="2.5" fill="#32b877" />
            <circle cx="144" cy="35" r="2.2" fill="#e8e8e8" />
          </g>
          <circle cx="144" cy="54" r="4" fill="#ff7a2c" className="st-fig-pulse" />
          <text x="16" y="100" fill="#777777" fontSize="8" fontFamily="monospace">
            CURL VORTEX · OPTICAL FLOW
          </text>
        </FigureStage>
      );

    case "discover-depth-relief":
      return (
        <FigureStage cardId={cardId}>
          {/* Isometric 3D depth relief wireframe terrain */}
          <g className="st-fig-float">
            <path
              d="M46 78 L92 64 L138 30 L186 58 L234 76"
              fill="none"
              stroke="#ff7a2c"
              strokeWidth="1.8"
            />
            <path
              d="M60 86 L104 70 L142 42 L182 68 L224 84"
              fill="none"
              stroke="#32b877"
              strokeWidth="1.4"
              strokeOpacity="0.85"
            />
            <path
              d="M74 94 L114 78 L146 56 L178 78 L212 92"
              fill="none"
              stroke="#38bdf8"
              strokeWidth="1.1"
              strokeOpacity="0.65"
            />
            {/* Cross wireframe ribs */}
            <path
              d="M92 64 L114 78 M138 30 L146 56 M186 58 L178 78"
              stroke="#ff7a2c"
              strokeOpacity="0.55"
              strokeWidth="1.1"
            />
            <circle cx="138" cy="30" r="3.5" fill="#ff7a2c" />
            <circle cx="92" cy="64" r="2.2" fill="#e8e8e8" />
            <circle cx="186" cy="58" r="2.2" fill="#e8e8e8" />
          </g>
          <rect x="218" y="84" width="44" height="16" rx="3" fill="#23201e" stroke="#ff7a2c" strokeOpacity="0.55" />
          <text x="240" y="95" textAnchor="middle" fill="#ff7a2c" fontSize="8" fontFamily="monospace">
            .PLY
          </text>
        </FigureStage>
      );

    case "discover-relight-ar":
      return (
        <FigureStage cardId={cardId}>
          {/* Directional Kelvin warm light cone + foreground person cutout */}
          <defs>
            <linearGradient id="st-relight-cone" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#ff7a2c" stopOpacity="0.45" />
              <stop offset="100%" stopColor="#ff7a2c" stopOpacity="0" />
            </linearGradient>
          </defs>
          <polygon points="48,18 192,104 94,104" fill="url(#st-relight-cone)" className="st-fig-pulse" />
          <circle cx="48" cy="20" r="7" fill="#ff7a2c" />
          <circle cx="48" cy="20" r="13" fill="none" stroke="#ff7a2c" strokeOpacity="0.45" className="st-fig-ripple" />
          {/* Depth backdrop plane */}
          <rect x="170" y="24" width="84" height="62" rx="4" fill="#1e242a" stroke="#38bdf8" strokeOpacity="0.35" />
          {/* Crisp person silhouette matte cutout */}
          <circle cx="138" cy="44" r="11" fill="#272727" stroke="#32b877" strokeWidth="1.8" />
          <path
            d="M114 96 C 116 68, 160 68, 162 96 Z"
            fill="#272727"
            stroke="#32b877"
            strokeWidth="1.8"
          />
          <text x="178" y="42" fill="#7ce2ad" fontSize="8" fontFamily="monospace">
            5600K PBR
          </text>
          <text x="178" y="55" fill="#888888" fontSize="7.5" fontFamily="monospace">
            DEPTH OCCLUDE
          </text>
        </FigureStage>
      );

    case "discover-scope-osc":
      return (
        <FigureStage cardId={cardId}>
          {/* 3-lane 60Hz CHOP Oscilloscope traces + UDP OSC pill */}
          <line x1="14" y1="36" x2="266" y2="36" stroke="#262626" />
          <line x1="14" y1="62" x2="266" y2="62" stroke="#262626" />
          <line x1="14" y1="88" x2="266" y2="88" stroke="#262626" />
          <path
            d="M14 36 Q 34 18, 54 36 T 94 36 T 134 36 T 174 36 T 214 36 T 254 36"
            fill="none"
            stroke="#32b877"
            strokeWidth="1.8"
            strokeDasharray="16 4"
            className="st-fig-dash"
          />
          <path
            d="M14 66 L 52 66 L 68 44 L 88 66 L 146 66 L 164 42 L 184 66 L 266 66"
            fill="none"
            stroke="#ff7a2c"
            strokeWidth="1.8"
            strokeDasharray="24 5"
            className="st-fig-dash"
          />
          <path
            d="M14 88 C 50 76, 90 98, 130 84 C 170 72, 210 96, 266 84"
            fill="none"
            stroke="#38bdf8"
            strokeWidth="1.4"
            strokeDasharray="14 5"
            className="st-fig-dash"
          />
          <rect x="182" y="10" width="84" height="16" rx="3" fill="#23201e" stroke="#ff7a2c" strokeOpacity="0.55" />
          <circle cx="191" cy="18" r="2.5" fill="#32b877" className="st-fig-pulse" />
          <text x="198" y="21" fill="#e8e8e8" fontSize="7.5" fontFamily="monospace">
            /st/bus :9000
          </text>
        </FigureStage>
      );

    case "discover-spatial-recipe":
      return (
        <FigureStage cardId={cardId}>
          {/* Polygon Desk Zone + glowing Tripwire + moving pointer + Wake GPU pill */}
          <polygon
            points="32,30 132,26 140,86 24,88"
            fill="rgba(50,184,119,0.12)"
            stroke="#32b877"
            strokeWidth="1.6"
            strokeDasharray="5 3"
          />
          <text x="38" y="42" fill="#7ce2ad" fontSize="7.5" fontFamily="monospace">
            DESK ZONE
          </text>
          <line x1="158" y1="24" x2="158" y2="90" stroke="#ff7a2c" strokeWidth="2" />
          <g className="st-fig-slide-x">
            <circle cx="142" cy="56" r="5" fill="#ff7a2c" />
            <circle cx="142" cy="56" r="10" fill="none" stroke="#ff7a2c" strokeOpacity="0.5" />
          </g>
          <rect x="176" y="34" width="88" height="20" rx="3" fill="#23201e" stroke="#ff7a2c" strokeOpacity="0.6" />
          <text x="220" y="47" textAnchor="middle" fill="#ff7a2c" fontSize="8" fontFamily="monospace">
            WAKE OBJECTS
          </text>
          <rect x="176" y="60" width="88" height="18" rx="3" fill="#1e2420" stroke="#32b877" strokeOpacity="0.45" />
          <text x="220" y="72" textAnchor="middle" fill="#7ce2ad" fontSize="8" fontFamily="monospace">
            TRIPWIRE ×3
          </text>
        </FigureStage>
      );

    case "discover-teach-object":
      return (
        <FigureStage cardId={cardId}>
          {/* Mug silhouette inside burnt-tangerine drag-select bounding box */}
          <g transform="translate(88, 28)">
            {/* Stylized mug prop */}
            <rect x="26" y="18" width="38" height="44" rx="4" fill="#2b2b2b" stroke="#aaaaaa" strokeWidth="1.5" />
            <path d="M64 28 C 78 28, 78 52, 64 52" fill="none" stroke="#aaaaaa" strokeWidth="2" />
            {/* Dragged visual prompt box */}
            <rect
              x="16"
              y="10"
              width="66"
              height="60"
              rx="3"
              fill="rgba(255,122,44,0.12)"
              stroke="#ff7a2c"
              strokeWidth="1.8"
              strokeDasharray="5 3"
              className="st-fig-pulse"
            />
            <rect x="16" y="-5" width="54" height="14" rx="2" fill="#ff7a2c" />
            <text x="43" y="5" textAnchor="middle" fill="#1d1d1d" fontSize="8" fontWeight="700" fontFamily="monospace">
              mug 94%
            </text>
          </g>
          <text x="16" y="99" fill="#888888" fontSize="7.5" fontFamily="monospace">
            DRAG BOX → DETECT LIVE
          </text>
        </FigureStage>
      );

    case "discover-train-custom":
      return (
        <FigureStage cardId={cardId}>
          {/* 3-stage local Apple Silicon training pipeline */}
          <rect x="18" y="34" width="60" height="42" rx="4" fill="#202020" stroke="#3a3a3a" />
          <text x="48" y="52" textAnchor="middle" fill="#dddddd" fontSize="8" fontFamily="monospace">
            CLIPS
          </text>
          <text x="48" y="64" textAnchor="middle" fill="#777777" fontSize="7" fontFamily="monospace">
            + BOXES
          </text>

          <line x1="78" y1="55" x2="104" y2="55" stroke="#ff7a2c" strokeWidth="1.6" strokeDasharray="4 3" className="st-fig-dash" />

          <rect x="104" y="26" width="74" height="58" rx="4" fill="#23201e" stroke="#ff7a2c" strokeOpacity="0.65" />
          <text x="141" y="39" textAnchor="middle" fill="#ff7a2c" fontSize="7.5" fontFamily="monospace">
            APPLE MPS
          </text>
          {/* Descending loss curve */}
          <path
            d="M114 48 Q 130 72, 168 74"
            fill="none"
            stroke="#32b877"
            strokeWidth="2"
            strokeDasharray="10 3"
            className="st-fig-dash"
          />

          <line x1="178" y1="55" x2="202" y2="55" stroke="#32b877" strokeWidth="1.6" strokeDasharray="4 3" className="st-fig-dash" />

          <rect x="202" y="34" width="60" height="42" rx="4" fill="#1d2621" stroke="#32b877" strokeOpacity="0.6" />
          <text x="232" y="52" textAnchor="middle" fill="#7ce2ad" fontSize="8.5" fontWeight="700" fontFamily="monospace">
            ONNX
          </text>
          <text x="232" y="64" textAnchor="middle" fill="#aaaaaa" fontSize="7" fontFamily="monospace">
            WEB + ANE
          </text>
        </FigureStage>
      );

    case "discover-sky-nav":
      return (
        <FigureStage cardId={cardId}>
          {/* Starfield concentric rings + selected Vega star + 1x..40x bar */}
          <circle cx="140" cy="54" r="44" fill="none" stroke="#282828" />
          <circle cx="140" cy="54" r="24" fill="none" stroke="#2d2d2d" />
          <circle cx="72" cy="34" r="2.2" fill="#fde68a" />
          <circle cx="204" cy="30" r="2.5" fill="#e0f2fe" />
          <circle cx="186" cy="76" r="2" fill="#ede9fe" />
          {/* Selected Star with cyan brackets */}
          <circle cx="140" cy="54" r="4" fill="#38bdf8" />
          <circle cx="140" cy="54" r="11" fill="none" stroke="#38bdf8" strokeWidth="1.6" className="st-fig-pulse" />
          <path
            d="M123 44 V38 H129 M157 44 V38 H151 M123 64 V70 H129 M157 64 V70 H151"
            fill="none"
            stroke="#a5f3fc"
            strokeWidth="1.4"
          />
          <text x="140" y="30" textAnchor="middle" fill="#a5f3fc" fontSize="7.5" fontFamily="monospace">
            SELECTED · VEGA
          </text>
          <rect x="86" y="92" width="108" height="8" rx="4" fill="#222222" />
          <rect x="88" y="94" width="52" height="4" rx="2" fill="#32b877" />
          <text x="76" y="99" fill="#777777" fontSize="7" fontFamily="monospace">1×</text>
          <text x="200" y="99" fill="#777777" fontSize="7" fontFamily="monospace">40×</text>
        </FigureStage>
      );

    case "discover-hands-aim":
      return (
        <FigureStage cardId={cardId}>
          <circle cx="140" cy="56" r="32" fill="none" stroke="#333333" strokeWidth="1.4" />
          <circle cx="140" cy="56" r="19" fill="none" stroke="#ff7a2c" strokeOpacity="0.6" strokeWidth="1.5" />
          <circle cx="140" cy="56" r="8" fill="rgba(255,122,44,0.22)" stroke="#ff7a2c" strokeWidth="1.8" />
          <circle cx="140" cy="56" r="16" fill="none" stroke="#ff7a2c" className="st-fig-ripple" />
          <g className="st-fig-slide-x">
            <line x1="130" y1="56" x2="150" y2="56" stroke="#e8e8e8" strokeWidth="1.4" />
            <line x1="140" y1="46" x2="140" y2="66" stroke="#e8e8e8" strokeWidth="1.4" />
          </g>
          <text x="16" y="99" fill="#777777" fontSize="7.5" fontFamily="monospace">
            AIM + PINCH CLICK
          </text>
        </FigureStage>
      );

    case "discover-hands-pan-zoom":
      return (
        <FigureStage cardId={cardId}>
          <rect x="92" y="26" width="96" height="58" rx="5" fill="#1e1e1e" stroke="#38bdf8" strokeOpacity="0.45" strokeDasharray="4 3" />
          <g className="st-fig-slide-x">
            <circle cx="72" cy="55" r="9" fill="#23201e" stroke="#ff7a2c" strokeWidth="1.8" />
            <circle cx="208" cy="55" r="9" fill="#23201e" stroke="#ff7a2c" strokeWidth="1.8" />
          </g>
          <path d="M98 55 H182 M106 49 L98 55 L106 61 M174 49 L182 55 L174 61" fill="none" stroke="#32b877" strokeWidth="1.8" />
          <text x="140" y="99" textAnchor="middle" fill="#7ce2ad" fontSize="8" fontFamily="monospace">
            2H SPREAD · 1× — 100×
          </text>
        </FigureStage>
      );

    case "discover-ar-tabletop":
      return (
        <FigureStage cardId={cardId}>
          {/* Real desk edge lock + parabolic throw arc + 3D AR cube */}
          <line x1="20" y1="86" x2="260" y2="86" stroke="#32b877" strokeWidth="2" />
          <text x="24" y="99" fill="#7ce2ad" fontSize="7.5" fontFamily="monospace">
            DESK EDGE LOCKED
          </text>
          <path
            d="M64 78 Q 140 10, 214 74"
            fill="none"
            stroke="#ff7a2c"
            strokeWidth="1.8"
            strokeDasharray="6 4"
            className="st-fig-dash"
          />
          <g className="st-fig-float">
            <polygon points="140,24 156,33 140,42 124,33" fill="#ff7a2c" fillOpacity="0.3" stroke="#ff7a2c" strokeWidth="1.5" />
            <polygon points="124,33 140,42 140,58 124,49" fill="#23201e" stroke="#ff7a2c" strokeWidth="1.4" />
            <polygon points="156,33 140,42 140,58 156,49" fill="#1d1d1d" stroke="#ff7a2c" strokeWidth="1.4" />
          </g>
        </FigureStage>
      );

    case "discover-hands-chords":
      return (
        <FigureStage cardId={cardId}>
          {/* 5 finger chord notes + wrist rotary dial */}
          {[0, 1, 2, 3, 4].map((i) => {
            const x = 44 + i * 24;
            const y = [64, 34, 26, 34, 48][i];
            const hot = i === 1 || i === 3;
            return (
              <g key={i}>
                <line x1={x} y1={y} x2="92" y2="86" stroke={hot ? "#ff7a2c" : "#444444"} strokeWidth="1.8" />
                <circle cx={x} cy={y} r={hot ? 5 : 3.5} fill={hot ? "#ff7a2c" : "#32b877"} className={hot ? "st-fig-pulse" : ""} />
              </g>
            );
          })}
          {/* Rotary wrist dial */}
          <circle cx="212" cy="56" r="24" fill="none" stroke="#333333" strokeWidth="3" />
          <path d="M194 72 A 24 24 0 1 1 232 68" fill="none" stroke="#ff7a2c" strokeWidth="3" strokeLinecap="round" />
          <line x1="212" y1="56" x2="226" y2="42" stroke="#e8e8e8" strokeWidth="2" strokeLinecap="round" />
          <text x="212" y="96" textAnchor="middle" fill="#888888" fontSize="7.5" fontFamily="monospace">
            WRIST DIAL
          </text>
        </FigureStage>
      );

    case "discover-head-steer":
      return (
        <FigureStage cardId={cardId}>
          <g className="st-fig-slide-x">
            <rect x="116" y="24" width="48" height="58" rx="22" fill="#222222" stroke="#aaaaaa" strokeWidth="1.6" />
            <circle cx="131" cy="48" r="3" fill="#e8e8e8" />
            {/* Winking eye spark */}
            <path d="M144 48 Q 150 44, 156 48" fill="none" stroke="#ff7a2c" strokeWidth="2" strokeLinecap="round" />
          </g>
          <path d="M74 54 H96 M74 54 L80 49 M74 54 L80 59 M206 54 H184 M206 54 L200 49 M206 54 L200 59" stroke="#38bdf8" strokeWidth="1.6" />
          <text x="140" y="99" textAnchor="middle" fill="#888888" fontSize="7.5" fontFamily="monospace">
            TILT STEER · WINK CLICK
          </text>
        </FigureStage>
      );

    case "discover-eye-gaze":
      return (
        <FigureStage cardId={cardId}>
          {/* Binocular irises casting gaze rays onto dwell ring */}
          <ellipse cx="64" cy="54" rx="18" ry="11" fill="#202020" stroke="#aaaaaa" strokeWidth="1.4" />
          <circle cx="70" cy="54" r="5" fill="#38bdf8" />
          <ellipse cx="116" cy="54" rx="18" ry="11" fill="#202020" stroke="#aaaaaa" strokeWidth="1.4" />
          <circle cx="122" cy="54" r="5" fill="#38bdf8" />
          <line x1="75" y1="54" x2="210" y2="54" stroke="#38bdf8" strokeOpacity="0.45" strokeDasharray="4 4" className="st-fig-dash" />
          <line x1="127" y1="54" x2="210" y2="54" stroke="#38bdf8" strokeOpacity="0.65" strokeDasharray="4 4" className="st-fig-dash" />
          <circle cx="212" cy="54" r="18" fill="none" stroke="#333333" strokeWidth="2.5" />
          <circle cx="212" cy="54" r="18" fill="none" stroke="#ff7a2c" strokeWidth="2.5" strokeDasharray="82 40" className="st-fig-orbit" />
          <circle cx="212" cy="54" r="4" fill="#ff7a2c" />
        </FigureStage>
      );

    case "discover-yes-no":
      return (
        <FigureStage cardId={cardId}>
          <g className="st-fig-nod">
            <rect x="44" y="24" width="84" height="58" rx="6" fill="#1b2620" stroke="#32b877" strokeWidth="1.6" />
            <text x="86" y="51" textAnchor="middle" fill="#7ce2ad" fontSize="12" fontWeight="700" fontFamily="monospace">
              ✓ YES
            </text>
            <text x="86" y="68" textAnchor="middle" fill="#7ce2ad" fontSize="8" fontFamily="monospace">
              ↕ NOD
            </text>
          </g>
          <rect x="152" y="24" width="84" height="58" rx="6" fill="#261c1f" stroke="#fb7185" strokeWidth="1.4" strokeOpacity="0.7" />
          <text x="194" y="51" textAnchor="middle" fill="#fda4af" fontSize="12" fontWeight="700" fontFamily="monospace">
            ✕ NO
          </text>
          <text x="194" y="68" textAnchor="middle" fill="#fda4af" fontSize="8" fontFamily="monospace">
            ↔ SHAKE
          </text>
        </FigureStage>
      );

    case "discover-acoustic":
      return (
        <FigureStage cardId={cardId}>
          <circle cx="88" cy="56" r="10" fill="#ff7a2c" />
          <circle cx="88" cy="56" r="24" fill="none" stroke="#ff7a2c" strokeWidth="1.6" className="st-fig-ripple" />
          <circle cx="88" cy="56" r="38" fill="none" stroke="#ff7a2c" strokeOpacity="0.4" strokeWidth="1.2" className="st-fig-ripple" />
          {/* Acoustic transient bars */}
          {[14, 24, 52, 20, 62, 28, 16, 44, 18].map((h, i) => (
            <rect
              key={i}
              x={152 + i * 12}
              y={84 - h}
              width="6"
              height={h}
              rx="2"
              fill={h > 40 ? "#ff7a2c" : "#32b877"}
              className="st-fig-eq"
              style={{ animationDelay: `${i * 110}ms` }}
            />
          ))}
        </FigureStage>
      );

    case "discover-object-slider":
      return (
        <FigureStage cardId={cardId}>
          {/* Horizontal fader track with tracked object sliding */}
          <line x1="36" y1="74" x2="244" y2="74" stroke="#333333" strokeWidth="4" strokeLinecap="round" />
          <line x1="36" y1="74" x2="148" y2="74" stroke="#ff7a2c" strokeWidth="4" strokeLinecap="round" />
          <g className="st-fig-slide-x">
            <rect x="126" y="24" width="28" height="34" rx="4" fill="#272727" stroke="#ff7a2c" strokeWidth="1.8" />
            <circle cx="140" cy="41" r="3" fill="#ff7a2c" />
            <circle cx="140" cy="74" r="6" fill="#e8e8e8" stroke="#ff7a2c" strokeWidth="2" />
          </g>
          <text x="36" y="96" fill="#777777" fontSize="8" fontFamily="monospace">0%</text>
          <text x="224" y="96" fill="#777777" fontSize="8" fontFamily="monospace">100%</text>
        </FigureStage>
      );

    case "discover-objects-trigger":
      return (
        <FigureStage cardId={cardId}>
          {[
            { lbl: "PHONE", on: false, x: 20 },
            { lbl: "CUP", on: true, x: 84 },
            { lbl: "BOOK", on: false, x: 148 },
            { lbl: "PROP", on: true, x: 212 },
          ].map((sw) => (
            <g key={sw.lbl}>
              <rect
                x={sw.x}
                y="24"
                width="52"
                height="62"
                rx="5"
                fill={sw.on ? "#23201e" : "#1e1e1e"}
                stroke={sw.on ? "#ff7a2c" : "#333333"}
                strokeWidth={sw.on ? 1.6 : 1.2}
              />
              <rect
                x={sw.x + 12}
                y="38"
                width="28"
                height="14"
                rx="7"
                fill={sw.on ? "#ff7a2c" : "#333333"}
              />
              <circle
                cx={sw.on ? sw.x + 33 : sw.x + 19}
                cy="45"
                r="5"
                fill="#161616"
                className={sw.on ? "st-fig-pulse" : ""}
              />
              <text
                x={sw.x + 26}
                y="72"
                textAnchor="middle"
                fill={sw.on ? "#e8e8e8" : "#777777"}
                fontSize="7.5"
                fontFamily="monospace"
              >
                {sw.lbl}
              </text>
            </g>
          ))}
        </FigureStage>
      );

    case "discover-depth-poke":
      return (
        <FigureStage cardId={cardId}>
          {/* Translucent isometric Z-plane glass wall with poke ripple */}
          <polygon
            points="126,16 206,30 206,96 126,82"
            fill="rgba(56,189,248,0.12)"
            stroke="#38bdf8"
            strokeWidth="1.6"
          />
          <g className="st-fig-slide-x">
            <line x1="48" y1="56" x2="156" y2="56" stroke="#ff7a2c" strokeWidth="2.4" strokeLinecap="round" />
            <circle cx="160" cy="56" r="5" fill="#ff7a2c" />
          </g>
          <circle cx="166" cy="56" r="14" fill="none" stroke="#32b877" strokeWidth="1.6" className="st-fig-ripple" />
          <text x="20" y="99" fill="#777777" fontSize="7.5" fontFamily="monospace">
            PUSH PAST Z-PLANE
          </text>
        </FigureStage>
      );

    case "discover-motion-swipe":
      return (
        <FigureStage cardId={cardId}>
          <rect x="52" y="24" width="70" height="58" rx="5" fill="#1e1e1e" stroke="#333333" />
          <g className="st-fig-slide-x">
            <rect x="106" y="20" width="74" height="64" rx="5" fill="#23201e" stroke="#ff7a2c" strokeWidth="1.6" />
            <path d="M132 52 H158 M152 46 L158 52 L152 58" fill="none" stroke="#ff7a2c" strokeWidth="2" />
          </g>
          <text x="140" y="100" textAnchor="middle" fill="#888888" fontSize="7.5" fontFamily="monospace">
            WAVE SWIPE · LOOM BRAKE
          </text>
        </FigureStage>
      );

    case "discover-pose-reach":
      return (
        <FigureStage cardId={cardId}>
          {/* Upper body skeleton reaching to pop overhead pad */}
          <circle cx="196" cy="30" r="11" fill="rgba(255,122,44,0.18)" stroke="#ff7a2c" strokeWidth="1.6" className="st-fig-pulse" />
          <circle cx="128" cy="36" r="8" fill="#242424" stroke="#e8e8e8" strokeWidth="1.6" />
          <line x1="128" y1="44" x2="128" y2="82" stroke="#e8e8e8" strokeWidth="2" />
          <line x1="100" y1="56" x2="154" y2="52" stroke="#32b877" strokeWidth="2" />
          <line x1="154" y1="52" x2="190" y2="33" stroke="#ff7a2c" strokeWidth="2.2" strokeLinecap="round" />
          <line x1="100" y1="56" x2="88" y2="74" stroke="#32b877" strokeWidth="2" strokeLinecap="round" />
          <circle cx="190" cy="33" r="3.5" fill="#ff7a2c" />
        </FigureStage>
      );

    case "discover-pose-avatar":
      return (
        <FigureStage cardId={cardId}>
          {/* Perspective studio floor grid + articulated 3D avatar */}
          <path d="M40 94 H240 M66 80 H214 M92 68 H188 M140 68 V98 M96 68 L64 98 M184 68 L216 98" stroke="#2c2c2c" strokeWidth="1" />
          <g className="st-fig-float">
            <circle cx="140" cy="24" r="7" fill="#23201e" stroke="#ff7a2c" strokeWidth="1.8" />
            <path d="M140 31 V62 M116 42 H164 M140 62 L126 88 M140 62 L154 88 M116 42 L106 58 M164 42 L176 32" stroke="#e8e8e8" strokeWidth="2" strokeLinecap="round" />
            <circle cx="126" cy="88" r="3" fill="#32b877" />
            <circle cx="154" cy="88" r="3" fill="#32b877" />
            <circle cx="176" cy="32" r="3" fill="#ff7a2c" />
          </g>
        </FigureStage>
      );

    case "discover-face-52":
      return (
        <FigureStage cardId={cardId}>
          {/* Face constellation + animated 52-blendshape bars */}
          <ellipse cx="86" cy="56" rx="28" ry="34" fill="#1e1e1e" stroke="#555555" strokeWidth="1.4" />
          <path d="M72 43 Q 78 39, 83 43 M90 43 Q 96 39, 102 43" fill="none" stroke="#ff7a2c" strokeWidth="1.6" />
          <circle cx="77" cy="51" r="2.2" fill="#e8e8e8" />
          <circle cx="96" cy="51" r="2.2" fill="#e8e8e8" />
          <path d="M76 68 Q 86 76, 97 68" fill="none" stroke="#32b877" strokeWidth="1.8" strokeLinecap="round" />
          {[32, 54, 42, 60, 26, 48, 36].map((h, i) => (
            <rect
              key={i}
              x={144 + i * 16}
              y={88 - h}
              width="9"
              height={h}
              rx="2"
              fill={i % 2 === 0 ? "#ff7a2c" : "#32b877"}
              className="st-fig-eq"
              style={{ animationDelay: `${i * 140}ms` }}
            />
          ))}
        </FigureStage>
      );

    case "discover-projector-avatar":
      return (
        <FigureStage cardId={cardId}>
          {/* 2-wall isometric corner projection + cast silhouette */}
          <polygon points="36,24 140,14 140,86 36,96" fill="#1b1e22" stroke="#333333" />
          <polygon points="140,14 244,24 244,96 140,86" fill="#201d1b" stroke="#ff7a2c" strokeOpacity="0.45" />
          <circle cx="190" cy="36" r="7" fill="#ff7a2c" fillOpacity="0.3" stroke="#ff7a2c" strokeWidth="1.6" />
          <path d="M190 43 V68 M174 52 H206 M190 68 L180 84 M190 68 L200 84" stroke="#ff7a2c" strokeWidth="1.8" strokeLinecap="round" className="st-fig-pulse" />
          <text x="50" y="42" fill="#777777" fontSize="7.5" fontFamily="monospace">
            WALL A
          </text>
          <text x="150" y="34" fill="#ff7a2c" fontSize="7.5" fontFamily="monospace">
            WALL B · VRM
          </text>
        </FigureStage>
      );

    default:
      return (
        <FigureStage cardId={cardId}>
          <circle cx="140" cy="56" r="22" fill="none" stroke="#ff7a2c" strokeWidth="1.8" className="st-fig-pulse" />
        </FigureStage>
      );
  }
}
