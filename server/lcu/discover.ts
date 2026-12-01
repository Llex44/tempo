import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

/**
 * Finds the running League client's local API credentials.
 * Read-only: reads the lockfile or the process list, nothing else. Never throws; null = client not running.
 */

export interface LcuCredentials {
  port: number;
  password: string;
  protocol: 'https' | 'http';
}

export interface ProcessArgs {
  port: number | null;
  password: string | null;
  installDir: string | null;
}

export const DEFAULT_LOCKFILES: Record<string, string[]> = {
  darwin: ['/Applications/League of Legends.app/Contents/LoL/lockfile'],
  win32: ['C:\\Riot Games\\League of Legends\\lockfile'],
  linux: [],
};

/** Parses lockfile text `name:pid:port:password:protocol`. Returns null on anything malformed. */
export function parseLockfile(text: string): (LcuCredentials & { pid: number | null }) | null {
  if (typeof text !== 'string') return null;
  const line = text.trim().split(/\r?\n/)[0] ?? '';
  const parts = line.split(':');
  if (parts.length < 5) return null;
  // The password never contains ':' in practice, but the name might in theory: parse from the end.
  const protocolRaw = parts[parts.length - 1].trim().toLowerCase();
  const password = parts[parts.length - 2].trim();
  const port = Number(parts[parts.length - 3]);
  const pid = Number(parts[parts.length - 4]);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  if (!password) return null;
  const protocol = protocolRaw === 'http' ? 'http' : protocolRaw === 'https' ? 'https' : null;
  if (!protocol) return null;
  return { port, password, protocol, pid: Number.isInteger(pid) && pid > 0 ? pid : null };
}

/** Extracts `--app-port=`, `--remoting-auth-token=`, `--install-directory=` from one command line (quoted or not). */
export function parseProcessArgs(commandLine: string): ProcessArgs {
  const out: ProcessArgs = { port: null, password: null, installDir: null };
  if (typeof commandLine !== 'string') return out;
  const port = /--app-port=["']?(\d+)/.exec(commandLine);
  if (port) {
    const n = Number(port[1]);
    if (n > 0 && n <= 65535) out.port = n;
  }
  const token = /--remoting-auth-token=["']?([A-Za-z0-9_\-]+)/.exec(commandLine);
  if (token) out.password = token[1];
  // Install dir may contain spaces; it ends at a closing quote or at the next " --flag".
  const quoted = /"--install-directory=([^"]*)"|--install-directory="([^"]*)"/.exec(commandLine);
  if (quoted) out.installDir = (quoted[1] ?? quoted[2] ?? '').trim() || null;
  else {
    const bare = /--install-directory=(.*?)(?=\s+["']?--|\s*$)/.exec(commandLine);
    if (bare) out.installDir = bare[1].replace(/^['"]|['"]$/g, '').trim() || null;
  }
  return out;
}

/** From a multi-line process listing, returns args of the first LeagueClientUx process that has a port and token. */
export function findClientInProcessList(listing: string): ProcessArgs | null {
  if (typeof listing !== 'string') return null;
  for (const line of listing.split(/\r?\n/)) {
    if (!line.includes('LeagueClientUx') && !line.includes('--remoting-auth-token=')) continue;
    const args = parseProcessArgs(line);
    if (args.port && args.password) return args;
  }
  return null;
}

function pidAlive(pid: number | null): boolean {
  if (!pid) return true; // unknown: assume alive, the HTTP call will tell
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err?.code === 'EPERM';
  }
}

function readLockfile(file: string): LcuCredentials | null {
  try {
    if (!fs.existsSync(file)) return null;
    const parsed = parseLockfile(fs.readFileSync(file, 'utf8'));
    if (!parsed || !pidAlive(parsed.pid)) return null;
    return { port: parsed.port, password: parsed.password, protocol: parsed.protocol };
  } catch {
    return null;
  }
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout: 5000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
        resolve(err ? '' : String(stdout ?? ''));
      });
    } catch {
      resolve('');
    }
  });
}

async function processListing(platform: NodeJS.Platform): Promise<string> {
  if (platform === 'win32') {
    return run('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process -Filter \"name='LeagueClientUx.exe'\" | Select-Object -ExpandProperty CommandLine",
    ]);
  }
  return run('ps', ['-A', '-ww', '-o', 'args=']);
}

export interface DiscoverOptions {
  /** Extra lockfile path checked first (from settings). */
  lockfilePath?: string | null;
  platform?: NodeJS.Platform;
  /** Skip the process-list fallback (tests). */
  skipProcess?: boolean;
}

/**
 * Lockfiles of clients found through the process list (installed somewhere other than the default place).
 * Remembered so that, once found, the client is found again by reading a file rather than listing processes.
 */
const learnedLockfiles = new Set<string>();

/** Locates the running client. Never throws; null when the client is not running. */
export async function discoverLcu(opts: DiscoverOptions = {}): Promise<LcuCredentials | null> {
  try {
    const platform = opts.platform ?? process.platform;
    const candidates = [opts.lockfilePath, ...learnedLockfiles, ...(DEFAULT_LOCKFILES[platform] ?? [])].filter((p): p is string => !!p);
    for (const file of candidates) {
      const creds = readLockfile(file);
      if (creds) return creds;
    }
    if (opts.skipProcess) return null;
    const args = findClientInProcessList(await processListing(platform));
    if (!args) return null;
    // The lockfile in the install dir also carries the protocol; prefer it when readable.
    if (args.installDir) {
      const lockfile = path.join(args.installDir, 'lockfile');
      if (!candidates.includes(lockfile)) learnedLockfiles.add(lockfile);
      const fromDir = readLockfile(lockfile);
      if (fromDir) return fromDir;
    }
    return { port: args.port!, password: args.password!, protocol: 'https' };
  } catch {
    return null;
  }
}
