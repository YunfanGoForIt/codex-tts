import test from 'node:test';
import assert from 'node:assert/strict';
import { SpeechQueue } from '../src/speech-queue.js';

const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };

function pcmWav() {
  const dataBytes = 2;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write('WAVE', 8);
  wav.write('fmt ', 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8_000, 24);
  wav.writeUInt32LE(16_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataBytes, 40);
  return wav;
}

function queueConfig() {
  return {
    commentaryPrefix: '',
    finalPrefix: '',
    maxCharsPerRequest: 200,
  };
}

test('speech queue holds one media pause lease across every chunk', async () => {
  const calls = [];
  const client = {
    async synthesize() {
      calls.push('synthesize');
      return pcmWav();
    },
  };
  const handle = { id: 'lease-1' };
  const player = {
    async pauseOtherMedia() {
      calls.push('pause');
      return handle;
    },
    async play() {
      calls.push('play');
    },
    async resumeOtherMedia(received) {
      assert.equal(received, handle);
      calls.push('resume');
    },
  };
  const queue = new SpeechQueue({ client, player, config: queueConfig(), logger: silentLogger });

  queue.enqueue({ phase: 'commentary', message: '进'.repeat(450) });
  await queue.onIdle();

  assert.equal(calls.filter((call) => call === 'synthesize').length, 3);
  assert.equal(calls.filter((call) => call === 'play').length, 3);
  assert.equal(calls.filter((call) => call === 'pause').length, 1);
  assert.equal(calls.filter((call) => call === 'resume').length, 1);
  assert.deepEqual(calls.slice(0, 3), ['synthesize', 'pause', 'play']);
  assert.equal(calls.at(-1), 'resume');
});

test('speech queue processes messages enqueued while media restoration is pending', async () => {
  let resumeCount = 0;
  let releaseFirstResume;
  let signalFirstResume;
  const firstResumeStarted = new Promise((resolve) => { signalFirstResume = resolve; });
  const firstResumeGate = new Promise((resolve) => { releaseFirstResume = resolve; });
  const player = {
    pauseCount: 0,
    playCount: 0,
    async pauseOtherMedia() {
      this.pauseCount += 1;
      return { id: this.pauseCount };
    },
    async play() {
      this.playCount += 1;
    },
    async resumeOtherMedia() {
      resumeCount += 1;
      if (resumeCount === 1) {
        signalFirstResume();
        await firstResumeGate;
      }
    },
  };
  const queue = new SpeechQueue({
    client: { async synthesize() { return pcmWav(); } },
    player,
    config: queueConfig(),
    logger: silentLogger,
  });

  queue.enqueue({ phase: 'commentary', message: '第一条' });
  await firstResumeStarted;
  queue.enqueue({ phase: 'final_answer', message: '恢复期间到达的第二条' });
  const idle = queue.onIdle();
  releaseFirstResume();
  await idle;

  assert.equal(player.pauseCount, 2);
  assert.equal(player.playCount, 2);
  assert.equal(resumeCount, 2);
  assert.equal(queue.queue.length, 0);
  assert.equal(queue.running, false);
});

test('a synthesis failure does not pause media before the next playable item', async () => {
  let synthesisCount = 0;
  let pauseCount = 0;
  let playCount = 0;
  let resumeCount = 0;
  const queue = new SpeechQueue({
    client: {
      async synthesize() {
        synthesisCount += 1;
        if (synthesisCount === 1) throw new Error('synthetic failure');
        return pcmWav();
      },
    },
    player: {
      async pauseOtherMedia() { pauseCount += 1; return {}; },
      async play() { playCount += 1; },
      async resumeOtherMedia() { resumeCount += 1; },
    },
    config: queueConfig(),
    logger: silentLogger,
  });

  queue.enqueue({ phase: 'commentary', message: '合成失败' });
  queue.enqueue({ phase: 'commentary', message: '随后成功' });
  await queue.onIdle();

  assert.equal(synthesisCount, 2);
  assert.equal(pauseCount, 1);
  assert.equal(playCount, 1);
  assert.equal(resumeCount, 1);
});
