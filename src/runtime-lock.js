import fs from 'node:fs/promises';
import path from 'node:path';

export class AlreadyRunningError extends Error {
  constructor(pid) {
    super(`Codex Mosi TTS is already running (PID ${pid}).`);
    this.name = 'AlreadyRunningError';
    this.pid = pid;
  }
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function acquireRuntimeLock(runtimeDir) {
  await fs.mkdir(runtimeDir, { recursive: true });
  const lockPath = path.join(runtimeDir, 'bridge.pid.json');
  const readyPath = path.join(runtimeDir, 'bridge.ready.json');

  try {
    const existing = JSON.parse(await fs.readFile(lockPath, 'utf8'));
    if (isProcessAlive(existing.pid)) throw new AlreadyRunningError(existing.pid);
    await fs.rm(lockPath, { force: true });
  } catch (error) {
    if (error instanceof AlreadyRunningError) throw error;
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    if (error instanceof SyntaxError) await fs.rm(lockPath, { force: true });
  }

  const handle = await fs.open(lockPath, 'wx');
  await fs.rm(readyPath, { force: true });
  const state = { pid: process.pid, startedAt: new Date().toISOString() };
  await handle.writeFile(`${JSON.stringify(state, null, 2)}\n`, 'utf8');
  await handle.close();

  return {
    path: lockPath,
    readyPath,
    async markReady(details = {}) {
      const ready = { pid: process.pid, readyAt: new Date().toISOString(), ...details };
      await fs.writeFile(readyPath, `${JSON.stringify(ready, null, 2)}\n`, 'utf8');
    },
    async release() {
      try {
        const current = JSON.parse(await fs.readFile(lockPath, 'utf8'));
        if (current.pid === process.pid) {
          await fs.rm(lockPath, { force: true });
          await fs.rm(readyPath, { force: true });
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    },
  };
}
