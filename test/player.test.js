import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AudioPlayer } from '../src/player.js';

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
  wav.writeUInt32LE(48_000, 24);
  wav.writeUInt32LE(96_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataBytes, 40);
  return wav;
}

test('macOS uses afplay with the configured local playback rate', async (t) => {
  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-tts-player-'));
  t.after(() => fs.rm(projectRoot, { recursive: true, force: true }));
  const calls = [];
  const runProcessImpl = async (command, args) => {
    const audioPath = args.at(-1);
    if (audioPath?.endsWith('.wav')) assert.ok((await fs.stat(audioPath)).isFile());
    calls.push({ command, args });
  };
  const mediaController = { stop() {}, pausePlaying() {}, resume() {} };
  const player = new AudioPlayer({
    projectRoot,
    playbackEnabled: true,
    player: 'auto',
    afplayCommand: '/usr/bin/afplay',
    playbackRate: 1.2,
    playbackGainDb: 4,
  }, { platform: 'darwin', runProcessImpl, mediaController });

  assert.equal(await player.check(), 'afplay');
  await player.play(pcmWav());

  assert.deepEqual(calls[0], { command: '/usr/bin/afplay', args: ['-h'] });
  assert.equal(calls[1].command, '/usr/bin/afplay');
  assert.deepEqual(calls[1].args.slice(0, 2), ['-r', '1.2']);
  assert.match(calls[1].args[2], /speech-.*\.wav$/);
  await assert.rejects(fs.access(calls[1].args[2]));
});

test('platform-specific player selections fail with a useful message', async () => {
  const mediaController = { stop() {}, pausePlaying() {}, resume() {} };
  const macPlayer = new AudioPlayer({
    projectRoot: '.',
    playbackEnabled: true,
    player: 'powershell',
    playbackRate: 1,
  }, { platform: 'darwin', mediaController });
  await assert.rejects(macPlayer.check(), /not available on macOS/);

  const windowsPlayer = new AudioPlayer({
    projectRoot: '.',
    playbackEnabled: true,
    player: 'afplay',
    playbackRate: 1,
  }, { platform: 'win32', mediaController });
  await assert.rejects(windowsPlayer.check(), /only available on macOS/);
});
