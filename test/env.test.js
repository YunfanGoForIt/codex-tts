import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, parseDotEnv } from '../src/env.js';

test('parseDotEnv supports the existing hyphenated key', () => {
  const parsed = parseDotEnv('MOSI-API-KEY=secret-value\nMOSI_VOICE_ID="voice-1"\n');
  assert.equal(parsed['MOSI-API-KEY'], 'secret-value');
  assert.equal(parsed.MOSI_VOICE_ID, 'voice-1');
});

test('local phase switches can select final-answer-only playback', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-tts-env-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const envFile = path.join(root, '.env');
  const configFile = path.join(root, 'tts.config.json');
  await fs.writeFile(envFile, 'MOSI-API-KEY=test-key\n');
  await fs.writeFile(configFile, JSON.stringify({
    speakCommentary: false,
    speakFinalAnswer: true,
    playbackRate: 1.2,
  }));

  const config = await loadConfig({ envFile, configFile, processEnv: {} });
  assert.deepEqual([...config.phases], ['final_answer']);
  assert.equal(config.playbackRate, 1.2);
});

test('TTS_PHASES overrides the friendly local phase switches', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-tts-env-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const envFile = path.join(root, '.env');
  const configFile = path.join(root, 'tts.config.json');
  await fs.writeFile(envFile, 'MOSI-API-KEY=test-key\n');
  await fs.writeFile(configFile, JSON.stringify({
    speakCommentary: false,
    speakFinalAnswer: true,
  }));

  const config = await loadConfig({
    envFile,
    configFile,
    processEnv: { TTS_PHASES: 'commentary,final_answer' },
  });
  assert.deepEqual([...config.phases], ['commentary', 'final_answer']);
});

test('cross-platform defaults select the native player and macOS media apps', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-tts-env-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const envFile = path.join(root, '.env');
  const configFile = path.join(root, 'tts.config.json');
  await fs.writeFile(envFile, 'MOSI_API_KEY=test-key\n');

  const config = await loadConfig({ envFile, configFile, processEnv: {} });
  assert.equal(config.player, 'auto');
  assert.equal(config.afplayCommand, '/usr/bin/afplay');
  assert.deepEqual(config.macosMediaApps, ['com.apple.Music', 'com.spotify.client']);
});
