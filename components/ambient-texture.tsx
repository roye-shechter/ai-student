/**
 * Atmospheric backdrop for the "AI Platform" identity: a deep navy canvas
 * lit by one warm amber glow, sitting behind every page instead of only a
 * marketing hero.
 *
 * This went through several brain-shaped revisions (a procedural outline,
 * then lucide's actual Brain icon, then a dense glowing-fiber treatment
 * clipped to it) chasing a Dribbble reference of a photoreal glowing
 * brain — none of it landed. The direction that was actually wanted: a
 * few long, gently curved lines sweeping the full page, each with an
 * occasional bright pulse of light traveling its length — closer to the
 * flowing-signal look of Stripe/Linear-style marketing pages than
 * anything anatomical. No brain geometry left in this file at all now.
 *
 * Each curve is drawn twice: a faint static line (the line itself, always
 * there) and a brighter overlay with a short dash animated across the
 * full path via stroke-dashoffset — the same technique as `.ambient-
 * signal` below, just with a long travel distance and an even longer gap,
 * so the bright segment sweeps the line once per cycle and then the line
 * sits quiet for several seconds before the next pass ("ברק מידי פעם",
 * not a constant chase light). Pure CSS animation, no client JS, no new
 * dependency — still a server component, still costs nothing at runtime.
 *
 * The three glow blur() radii below were trimmed down (was 110/60/55px) —
 * large stacked CSS blurs are GPU/memory-heavy on iOS Safari specifically,
 * a documented WebKit crash class (bugs.webkit.org/show_bug.cgi?id=231607)
 * that gets worse the more blurred layers are on screen at once — this
 * renders on every page, under every .glass-panel's own backdrop-filter on
 * top, so it's the single biggest lever here. See globals.css for the
 * matching `pointer: coarse` rule that stops the continuous SVG animations
 * below on touch devices (same mechanism as prefers-reduced-motion).
 */

type FlowLine = { d: string; dash: number; gap: number; duration: number; delay: number }

// Three long sweeps across the full 1600x1000 canvas, each a single gentle
// bend rather than a wiggly line — hand-authored, not procedural, since
// there are only three of them and each one's shape matters.
// dash/gap/duration are tuned (against each path's real getTotalLength())
// so the bright pulse crosses the whole line in ~1-1.3s — a quick flash —
// then the line sits quiet for ~10-14s before the next one.
const FLOW_LINES: FlowLine[] = [
  { d: 'M -80,680 C 480,120 1080,880 1680,220', dash: 42, gap: 21100, duration: 13, delay: 0 },
  { d: 'M 1680,80 C 1000,560 560,-80 -80,640', dash: 38, gap: 22530, duration: 15, delay: 4 },
  { d: 'M 260,-60 C 20,420 820,560 540,1060', dash: 34, gap: 14120, duration: 11, delay: 7.5 },
]

// prettier-ignore
const RISING_STREAKS = [
  { x: 387.3, y: 399.7, rise: 150, d: 7.29, dl: 5.56, o: 0.59 }, { x: 358.8, y: 420, rise: 146, d: 6.42, dl: 3.28, o: 0.49 },
  { x: 427.5, y: 389.9, rise: 128, d: 5.47, dl: 3.53, o: 0.43 }, { x: 459.2, y: 409.3, rise: 158, d: 6.4, dl: 0.94, o: 0.35 },
  { x: 344.5, y: 444.9, rise: 108, d: 7.79, dl: 3.01, o: 0.5 }, { x: 329.6, y: 434, rise: 106, d: 6.19, dl: 1.61, o: 0.56 },
] as const

export function AmbientTexture() {
  return (
    <div aria-hidden="true" className="fixed inset-0 z-0 overflow-hidden pointer-events-none select-none">
      {/* Base vignette: cool navy corners framing the canvas */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_140%_90%_at_50%_-20%,rgba(20,26,38,0.9),transparent_65%),radial-gradient(ellipse_100%_70%_at_50%_115%,rgba(0,0,0,0.55),transparent_60%)]" />

      {/* A small dim, cool-toned "moon" off to one side — a quiet depth
          cue so the canvas doesn't read as one flat plane. */}
      <div
        className="absolute left-[8%] top-[9%] h-[150px] w-[150px] rounded-full opacity-[0.3] blur-[40px]"
        style={{ background: "radial-gradient(circle, rgba(64,76,102,0.55), transparent 70%)" }}
      />

      {/* The glow: a soft amber light source — the visual anchor that
          keeps a dark page from reading as flat or empty. */}
      <div
        className="absolute left-1/2 top-[-18%] h-[560px] w-[900px] -translate-x-1/2 rounded-full opacity-[0.35] blur-[80px]"
        style={{
          background: "radial-gradient(ellipse 60% 55% at 50% 50%, #ff8a3d, #e0561a 45%, transparent 75%)",
        }}
      />
      <div
        className="absolute left-1/2 top-[-6%] h-[220px] w-[420px] -translate-x-1/2 rounded-full opacity-[0.4] blur-[45px]"
        style={{
          background: "radial-gradient(ellipse 60% 55% at 50% 50%, #ffb066, transparent 70%)",
        }}
      />

      {/* Faint dot-grid — a data/instrument-panel cue used at very low
          opacity so it reads as texture, not pattern. */}
      <div
        className="absolute inset-0 opacity-[0.5]"
        style={{
          backgroundImage: "radial-gradient(circle, rgba(255,176,102,0.14) 1px, transparent 1px)",
          backgroundSize: "34px 34px",
          maskImage: "radial-gradient(ellipse 70% 55% at 50% 0%, black, transparent 70%)",
          WebkitMaskImage: "radial-gradient(ellipse 70% 55% at 50% 0%, black, transparent 70%)",
        }}
      />

      {/* The three flowing lines — full-bleed, corner to corner, each with
          a faint static base and a brighter traveling pulse on top. */}
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        {FLOW_LINES.map((line, i) => (
          <path key={`base${i}`} d={line.d} fill="none" stroke="#ffb066" strokeWidth={1} strokeOpacity={0.16} strokeLinecap="round" />
        ))}
        {FLOW_LINES.map((line, i) => (
          <path
            key={`pulse${i}`}
            className="ambient-flow-pulse"
            d={line.d}
            fill="none"
            stroke="#fff3dc"
            strokeWidth={2}
            strokeLinecap="round"
            strokeDasharray={`${line.dash} ${line.gap}`}
            style={
              {
                animationDuration: `${line.duration}s`,
                animationDelay: `${line.delay}s`,
                '--flow-cycle': `${-(line.dash + line.gap)}`,
              } as React.CSSProperties
            }
          />
        ))}
      </svg>

      <svg
        className="absolute left-1/2 top-[-18%] h-[560px] w-[900px] -translate-x-1/2 overflow-visible"
        viewBox="0 0 900 560"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="ambient-streak-fade" x1="0" y1="1" x2="0" y2="0">
            <stop offset="0%" stopColor="#ffb066" stopOpacity={0} />
            <stop offset="35%" stopColor="#ffb066" stopOpacity={1} />
            <stop offset="100%" stopColor="#ffb066" stopOpacity={0} />
          </linearGradient>
        </defs>

        <g>
          {RISING_STREAKS.map((s, i) => (
            <line
              key={i}
              className="ambient-streak"
              x1={s.x}
              y1={s.y}
              x2={s.x}
              y2={s.y - 46}
              stroke="url(#ambient-streak-fade)"
              strokeWidth={1.2}
              strokeLinecap="round"
              style={
                {
                  animationDuration: `${s.d}s`,
                  animationDelay: `${s.dl}s`,
                  "--ambient-rise": `-${s.rise}px`,
                  "--ambient-streak-o": s.o,
                } as React.CSSProperties
              }
            />
          ))}
        </g>
      </svg>

      <div
        className="absolute inset-0 opacity-[0.04] mix-blend-overlay"
        style={{
          backgroundImage:
            "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")",
        }}
      />
    </div>
  )
}
