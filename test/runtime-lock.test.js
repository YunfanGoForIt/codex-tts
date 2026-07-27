import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { acquireRuntimeLock, AlreadyRunningError } from '../src/runtime-lock.js';

test('runtime lock permits only one bridge for a runtime directory', async (t) => {
  const runtimeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-tts-lock-'));
  t.after(() => fs.rm(runtimeDir, { recursive: true, force: true }));

  const first = await acquireRuntimeLock(runtimeDir);
  t.after(() => first.release());

  await assert.rejects(
    acquireRuntimeLock(runtimeDir),
    (error) => error instanceof AlreadyRunningError && error.pid === process.pid,
  );

  await first.release();
  const second = await acquireRuntimeLock(runtimeDir);
  await second.release();
});

test('runtime lock replaces stale process state', async (t) => {
  const runtimeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-tts-lock-'));
  t.after(() => fs.rm(runtimeDir, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(runtimeDir, 'bridge.pid.json'),
    `${JSON.stringify({ pid: 2_147_483_647 })}\n`,
    'utf8',
  );

  const lock = await acquireRuntimeLock(runtimeDir);
  const state = JSON.parse(await fs.readFile(path.join(runtimeDir, 'bridge.pid.json'), 'utf8'));
  assert.equal(state.pid, process.pid);
  await lock.release();
});
