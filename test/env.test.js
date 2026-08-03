import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assertConfig, loadConfig, parseDotEnv, parseStepfunApiKey } from '../src/env.js';

test('parseDotEnv supports the existing hyphenated key', () => {
  const parsed = parseDotEnv('MOSI-API-KEY=secret-value\nMOSI_VOICE_ID="voice-1"\n');
  assert.equal(parsed['MOSI-API-KEY'], 'secret-value');
  assert.equal(parsed.MOSI_VOICE_ID, 'voice-1');
});

test('parseStepfunApiKey reads the local Step Plan secret format', () => {
  assert.equal(parseStepfunApiKey('StepPlan-api-key=step-test-secret\n'), 'step-test-secret');
  assert.equal(parseStepfunApiKey('STEPFUN_API_KEY=step-env-secret\n'), 'step-env-secret');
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
  assert.equal(config.requireAudioOutput, true);
  assert.equal(config.audioOutputCacheMs, 2_000);
  assert.equal(config.audioOutputCheckTimeoutMs, 3_000);
  assert.equal(config.afplayCommand, '/usr/bin/afplay');
  assert.deepEqual(config.macosMediaApps, ['com.apple.Music', 'com.spotify.client']);
  assert.equal(config.summarizeFinalAnswer, true);
  assert.equal(config.finalSummaryMinChars, 100);
  assert.equal(config.finalSummaryMaxChars, 150);
  assert.equal(config.ttsProvider, 'mosi');
  assert.equal(config.stepfunTtsModel, 'stepaudio-2.5-tts');
  assert.equal(config.stepfunTtsVoice, 'yuanqishaonv');
});

test('StepFun key can stay in an external ignored secret file', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-tts-stepfun-env-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const envFile = path.join(root, '.env');
  const configFile = path.join(root, 'tts.config.json');
  const secretFile = path.join(root, 'StepfunAI.txt');
  await fs.writeFile(envFile, 'MOSI_API_KEY=test-key\n');
  await fs.writeFile(secretFile, 'StepPlan-api-key=external-secret\n');
  await fs.writeFile(configFile, JSON.stringify({
    stepfunSecretFile: secretFile,
    summarizeFinalAnswer: true,
    finalSummaryMinChars: 110,
    finalSummaryMaxChars: 140,
  }));

  const config = await loadConfig({ envFile, configFile, processEnv: {} });
  assert.equal(config.stepfunApiKey, 'external-secret');
  assert.equal(config.stepfunSecretFile, secretFile);
  assert.equal(config.finalSummaryMinChars, 110);
  assert.equal(config.finalSummaryMaxChars, 140);
});

test('StepFun can be the active TTS provider without a Mosi key', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-tts-stepfun-provider-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const envFile = path.join(root, '.env');
  const configFile = path.join(root, 'tts.config.json');
  const secretFile = path.join(root, 'StepfunAI.txt');
  await fs.writeFile(envFile, '');
  await fs.writeFile(secretFile, 'StepPlan-api-key=step-speech-secret\n');
  await fs.writeFile(configFile, JSON.stringify({
    ttsProvider: 'stepfun',
    stepfunSecretFile: secretFile,
    stepfunTtsVoice: 'linjiajiejie',
    stepfunTtsSpeed: 1.1,
    stepfunTtsVolume: 1.2,
  }));

  const config = await loadConfig({ envFile, configFile, processEnv: {} });
  assert.doesNotThrow(() => assertConfig(config));
  assert.equal(config.ttsProvider, 'stepfun');
  assert.equal(config.apiKey, '');
  assert.equal(config.stepfunApiKey, 'step-speech-secret');
  assert.equal(config.stepfunTtsVoice, 'linjiajiejie');
  assert.equal(config.stepfunTtsSpeed, 1.1);
  assert.equal(config.stepfunTtsVolume, 1.2);
});
