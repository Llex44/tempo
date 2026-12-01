/**
 * A stand-in for the League client, for trying the live flow without queueing for a game.
 * It speaks the same local API Tempo reads (HTTP + WAMP WebSocket), walks through a ranked champion
 * select (bans, hovers, picks), a short "game", and the end-of-game phase, then loops.
 *
 *   node scripts/fake-lcu.ts <lockfile-path> [seconds-per-step]
 *
 * Start Tempo with TEMPO_LCU_LOCKFILE=<lockfile-path> to connect to it (npm run demo:live does both).
 */
import http from 'node:http';
import fs from 'node:fs';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';

const lockfile = process.argv[2];
const stepMs = Number(process.argv[3] ?? 4) * 1000;
if (!lockfile) { console.error('usage: node scripts/fake-lcu.ts <lockfile-path> [seconds-per-step]'); process.exit(1); }
const PASSWORD = 'sim-' + Math.random().toString(36).slice(2);
const AUTH = 'Basic ' + Buffer.from(`riot:${PASSWORD}`).toString('base64');

// Champion keys: the local player is mid. Blue = my team (cells 0–4), red = cells 5–9.
const K = { Ahri: 103, Lissandra: 127, Zed: 238, Darius: 122, LeeSin: 64, Jinx: 222, Thresh: 412, Malphite: 54, Vi: 254, Caitlyn: 51, Lux: 99, Yasuo: 157, Katarina: 55, Sylas: 517, Blitzcrank: 53, Draven: 119, Yone: 777, Leblanc: 7, Samira: 360, Nautilus: 111, Shaco: 35 };
const POS = ['top', 'jungle', 'middle', 'bottom', 'utility'];
const ME = 2;

let phase = 'None';
let session: any = null;
const sockets = new Set<WebSocket>();
const subs = new Map<WebSocket, Set<string>>();

function push(name: string, uri: string, data: unknown, eventType = 'Update') {
  const frame = JSON.stringify([8, name, { uri, eventType, data }]);
  for (const ws of sockets) if (subs.get(ws)?.has(name)) ws.send(frame);
}
function setPhase(p: string) { phase = p; console.log(`[sim] phase → ${p}`); push('OnJsonApiEvent_lol-gameflow_v1_gameflow-phase', '/lol-gameflow/v1/gameflow-phase', p); }
function setSession(s: any, note: string) {
  session = s; console.log(`[sim] champ select: ${note}`);
  push('OnJsonApiEvent_lol-champ-select_v1_session', '/lol-champ-select/v1/session', s, s ? 'Update' : 'Delete');
}

/** Builds the session JSON from a compact description of what has happened so far. */
function makeSession(o: { allyBans: number[]; enemyBans: number[]; picks: Record<number, number>; hovers: Record<number, number>; acting: number | null; type: 'ban' | 'pick'; timerPhase: string; left: number }) {
  const member = (cellId: number, ally: boolean) => ({
    cellId, championId: o.picks[cellId] ?? 0, championPickIntent: ally ? o.hovers[cellId] ?? 0 : 0,
    assignedPosition: ally ? POS[cellId] : '', team: ally ? 1 : 2,
    // Identity fields the real client sends. Tempo must drop these (ranked anonymity).
    summonerId: 1000 + cellId, puuid: `hidden-${cellId}`, gameName: ally && cellId !== ME ? '' : 'Hidden', nameVisibilityType: 'HIDDEN',
  });
  let id = 1;
  const banActions = [0, 1, 2, 3, 4].flatMap((i) => [
    { id: id++, actorCellId: i, championId: o.allyBans[i] ?? 0, completed: o.allyBans[i] != null, isAllyAction: true, isInProgress: o.type === 'ban' && o.allyBans[i] == null, type: 'ban' },
    { id: id++, actorCellId: 5 + i, championId: o.enemyBans[i] ?? 0, completed: o.enemyBans[i] != null, isAllyAction: false, isInProgress: o.type === 'ban' && o.enemyBans[i] == null, type: 'ban' },
  ]);
  const order = [0, 5, 6, 1, 2, 7, 8, 3, 4, 9];
  const pickActions = order.map((cell) => [{
    id: id++, actorCellId: cell, championId: o.picks[cell] ?? (cell < 5 ? o.hovers[cell] ?? 0 : 0), completed: o.picks[cell] != null,
    isAllyAction: cell < 5, isInProgress: o.type === 'pick' && o.acting === cell, type: 'pick',
  }]);
  return {
    localPlayerCellId: ME, isSpectating: false, benchEnabled: false,
    myTeam: [0, 1, 2, 3, 4].map((c) => member(c, true)), theirTeam: [5, 6, 7, 8, 9].map((c) => member(c, false)),
    actions: [banActions, ...pickActions],
    bans: { myTeamBans: o.allyBans, theirTeamBans: o.enemyBans, numBans: 10 },
    timer: { phase: o.timerPhase, adjustedTimeLeftInPhase: o.left, totalTimeInPhase: 30000, isInfinite: false },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function scenario() {
  for (;;) {
    setPhase('None'); await sleep(stepMs);
    setPhase('Lobby'); await sleep(stepMs / 2);
    setPhase('Matchmaking'); await sleep(stepMs / 2);
    setPhase('ReadyCheck'); await sleep(stepMs / 2);
    setPhase('ChampSelect');
    const hovers: Record<number, number> = { 0: K.Darius, 3: K.Jinx };
    const picks: Record<number, number> = {};
    const base = { allyBans: [] as number[], enemyBans: [] as number[], picks, hovers, acting: null as number | null, type: 'ban' as 'ban' | 'pick', timerPhase: 'BAN_PICK', left: 27000 };
    setSession(makeSession({ ...base, timerPhase: 'PLANNING', acting: null }), 'planning, teammates declare intent');
    await sleep(stepMs);
    hovers[ME] = K.Ahri;
    setSession(makeSession({ ...base }), 'ban phase, you are hovering Ahri');
    await sleep(stepMs * 1.5);
    base.allyBans = [K.Yasuo, K.Shaco, K.Katarina, K.Draven, K.Blitzcrank]; base.enemyBans = [K.Yone, K.Leblanc, K.Samira, K.Nautilus, K.Sylas];
    base.type = 'pick';
    const steps: Array<[number, number, string]> = [
      [0, K.Darius, 'your top locks Darius'], [5, K.Malphite, 'enemy picks Malphite'], [6, K.Zed, 'enemy picks Zed (your lane)'],
      [1, K.LeeSin, 'your jungler locks Lee Sin'],
    ];
    for (const [cell, champ, note] of steps) { base.acting = cell; picks[cell] = champ; setSession(makeSession({ ...base }), note); await sleep(stepMs); }
    base.acting = ME;
    setSession(makeSession({ ...base }), 'your turn, still hovering Ahri'); await sleep(stepMs * 1.5);
    hovers[ME] = K.Lissandra;
    setSession(makeSession({ ...base }), 'you switch the hover to Lissandra'); await sleep(stepMs * 2);
    picks[ME] = K.Lissandra;
    setSession(makeSession({ ...base, acting: 7 }), 'you lock Lissandra'); await sleep(stepMs);
    for (const [cell, champ, note] of [[7, K.Vi, 'enemy picks Vi'], [8, K.Caitlyn, 'enemy picks Caitlyn'], [3, K.Jinx, 'your bot locks Jinx'], [4, K.Thresh, 'your support locks Thresh'], [9, K.Lux, 'enemy picks Lux']] as Array<[number, number, string]>) {
      base.acting = cell; picks[cell] = champ; setSession(makeSession({ ...base }), note); await sleep(stepMs * 0.75);
    }
    setSession(makeSession({ ...base, acting: null, timerPhase: 'FINALIZATION', left: 20000 }), 'finalization'); await sleep(stepMs * 2);
    setSession(null, 'closed');
    setPhase('GameStart'); await sleep(stepMs);
    setPhase('InProgress'); await sleep(stepMs * 4);
    setPhase('WaitingForStats'); await sleep(stepMs / 2);
    setPhase('EndOfGame'); await sleep(stepMs * 3);
  }
}

const json = (res: http.ServerResponse, code: number, body: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const server = http.createServer((req, res) => {
  if (req.headers.authorization !== AUTH) return json(res, 401, { message: 'unauthorized' });
  if (req.method !== 'GET') { console.log(`[sim] !! non-GET request ${req.method} ${req.url}`); return json(res, 405, { message: 'the simulator is read-only, and Tempo should be too' }); }
  const url = (req.url ?? '').split('?')[0];
  if (url === '/lol-summoner/v1/current-summoner') return json(res, 200, { puuid: 'demo-player', gameName: 'Practice', tagLine: 'SIM', profileIconId: 29, summonerLevel: 187 });
  if (url === '/riotclient/region-locale') return json(res, 200, { region: 'NA', locale: 'en_US', webRegion: 'na' });
  if (url === '/lol-gameflow/v1/gameflow-phase') return json(res, 200, phase);
  if (url === '/lol-gameflow/v1/session') return json(res, 200, { phase, gameData: { gameId: 4242424242, queue: { id: 420, type: 'RANKED_SOLO_5x5' } } });
  if (url === '/lol-champ-select/v1/session') return session ? json(res, 200, session) : json(res, 404, { message: 'No active delegate' });
  if (url === '/lol-champion-mastery/v1/local-player/champion-mastery') return json(res, 200, [{ championId: K.Ahri, championLevel: 7, championPoints: 148000 }, { championId: K.Lissandra, championLevel: 5, championPoints: 41000 }]);
  if (url === '/lol-ranked/v1/current-ranked-stats') return json(res, 200, { queueMap: { RANKED_SOLO_5x5: { tier: 'GOLD', division: 'II', leaguePoints: 54, wins: 61, losses: 57 } } });
  if (url.startsWith('/lol-match-history/v1/products/lol/')) return json(res, 200, { games: { games: [] } });
  return json(res, 404, { message: 'not simulated' });
});
const wss = new WebSocketServer({ server, handleProtocols: (protocols) => (protocols.has('wamp') ? 'wamp' : false) });
wss.on('connection', (ws, req) => {
  if (req.headers.authorization !== AUTH) { ws.close(); return; }
  sockets.add(ws); subs.set(ws, new Set());
  ws.on('message', (raw) => { try { const [op, name] = JSON.parse(String(raw)); if (op === 5) subs.get(ws)!.add(name); else if (op === 6) subs.get(ws)!.delete(name); } catch { /* ignore */ } });
  ws.on('close', () => { sockets.delete(ws); subs.delete(ws); });
});
server.listen(0, '127.0.0.1', () => {
  const port = (server.address() as { port: number }).port;
  fs.writeFileSync(lockfile, `LeagueClient:${process.pid}:${port}:${PASSWORD}:http`);
  console.log(`[sim] fake League client on port ${port}, lockfile ${lockfile}`);
  void scenario();
});
const stop = () => { try { fs.unlinkSync(lockfile); } catch { /* gone */ } process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
