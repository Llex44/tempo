
/** Area chart of a signed series around zero (gold difference per minute), with optional markers. */
export function DiffChart({ points, markers = [], height = 190, label }: { points: Array<{ x: number; y: number }>; markers?: Array<{ x: number; tone: 'good' | 'bad' | 'neutral'; title: string }>; height?: number; label: string }) {
  const W = 760; const H = height; const pad = { l: 44, r: 10, t: 12, b: 22 };
  if (points.length < 2) return <div className="muted small">Not enough timeline data for a chart.</div>;
  const maxX = points[points.length - 1].x;
  const maxAbs = Math.max(1000, ...points.map((p) => Math.abs(p.y)));
  const nice = Math.ceil(maxAbs / 1000) * 1000;
  const sx = (x: number) => pad.l + (x / maxX) * (W - pad.l - pad.r);
  const sy = (y: number) => pad.t + (1 - (y + nice) / (2 * nice)) * (H - pad.t - pad.b);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ');
  const area = `${line} L${sx(maxX)},${sy(0)} L${sx(0)},${sy(0)} Z`;
  const zero = sy(0);
  const ticks = [nice, nice / 2, 0, -nice / 2, -nice];
  const xt: number[] = []; for (let m = 0; m <= maxX; m += maxX > 30 ? 10 : 5) xt.push(m);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={label} style={{ display: 'block' }}>
      <defs>
        <clipPath id="above"><rect x="0" y="0" width={W} height={zero} /></clipPath>
        <clipPath id="below"><rect x="0" y={zero} width={W} height={H - zero} /></clipPath>
      </defs>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={pad.l} x2={W - pad.r} y1={sy(t)} y2={sy(t)} stroke={t === 0 ? 'var(--border-strong)' : 'var(--border)'} strokeDasharray={t === 0 ? '' : '2 4'} />
          <text x={pad.l - 8} y={sy(t) + 4} textAnchor="end" fontSize="11" fill="var(--faint)">{t > 0 ? '+' : ''}{t === 0 ? '0' : `${(t / 1000).toFixed(Math.abs(t) % 1000 ? 1 : 0)}k`}</text>
        </g>
      ))}
      {xt.map((m) => <text key={m} x={sx(m)} y={H - 6} textAnchor="middle" fontSize="11" fill="var(--faint)">{m}m</text>)}
      <path d={area} fill="var(--good)" opacity="0.18" clipPath="url(#above)" />
      <path d={area} fill="var(--bad)" opacity="0.18" clipPath="url(#below)" />
      <path d={line} fill="none" stroke="var(--good)" strokeWidth="2" clipPath="url(#above)" />
      <path d={line} fill="none" stroke="var(--bad)" strokeWidth="2" clipPath="url(#below)" />
      {markers.map((m, i) => (
        <g key={i}>
          <line x1={sx(m.x)} x2={sx(m.x)} y1={pad.t} y2={H - pad.b} stroke={m.tone === 'good' ? 'var(--good)' : m.tone === 'bad' ? 'var(--bad)' : 'var(--faint)'} opacity="0.35" />
          <circle cx={sx(m.x)} cy={pad.t + 2} r="3.5" fill={m.tone === 'good' ? 'var(--good)' : m.tone === 'bad' ? 'var(--bad)' : 'var(--faint)'}><title>{m.title}</title></circle>
        </g>
      ))}
    </svg>
  );
}

/** Line chart of a 0–100 series with win/loss dots. Oldest on the left. */
export function ScoreChart({ points, height = 170, label }: { points: Array<{ y: number; win: boolean; title: string }>; height?: number; label: string }) {
  const W = 760; const H = height; const pad = { l: 30, r: 12, t: 12, b: 14 };
  if (points.length < 2) return <div className="muted small">Play a few more games to see a trend.</div>;
  const sx = (i: number) => pad.l + (i / (points.length - 1)) * (W - pad.l - pad.r);
  const sy = (y: number) => pad.t + (1 - y / 100) * (H - pad.t - pad.b);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ');
  // 5-game moving average shows the direction without the noise.
  const avg = points.map((_, i) => { const w = points.slice(Math.max(0, i - 4), i + 1); return w.reduce((s, p) => s + p.y, 0) / w.length; });
  const avgLine = avg.map((y, i) => `${i ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(y).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={label} style={{ display: 'block' }}>
      {[25, 50, 75].map((t) => (
        <g key={t}>
          <line x1={pad.l} x2={W - pad.r} y1={sy(t)} y2={sy(t)} stroke="var(--border)" strokeDasharray="2 4" />
          <text x={pad.l - 8} y={sy(t) + 4} textAnchor="end" fontSize="11" fill="var(--faint)">{t}</text>
        </g>
      ))}
      <path d={line} fill="none" stroke="var(--border-strong)" strokeWidth="1.5" />
      <path d={avgLine} fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round" />
      {points.map((p, i) => <circle key={i} cx={sx(i)} cy={sy(p.y)} r="4" fill={p.win ? 'var(--good)' : 'var(--bad)'} stroke="var(--surface)" strokeWidth="1.5"><title>{p.title}</title></circle>)}
    </svg>
  );
}

export function Spark({ values, good = true }: { values: number[]; good?: boolean }) {
  if (values.length < 2) return null;
  const W = 90; const H = 26; const min = Math.min(...values); const max = Math.max(...values); const span = max - min || 1;
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${((i / (values.length - 1)) * W).toFixed(1)},${(H - 3 - ((v - min) / span) * (H - 6)).toFixed(1)}`).join(' ');
  return <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden><path d={d} fill="none" stroke={good ? 'var(--good)' : 'var(--warn-fill)'} strokeWidth="1.8" strokeLinecap="round" /></svg>;
}
