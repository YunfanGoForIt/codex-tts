import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CodexWatcher } from '../src/codex-watcher.js';

const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };

function line(type, payload, timestamp = new Date().toISOString()) {
  return `${JSON.stringify({ timestamp, type, payload })}\n`;
}

async function waitFor(predicate, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() >= deadline) return false;
    await delay(10);
  }
  return true;
}

test('watcher reads only new visible root-thread commentary and final messages', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-tts-watcher-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const existing = path.join(root, 'existing.jsonl');
  await fs.writeFile(existing,
    line('session_meta', { session_id: 'root-1', thread_source: 'user' })
      + line('event_msg', { type: 'agent_message', phase: 'commentary', message: '历史消息' }),
  );

  const received = [];
  const watcher = new CodexWatcher({
    sessionsDir: root,
    phases: new Set(['commentary', 'final_answer']),
    pollIntervalMs: 10_000,
    rescanIntervalMs: 10_000,
    logger: silentLogger,
    onMessage: (message) => received.push(message),
  });
  await watcher.start();
  t.after(() => watcher.stop());

  await fs.appendFile(existing,
    line('event_msg', { type: 'agent_message', phase: 'commentary', message: '新进度' })
      + line('response_item', { type: 'message', role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: '新进度\n<oai-mem-citation>隐藏附加内容</oai-mem-citation>' }] })
      + line('event_msg', { type: 'agent_message', phase: 'final_answer', message: '新总结' })
      + line('response_item', { type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: '新总结\n::code-comment{title="隐藏指令"}' }] }),
  );
  await watcher.pollAll();

  const subagent = path.join(root, 'subagent.jsonl');
  await fs.writeFile(subagent,
    line('session_meta', { session_id: 'root-1', thread_source: 'subagent' })
      + line('event_msg', { type: 'agent_message', phase: 'commentary', message: '不应该播放' }),
  );
  await watcher.rescan();
  await watcher.pollAll();

  assert.deepEqual(received.map(({ phase, message }) => ({ phase, message })), [
    { phase: 'commentary', message: '新进度' },
    { phase: 'final_answer', message: '新总结' },
  ]);
});

test('watcher permanently ignores forked subagent files with copied root metadata', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-tts-subagent-fork-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const received = [];
  const watcher = new CodexWatcher({
    sessionsDir: root,
    phases: new Set(['commentary', 'final_answer']),
    threadSources: new Set(['user', 'automation']),
    pollIntervalMs: 10_000,
    rescanIntervalMs: 10_000,
    logger: silentLogger,
    onMessage: (message) => received.push(message),
  });
  await watcher.start();
  t.after(() => watcher.stop());

  const fork = path.join(root, 'subagent-fork.jsonl');
  await fs.writeFile(fork,
    line('session_meta', { id: 'subagent-1', thread_source: 'subagent' })
      + line('session_meta', { id: 'root-1', thread_source: 'user' })
      + line('event_msg', { type: 'agent_message', phase: 'commentary', message: '复制的根任务历史' }),
  );
  await watcher.rescan();
  await watcher.pollAll();

  await fs.appendFile(fork,
    line('session_meta', { id: 'root-2', thread_source: 'user' })
      + line('event_msg', { type: 'agent_message', phase: 'final_answer', message: '后续也不能播放' }),
  );
  assert.equal(await waitFor(async () => {
    await watcher.pollAll();
    return watcher.trackers.get(fork)?.classification === 'ignored';
  }), true);

  assert.deepEqual(received, []);
  const tracker = watcher.trackers.get(fork);
  assert.equal(tracker.classification, 'ignored');
  assert.equal(tracker.sessionId, 'subagent-1');
});

test('watcher skips a user fork snapshot and reads only messages appended after it settles', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-tts-user-fork-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const received = [];
  const watcher = new CodexWatcher({
    sessionsDir: root,
    phases: new Set(['commentary', 'final_answer']),
    pollIntervalMs: 60_000,
    rescanIntervalMs: 60_000,
    forkSettleMs: 40,
    logger: silentLogger,
    onMessage: ({ message }) => received.push(message),
  });
  await watcher.start();
  t.after(() => watcher.stop());

  // Keep the timing deterministic: this test drives discovery and polling
  // directly instead of depending on platform-specific fs.watch scheduling.
  watcher.watcher?.close();
  watcher.watcher = null;
  clearInterval(watcher.pollTimer);
  clearInterval(watcher.rescanTimer);

  const fork = path.join(root, 'user-fork.jsonl');
  await fs.writeFile(fork,
    line('session_meta', {
      id: 'fork-1',
      thread_source: 'user',
      forked_from_id: 'root-1',
    })
      + line('event_msg', { type: 'agent_message', phase: 'final_answer', message: '复制的旧总结一' }),
  );
  await watcher.addFile(fork, false);

  await fs.appendFile(fork,
    line('event_msg', { type: 'agent_message', phase: 'final_answer', message: '复制的旧总结二' }),
  );
  await watcher.pollAll();
  assert.deepEqual(received, []);
  assert.equal(watcher.trackers.get(fork)?.classification, 'fork_history');

  // If the first append after the quiet boundary is a live answer, it must be
  // read from the previous EOF rather than swallowed with the copied history.
  await delay(60);
  await fs.appendFile(fork,
    line('event_msg', { type: 'agent_message', phase: 'final_answer', message: 'fork 后的新总结' }),
  );
  await watcher.pollAll();

  assert.deepEqual(received, ['fork 后的新总结']);
  assert.equal(watcher.trackers.get(fork)?.classification, 'root');
});

test('watcher includes automation roots, suppresses old rediscovered history, and deduplicates fallback records', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-tts-automation-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const received = [];
  const watcher = new CodexWatcher({
    sessionsDir: root,
    phases: new Set(['commentary', 'final_answer']),
    threadSources: new Set(['user', 'automation']),
    pollIntervalMs: 10_000,
    rescanIntervalMs: 10_000,
    logger: silentLogger,
    onMessage: (message) => received.push(message),
  });
  await watcher.start();
  t.after(() => watcher.stop());

  const automation = path.join(root, 'automation.jsonl');
  const now = new Date().toISOString();
  await fs.writeFile(automation,
    line('session_meta', { session_id: 'auto-1', thread_source: 'automation' }, now)
      + line('event_msg', { type: 'agent_message', phase: 'commentary', message: '自动化进度' }, now)
      + line('response_item', {
        type: 'message',
        role: 'assistant',
        phase: 'commentary',
        content: [{ type: 'output_text', text: '自动化进度' }],
      }, now),
  );
  await watcher.rescan();
  await watcher.pollAll();

  const rediscovered = path.join(root, 'rediscovered.jsonl');
  await fs.writeFile(rediscovered,
    line('session_meta', { session_id: 'old-1', thread_source: 'user' }, '2020-01-01T00:00:00.000Z')
      + line('event_msg', { type: 'agent_message', phase: 'commentary', message: '不重播旧历史' }, '2020-01-01T00:00:01.000Z'),
  );
  await watcher.rescan();
  await fs.appendFile(rediscovered,
    line('response_item', {
      type: 'message',
      role: 'assistant',
      phase: 'final_answer',
      content: [{ type: 'output_text', text: '恢复后的新总结' }],
    }),
  );
  await watcher.pollAll();
  await waitFor(() => received.some(({ message }) => message === '恢复后的新总结'));

  assert.deepEqual(received.map(({ phase, message }) => ({ phase, message })), [
    { phase: 'commentary', message: '自动化进度' },
    { phase: 'final_answer', message: '恢复后的新总结' },
  ]);
});

test('watcher classifies large metadata and isolates callback failures per message', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-tts-large-meta-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'large.jsonl');
  await fs.writeFile(file, line('session_meta', {
    session_id: 'large-1',
    thread_source: 'user',
    padding: 'x'.repeat(300 * 1024),
  }));

  const received = [];
  let shouldThrow = true;
  const watcher = new CodexWatcher({
    sessionsDir: root,
    phases: new Set(['commentary', 'final_answer']),
    pollIntervalMs: 10_000,
    rescanIntervalMs: 10_000,
    logger: silentLogger,
    onMessage: ({ message }) => {
      if (shouldThrow) {
        shouldThrow = false;
        throw new Error('test dispatch failure');
      }
      received.push(message);
    },
  });
  await watcher.start();
  t.after(() => watcher.stop());

  await fs.appendFile(file,
    line('event_msg', { type: 'agent_message', phase: 'commentary', message: '第一条触发回调错误' })
      + line('event_msg', { type: 'agent_message', phase: 'commentary', message: '第二条仍然送达' }),
  );
  await watcher.pollAll();
  await waitFor(() => received.includes('第二条仍然送达'));
  assert.deepEqual(received, ['第二条仍然送达']);
});

test('watcher stays alive until a not-yet-created sessions directory appears', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-tts-missing-root-'));
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const root = path.join(parent, 'sessions');
  const received = [];
  const watcher = new CodexWatcher({
    sessionsDir: root,
    phases: new Set(['commentary', 'final_answer']),
    pollIntervalMs: 10_000,
    rescanIntervalMs: 10_000,
    logger: silentLogger,
    onMessage: ({ message }) => received.push(message),
  });
  await watcher.start();
  t.after(() => watcher.stop());

  await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'new.jsonl'),
    line('session_meta', { session_id: 'new-root', thread_source: 'user' })
      + line('event_msg', { type: 'agent_message', phase: 'commentary', message: '延迟创建也能捕获' }),
  );
  await watcher.rescan();
  await waitFor(() => received.includes('延迟创建也能捕获'));
  assert.deepEqual(received, ['延迟创建也能捕获']);
});
