import { useEffect, useState } from 'react';
import { api, useApi } from '../api.ts';
import type { PublicSettings } from '../api.ts';
import { useStore } from '../store.tsx';
import { Chip, Loading, Note } from '../components/ui.tsx';

const PLATFORMS: Array<[string, string]> = [['na1', 'North America'], ['euw1', 'Europe West'], ['eun1', 'Europe Nordic & East'], ['kr', 'Korea'], ['br1', 'Brazil'], ['la1', 'Latin America North'], ['la2', 'Latin America South'], ['oc1', 'Oceania'], ['tr1', 'Türkiye'], ['ru', 'Russia'], ['jp1', 'Japan'], ['me1', 'Middle East'], ['sg2', 'Southeast Asia'], ['tw2', 'Taiwan'], ['vn2', 'Vietnam']];

export function SettingsPage() {
  const { status, refreshStatus } = useStore();
  const { data, setData } = useApi<PublicSettings>('/settings');
  const [riotId, setRiotId] = useState(''); const [platform, setPlatform] = useState(''); const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { if (data) { setRiotId(data.riotId); setPlatform(data.platform); } }, [data]);
  if (!data || !status) return <Loading />;

  const save = async (patch: Record<string, unknown>, done: string) => {
    setBusy(true); setMsg(null);
    try { const r = await api<{ settings: PublicSettings }>('/settings', { body: patch }); setData(r.settings); setMsg(done); refreshStatus(); }
    catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
  const keyChip = status.riotKey === 'ok' ? <Chip tone="good">Key working</Chip> : status.riotKey === 'invalid' ? <Chip tone="bad">Key rejected or expired</Chip> : status.riotKey === 'unreachable' ? <Chip tone="warn">Riot API unreachable</Chip> : <Chip>No key</Chip>;

  return (
    <>
      <div className="page-head"><div><h1>Settings</h1><p>Everything stays on this computer. Tempo talks only to Riot's services and your local League client.</p></div></div>
      {msg ? <div className="banner"><span>{msg}</span></div> : null}
      <div className="grid cols-2">
        <div className="card stack" style={{ gap: 16 }}>
          <div className="card-head" style={{ marginBottom: 0 }}><h2>Your account</h2>{status.client.connected ? <Chip tone="good">League client connected</Chip> : <Chip>Client not running</Chip>}</div>
          {status.identity ? <Note tone="good">Signed in as <strong>{status.identity.gameName}#{status.identity.tagLine}</strong> on {status.identity.platform.toUpperCase()}.</Note> : <Note tone="warn">No player yet. Open the League client and Tempo picks up your account by itself, or enter your Riot ID below (needs an API key).</Note>}
          <div className="field">
            <label htmlFor="riotId">Riot ID</label>
            <input id="riotId" className="input" placeholder="Name#TAG" value={riotId} onChange={(e) => setRiotId(e.target.value)} />
            <span className="hint">Only needed when the League client is closed.</span>
          </div>
          <div className="field">
            <label htmlFor="platform">Server</label>
            <select id="platform" className="input" value={platform} onChange={(e) => setPlatform(e.target.value)}>
              <option value="">Choose a server</option>
              {PLATFORMS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </div>
          <div><button className="btn primary" disabled={busy} onClick={() => save({ riotId, platform }, 'Account saved.')}>Save account</button></div>
        </div>

        <div className="card stack" style={{ gap: 16 }}>
          <div className="card-head" style={{ marginBottom: 0 }}><h2>Riot API key</h2>{keyChip}</div>
          <p className="muted">Optional, and worth it. With a key Tempo gets richer post-game data (lane stats at 10 minutes, solo kills, plates) and samples current-patch games around your rank for win rates, matchups and builds. Without one, it uses the League client's own match history.</p>
          <div className="field">
            <label htmlFor="riotKey">API key {data.hasRiotKey ? <span className="faint small num">· current: {data.riotApiKey}</span> : null}</label>
            <input id="riotKey" className="input" type="password" autoComplete="off" placeholder="RGAPI-…" value={key} onChange={(e) => setKey(e.target.value)} />
            <span className="hint">Get one at <a href="https://developer.riotgames.com" target="_blank" rel="noreferrer">developer.riotgames.com</a>. A development key expires every 24 hours; registering a personal product there gives you one that does not.</span>
          </div>
          <div className="row">
            <button className="btn primary" disabled={busy || !key.trim()} onClick={() => save({ riotApiKey: key }, 'Key saved and checked.').then(() => setKey(''))}>Save key</button>
            {data.hasRiotKey ? <button className="btn ghost" disabled={busy} onClick={() => save({ riotApiKey: '' }, 'Key removed.')}>Remove</button> : null}
          </div>
          <label className="row" style={{ alignItems: 'flex-start' }}>
            <input type="checkbox" checked={data.metaCrawl} onChange={(e) => save({ metaCrawl: e.target.checked }, e.target.checked ? 'Background sampling on.' : 'Background sampling off.')} style={{ marginTop: 3 }} />
            <span><strong>Sample current-patch games in the background</strong><br /><span className="muted small">{status.meta.matches ? `${status.meta.matches.toLocaleString()} games on patch ${status.meta.patch}.` : 'Nothing sampled yet.'} {status.crawler.paused ? 'Paused while you are in champion select or a game.' : status.crawler.running ? `Sampling now (${status.crawler.ingestedThisSession} this session).` : ''} Only totals are stored, never player names.</span></span>
          </label>
        </div>

        <div className="card stack" style={{ gridColumn: '1 / -1' }}>
          <div className="card-head" style={{ marginBottom: 0 }}><h2>Fair play</h2><Chip tone="accent">Built to Riot's third-party rules</Chip></div>
          <div className="grid cols-2">
            <div className="stack">
              <div className="eyebrow">What Tempo does</div>
              <Note tone="good">Before the game: several pick and ban options with the reasoning, and a briefing for your matchup.</Note>
              <Note tone="good">After the game: a debrief from your match data, and patterns across games.</Note>
              <Note tone="good">Reads the League client only. It never clicks, picks, bans or accepts for you.</Note>
            </div>
            <div className="stack">
              <div className="eyebrow">What it will never do</div>
              <Note tone="bad">No advice during a live game. It does not read the in-game data feed at all, and the plan you see in game is frozen from champion select.</Note>
              <Note tone="bad">No revealing hidden names in ranked champion select. Tempo reads champions and positions, nothing about who the players are.</Note>
              <Note tone="bad">No enemy cooldown or jungle timers, no MMR estimates, no automation.</Note>
            </div>
          </div>
          <p className="small faint">Tempo is a personal project and is not endorsed by Riot Games. It reflects no views of Riot Games or anyone officially involved in producing or managing Riot Games properties.</p>
        </div>

        <div className="card stack" style={{ gridColumn: '1 / -1' }}>
          <h2>Data freshness</h2>
          <div className="grid cols-3">
            <div><div className="eyebrow">Game data</div><div>Patch {status.patch}</div><div className="small muted">Champions, items and runes update by themselves when a patch ships.</div></div>
            <div><div className="eyebrow">Champion knowledge</div><div>{status.profiles} of {status.champions} champions reviewed</div><div className="small muted">New or changed champions are flagged until reviewed.</div></div>
            <div><div className="eyebrow">Win rates</div><div>{status.meta.matches ? `${status.meta.matches.toLocaleString()} games, patch ${status.meta.patch}` : 'Not sampled'}</div><div className="small muted">Rebuilt from current-patch games, with the previous patch blended in early on.</div></div>
          </div>
        </div>
      </div>
    </>
  );
}
