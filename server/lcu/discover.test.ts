import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverLcu, findClientInProcessList, parseLockfile, parseProcessArgs } from './discover.ts';

test('parseLockfile reads name:pid:port:password:protocol', () => {
  assert.deepEqual(parseLockfile('LeagueClient:12345:54321:AbC-dEf_123:https'), {
    port: 54321, password: 'AbC-dEf_123', protocol: 'https', pid: 12345,
  });
  assert.deepEqual(parseLockfile('LeagueClient:1:8080:pw:http\n'), { port: 8080, password: 'pw', protocol: 'http', pid: 1 });
});

test('parseLockfile rejects malformed input', () => {
  assert.equal(parseLockfile(''), null);
  assert.equal(parseLockfile('LeagueClient:123:notaport:pw:https'), null);
  assert.equal(parseLockfile('LeagueClient:123:99999:pw:https'), null);
  assert.equal(parseLockfile('LeagueClient:123:5000::https'), null);
  assert.equal(parseLockfile('LeagueClient:123:5000:pw:ftp'), null);
  assert.equal(parseLockfile(undefined as any), null);
});

test('parseProcessArgs handles macOS ps output', () => {
  const line = '/Applications/League of Legends.app/Contents/LoL/League of Legends.app/Contents/MacOS/LeagueClientUx '
    + '--riotclient-auth-token=zzz --riotclient-app-port=50000 --no-rads --disable-self-update --region=NA --locale=en_US '
    + '--remoting-auth-token=Xy_Z-123abc --respawn-command=LeagueClient --app-port=61234 '
    + '--install-directory=/Applications/League of Legends.app/Contents/LoL --app-name=LeagueClient --ux-name=LeagueClientUx';
  assert.deepEqual(parseProcessArgs(line), {
    port: 61234, password: 'Xy_Z-123abc', installDir: '/Applications/League of Legends.app/Contents/LoL',
  });
});

test('parseProcessArgs handles quoted Windows command lines', () => {
  const line = '"C:/Riot Games/League of Legends/LeagueClientUx.exe" "--riotclient-auth-token=abc" "--riotclient-app-port=50000" '
    + '"--remoting-auth-token=TOKEN_1" "--app-port=50123" "--install-directory=C:\\Riot Games\\League of Legends" "--app-name=LeagueClient"';
  assert.deepEqual(parseProcessArgs(line), { port: 50123, password: 'TOKEN_1', installDir: 'C:\\Riot Games\\League of Legends' });
});

test('parseProcessArgs: install dir as the last argument, and nothing found', () => {
  assert.equal(parseProcessArgs('LeagueClientUx --app-port=1 --install-directory=/opt/lol dir').installDir, '/opt/lol dir');
  assert.deepEqual(parseProcessArgs('bash -l'), { port: null, password: null, installDir: null });
});

test('findClientInProcessList picks the LeagueClientUx process with credentials', () => {
  const listing = [
    '/usr/sbin/syslogd',
    '/Applications/League of Legends.app/.../LeagueClientUxHelper (Renderer) --type=renderer',
    '/Applications/League of Legends.app/.../LeagueClientUx --remoting-auth-token=tok --app-port=5555',
  ].join('\n');
  assert.deepEqual(findClientInProcessList(listing), { port: 5555, password: 'tok', installDir: null });
  assert.equal(findClientInProcessList('/usr/sbin/syslogd\n'), null);
});

test('discoverLcu reads an override lockfile and returns null when absent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lcu-'));
  const file = path.join(dir, 'lockfile');
  fs.writeFileSync(file, `LeagueClient:${process.pid}:4321:secret:https`);
  assert.deepEqual(await discoverLcu({ lockfilePath: file, platform: 'linux', skipProcess: true }), { port: 4321, password: 'secret', protocol: 'https' });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(await discoverLcu({ lockfilePath: file, platform: 'linux', skipProcess: true }), null);
});
