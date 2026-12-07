/**
 * Atmospheric backdrop for the "AI Platform" identity: a deep navy canvas
 * lit by one warm amber glow, sitting behind every page instead of only a
 * marketing hero.
 *
 * This went through several brain-shaped revisions chasing a Dribbble
 * reference, then a flowing-lines version with a traveling light pulse on
 * each curve ("ברק מידי פעם") — both since rejected, the second one for
 * being distracting while reading. The lines themselves stayed; what's
 * gone is all motion on them. Each is a single static stroke with a
 * linear gradient fading in from nothing, brightening toward the middle,
 * and fading back out — a quiet brush-stroke quality instead of a glowing
 * dash or a chase light. Nothing in this file animates on a loop anymore;
 * the only motion is a standard CSS transition if something here changes,
 * never a `@keyframes` running on a timer competing for attention while
 * someone reads the actual page.
 *
 * The three glow blur() radii below were trimmed down (was 110/60/55px) —
 * large stacked CSS blurs are GPU/memory-heavy on iOS Safari specifically,
 * a documented WebKit crash class (bugs.webkit.org/show_bug.cgi?id=231607)
 * that gets worse the more blurred layers are on screen at once — this
 * renders on every page, under every .glass-panel's own backdrop-filter on
 * top, so it's the single biggest lever here.
 */

type FlowLine = { id: string; d: string; x1: number; y1: number; x2: number; y2: number }

// Three long sweeps across the full 1600x1000 canvas, each a single gentle
// bend rather than a wiggly line — hand-authored, not procedural, since
// there are only three of them and each one's shape matters. x1/y1/x2/y2
// are each curve's own start/end points, used only to orient its gradient
// along the same direction the line actually travels.
const FLOW_LINES: FlowLine[] = [
  { id: 'a', d: 'M -80,680 C 480,120 1080,880 1680,220', x1: -80, y1: 680, x2: 1680, y2: 220 },
  { id: 'b', d: 'M 1680,80 C 1000,560 560,-80 -80,640', x1: 1680, y1: 80, x2: -80, y2: 640 },
  { id: 'c', d: 'M 260,-60 C 20,420 820,560 540,1060', x1: 260, y1: -60, x2: 540, y2: 1060 },
]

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

      {/* The three lines — full-bleed, corner to corner, entirely static:
          a brush-stroke gradient that fades in, brightens toward the
          middle, and fades back out, nothing animated. */}
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          {FLOW_LINES.map((line) => (
            <linearGradient key={line.id} id={`ambient-flow-${line.id}`} gradientUnits="userSpaceOnUse" x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2}>
              <stop offset="0%" stopColor="#ffb066" stopOpacity={0} />
              <stop offset="20%" stopColor="#ffb066" stopOpacity={0.3} />
              <stop offset="50%" stopColor="#fff3dc" stopOpacity={0.4} />
              <stop offset="80%" stopColor="#ffb066" stopOpacity={0.3} />
              <stop offset="100%" stopColor="#ffb066" stopOpacity={0} />
            </linearGradient>
          ))}
        </defs>
        {FLOW_LINES.map((line) => (
          <path key={line.id} d={line.d} fill="none" stroke={`url(#ambient-flow-${line.id})`} strokeWidth={1.3} strokeLinecap="round" />
        ))}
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
