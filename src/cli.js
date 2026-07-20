#!/usr/bin/env node
import fs from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { loadConfig, assertConfig } from './env.js';
import { createLogger } from './logger.js';
import { MosiClient } from './mosi-client.js';
import { AudioPlayer } from './player.js';
import { SpeechQueue } from './speech-queue.js';
import { CodexWatcher } from './codex-watcher.js';
import { acquireRuntimeLock, AlreadyRunningError } from './runtime-lock.js';
import { inspectWav } from './wav.js';

async function build() {
  const config = await loadConfig();
  assertConfig(config);
  const logger = createLogger(config.logLevel);
  const client = new MosiClient(config, { logger });
  const player = new AudioPlayer(config, { logger });
  return { config, logger, client, player };
}

async function startBridge() {
  const { config, logger, client, player } = await build();
  const lock = await acquireRuntimeLock(config.runtimeDir);
  let watcher;
  let queue;
  try {
    const voice = await client.resolveVoice();
    const playback = await player.check();
    await player.cleanupStaleAudio();
    queue = new SpeechQueue({ client, player, config, logger });
    watcher = new CodexWatcher({
      sessionsDir: config.sessionsDir,
      phases: config.phases,
      threadSources: config.threadSources,
      pollIntervalMs: config.pollIntervalMs,
      rescanIntervalMs: config.rescanIntervalMs,
      logger,
      onMessage: (message) => queue.enqueue(message),
    });
    await watcher.start();
    await lock.markReady({
      phases: [...config.phases],
      threadSources: [...config.threadSources],
      pauseOtherMedia: config.pauseOtherMedia,
      playbackGainDb: config.playbackGainDb,
      playbackRate: config.playbackRate,
    });
    logger.info('bridge_ready', {
      pid: process.pid,
      phases: [...config.phases],
      threadSources: [...config.threadSources],
      voiceId: voice.id,
      voiceName: voice.name,
      player: playback,
      pauseOtherMedia: config.pauseOtherMedia,
      playbackGainDb: config.playbackGainDb,
      playbackRate: config.playbackRate,
    });
  } catch (error) {
    await watcher?.stop();
    await lock.release();
    throw error;
  }

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) {
      client.stop();
      player.stop();
      await lock.release().catch(() => {});
      process.exit(130);
    }
    shuttingDown = true;
    logger.info('bridge_stopping', { signal });
    await watcher?.stop();
    client.stop();
    player.stop();
    await Promise.race([queue?.onIdle() || Promise.resolve(), delay(3_000)]);
    await lock.release();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  await new Promise(() => {});
}

async function doctor() {
  const { config, client, player } = await build();
  const sessions = await fs.stat(config.sessionsDir);
  if (!sessions.isDirectory()) throw new Error('Codex sessions path is not a directory.');
  const voice = await client.resolveVoice();
  let voiceList = { count: null, status: 'unavailable' };
  let ok = true;
  try {
    const voices = await client.listVoices({ limit: 100, status: '' });
    voiceList = {
      count: voices.length,
      status: 'ok',
      selectedVoiceListed: voices.some((item) => item.id === voice.id),
    };
  } catch (error) {
    voiceList = { count: null, status: `HTTP ${error.status || 'error'} ${error.code || ''}`.trim() };
    if ([401, 402, 403].includes(error.status)) ok = false;
  }
  const playback = await player.check();
  console.log(JSON.stringify({
    ok,
    apiKey: 'present',
    sessionsDir: config.sessionsDir,
    phases: [...config.phases],
    voiceList,
    selectedVoice: { id: voice.id, name: voice.name },
    playback,
    pauseOtherMedia: config.pauseOtherMedia,
    playbackGainDb: config.playbackGainDb,
    playbackRate: config.playbackRate,
  }, null, 2));
  if (!ok) process.exitCode = 1;
}

async function listVoices() {
  const { client } = await build();
  let voices = await client.listVoices({ limit: 100, status: 'ready' });
  if (voices.length === 0) voices = await client.listVoices({ limit: 100, status: '' });
  console.log(JSON.stringify(voices.map(({ id, name, status }) => ({ id, name, status })), null, 2));
}

async function speak(args) {
  const { client, player } = await build();
  const text = args.join(' ').trim() || 'Codex 语音陪伴已连接。';
  const synthesisStartedAt = Date.now();
  const audio = await client.synthesize(text);
  const synthesisMs = Date.now() - synthesisStartedAt;
  const wav = inspectWav(audio);
  const playbackStartedAt = Date.now();
  const mediaHandle = await player.pauseOtherMedia();
  try {
    await player.play(audio);
  } finally {
    await player.resumeOtherMedia(mediaHandle);
  }
  console.log(JSON.stringify({
    ok: true,
    chars: text.length,
    synthesisMs,
    playbackMs: Date.now() - playbackStartedAt,
    ...wav,
  }));
}

async function main() {
  const [command = 'start', ...args] = process.argv.slice(2);
  if (command === 'start') await startBridge();
  else if (command === 'doctor') await doctor();
  else if (command === 'voices') await listVoices();
  else if (command === 'speak') await speak(args);
  else throw new Error(`Unknown command: ${command}`);
}

main().catch((error) => {
  if (error instanceof AlreadyRunningError) {
    console.error(error.message);
    process.exitCode = 0;
    return;
  }
  console.error(`${error.name || 'Error'}: ${error.message}`);
  process.exitCode = 1;
});
