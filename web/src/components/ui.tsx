import { useMemo, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { ROLES, ROLE_LABEL } from '@shared/types.ts';
import type { Grade, Role, Tone } from '@shared/types.ts';
import { useStore } from '../store.tsx';
import type { ChampLite } from '../api.ts';

export const fmtTime = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export const fmtDuration = (sec: number) => `${Math.floor(sec / 60)}m ${String(Math.round(sec % 60)).padStart(2, '0')}s`;
export const fmtAgo = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 60) return `${Math.max(1, m)}m ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)}h ago`;
  const d = Math.round(m / 1440);
  return d < 14 ? `${d}d ago` : new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
export const fmtNum = (v: number, unit = '') => {
  const abs = Math.abs(v);
  const s = abs >= 10000 ? `${(v / 1000).toFixed(1)}k` : abs >= 100 || Number.isInteger(v) ? String(Math.round(v)) : abs >= 10 ? v.toFixed(1) : v.toFixed(2).replace(/0$/, '');
  return `${s}${unit}`;
};
export const pct = (v: number, d = 0) => `${(v * 100).toFixed(d)}%`;
/** Sets the accent colour of a banner or insight marker. */
export const tone = (color: string) => ({ ['--tone' as string]: color }) as CSSProperties;

export function ChampIcon({ id, size = 40, round = false, title }: { id: number | null | undefined; size?: number; round?: boolean; title?: string }) {
  const { champ } = useStore();
  const c = champ(id);
  if (!c) return <span className={`ci empty-slot${round ? ' round' : ''}`} style={{ width: size, height: size }} aria-hidden>+</span>;
  return <span className={`ci${round ? ' round' : ''}`} style={{ width: size, height: size }} title={title ?? c.name}><img src={c.icon} alt={c.name} loading="lazy" /></span>;
}

export function GradeBadge({ grade, size }: { grade: Grade | null; size?: 'sm' | 'lg' }) {
  return <span className={`grade ${grade ?? ''} ${size ?? ''}`} aria-label={grade ? `Grade ${grade}` : 'No grade'}>{grade ?? '·'}</span>;
}

export function Chip({ tone, children }: { tone?: Tone | 'bad' | 'accent'; children: ReactNode }) {
  return <span className={`chip ${tone && tone !== 'neutral' ? tone : ''}`}>{children}</span>;
}

export function Note({ tone, children }: { tone: Tone | 'bad'; children: ReactNode }) {
  return <div className={`note ${tone}`}><span>{children}</span></div>;
}

export function RoleSeg({ value, onChange, allowNone }: { value: Role | null; onChange: (r: Role) => void; allowNone?: boolean }) {
  return (
    <div className="seg" role="tablist" aria-label="Role">
      {ROLES.map((r) => <button key={r} role="tab" aria-selected={value === r} className={value === r ? 'on' : ''} onClick={() => onChange(r)}>{ROLE_LABEL[r]}</button>)}
      {allowNone ? null : null}
    </div>
  );
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  return <div className="empty"><div className="row" style={{ justifyContent: 'center' }}><span className="spin" /> {label}</div></div>;
}

export function ErrorBox({ message, retry }: { message: string; retry?: () => void }) {
  return <div className="empty"><h3>Something went wrong</h3><p>{message}</p>{retry ? <p style={{ marginTop: 12 }}><button className="btn sm" onClick={retry}>Try again</button></p> : null}</div>;
}

/** Searchable champion grid in a dialog. */
export function ChampionPicker({ onPick, onClose, disabled, role, title }: { onPick: (c: ChampLite | null) => void; onClose: () => void; disabled?: Set<number>; role?: Role | null; title: string }) {
  const { data } = useStore();
  const [q, setQ] = useState('');
  const [onlyRole, setOnlyRole] = useState(!!role);
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase().replace(/[^a-z]/g, '');
    return (data?.champions ?? []).filter((c) => {
      if (needle) return c.name.toLowerCase().replace(/[^a-z]/g, '').includes(needle);
      return !onlyRole || !role || c.roles.includes(role);
    });
  }, [data, q, onlyRole, role]);
  return (
    <div className="overlay" onClick={onClose} onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <div className="modal" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="row"><h2>{title}</h2><span className="spacer" /><button className="btn ghost sm" onClick={() => onPick(null)}>Clear slot</button><button className="btn ghost sm" onClick={onClose}>Close</button></div>
          <div className="row">
            <input className="input" autoFocus placeholder="Search champions" value={q} onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && list.length) { const first = list.find((c) => !disabled?.has(c.key)); if (first) onPick(first); } }} />
            {role ? <label className="row small muted" style={{ whiteSpace: 'nowrap' }}><input type="checkbox" checked={onlyRole} onChange={(e) => setOnlyRole(e.target.checked)} /> {ROLE_LABEL[role]} only</label> : null}
          </div>
        </div>
        <div className="champ-grid">
          {list.map((c) => (
            <button key={c.key} disabled={disabled?.has(c.key)} onClick={() => onPick(c)}>
              <span className="ci" style={{ width: 48, height: 48 }}><img src={c.icon} alt="" loading="lazy" /></span>
              <span className="clip" style={{ maxWidth: 70 }}>{c.name}</span>
            </button>
          ))}
          {!list.length ? <div className="muted" style={{ gridColumn: '1 / -1', padding: 20, textAlign: 'center' }}>No champion matches "{q}".</div> : null}
        </div>
      </div>
    </div>
  );
}
