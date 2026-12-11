// Builds the Windows launcher (win/claude-wrapper.cs) with the csc.exe that ships with Windows 10/11.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

export const LAUNCHER_SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'win', 'claude-wrapper.cs');

export function cscPath(env = process.env) {
  const win = env.WINDIR || env.SystemRoot || 'C:\\Windows';
  const file = path.join(win, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  return fs.existsSync(file) ? file : null;
}

export const sourceHash = (source = LAUNCHER_SOURCE) => crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex');

// Compiles source into out. Throws with csc's output on failure.
export function compileLauncher(out, { csc = cscPath(), source = LAUNCHER_SOURCE } = {}) {
  if (!csc) throw new Error('csc.exe not found');
  try {
    execFileSync(csc, ['/nologo', '/optimize', '/target:exe', `/out:${out}`, source], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  } catch (e) {
    throw new Error(`csc failed: ${String(e.stdout || '').trim() || e.message}`);
  }
}
