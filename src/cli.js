#!/usr/bin/env node
import fs from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { loadConfig, assertConfig } from './env.js';
import { createLogger } from './logger.js';
import { MosiClient } from './mosi-client.js';
import { StepfunClient } from './stepfun-client.js';
import { StepfunTtsClient } from './stepfun-tts-client.js';
import { FinalSummarizer } from './final-summarizer.js';
import { AudioPlayer } from './player.js';
import { SpeechQueue } from './speech-queue.js';
import { CodexWatcher } from './codex-watcher.js';
import { acquireRuntimeLock, AlreadyRunningError } from './runtime-lock.js';
import { inspectWav } from './wav.js';

async function build() {
  const config = await loadConfig();
  assertConfig(config);
  const logger = createLogger(config.logLevel);
  const client = config.ttsProvider === 'stepfun'
    ? new StepfunTtsClient(config, { logger })
    : new MosiClient(config, { logger });
  const stepfunClient = new StepfunClient(config, { logger });
  const summarizer = new FinalSummarizer(config, { client: stepfunClient, logger });
  const player = new AudioPlayer(config, { logger });
  return { config, logger, client, stepfunClient, summarizer, player };
}

async function startBridge() {
  const { config, logger, client, stepfunClient, summarizer, player } = await build();
  const lock = await acquireRuntimeLock(config.runtimeDir);
  let watcher;
  let queue;
  try {
    const voice = await client.resolveVoice();
    const playback = await player.check();
    const audioOutputAvailable = await player.hasAudioOutput({ fresh: true });
    await player.cleanupStaleAudio();
    queue = new SpeechQueue({ client, player, summarizer, config, logger });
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
      ttsProvider: config.ttsProvider,
      ttsModel: config.ttsProvider === 'stepfun' ? config.stepfunTtsModel : config.model,
      pauseOtherMedia: config.pauseOtherMedia,
      requireAudioOutput: config.requireAudioOutput,
      audioOutputAvailable,
      playbackGainDb: config.playbackGainDb,
      playbackRate: config.playbackRate,
      summarizeFinalAnswer: config.summarizeFinalAnswer,
      finalSummaryRange: [config.finalSummaryMinChars, config.finalSummaryMaxChars],
      stepfunConfigured: Boolean(config.stepfunApiKey),
    });
    logger.info('bridge_ready', {
      pid: process.pid,
      phases: [...config.phases],
      threadSources: [...config.threadSources],
      ttsProvider: config.ttsProvider,
      ttsModel: config.ttsProvider === 'stepfun' ? config.stepfunTtsModel : config.model,
      voiceId: voice.id,
      voiceName: voice.name,
      player: playback,
      requireAudioOutput: config.requireAudioOutput,
      audioOutputAvailable,
      pauseOtherMedia: config.pauseOtherMedia,
      playbackGainDb: config.playbackGainDb,
      playbackRate: config.playbackRate,
      summarizeFinalAnswer: config.summarizeFinalAnswer,
      finalSummaryRange: [config.finalSummaryMinChars, config.finalSummaryMaxChars],
      stepfunConfigured: Boolean(config.stepfunApiKey),
      stepfunModel: config.stepfunModel,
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
      stepfunClient.stop();
      player.stop();
      await lock.release().catch(() => {});
      process.exit(130);
    }
    shuttingDown = true;
    logger.info('bridge_stopping', { signal });
    await watcher?.stop();
    client.stop();
    stepfunClient.stop();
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
  const audioOutputAvailable = await player.hasAudioOutput({ fresh: true });
  console.log(JSON.stringify({
    ok,
    ttsProvider: config.ttsProvider,
    ttsApiKey: 'present',
    ttsModel: config.ttsProvider === 'stepfun' ? config.stepfunTtsModel : config.model,
    sessionsDir: config.sessionsDir,
    phases: [...config.phases],
    voiceList,
    selectedVoice: { id: voice.id, name: voice.name },
    playback,
    requireAudioOutput: config.requireAudioOutput,
    audioOutputAvailable,
    pauseOtherMedia: config.pauseOtherMedia,
    playbackGainDb: config.playbackGainDb,
    playbackRate: config.playbackRate,
    finalSummary: {
      enabled: config.summarizeFinalAnswer,
      minChars: config.finalSummaryMinChars,
      maxChars: config.finalSummaryMaxChars,
      provider: config.stepfunApiKey ? 'stepfun' : 'local_fallback',
      model: config.stepfunApiKey ? config.stepfunModel : '',
    },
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
  const { config, client, player } = await build();
  const text = args.join(' ').trim() || 'Codex 语音陪伴已连接。';
  const audioOutputAvailable = await player.hasAudioOutput({ fresh: true });
  if (!audioOutputAvailable) {
    console.log(JSON.stringify({
      ok: true,
      skipped: true,
      reason: 'no_audio_output',
      chars: text.length,
    }));
    return;
  }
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
    provider: config.ttsProvider,
    model: config.ttsProvider === 'stepfun' ? config.stepfunTtsModel : config.model,
    chars: text.length,
    synthesisMs,
    playbackMs: Date.now() - playbackStartedAt,
    ...wav,
  }));
}

async function summarize(args) {
  const { summarizer, stepfunClient } = await build();
  const text = args.join(' ').trim()
    || '任务已经完成。实现了重复播报修复、最终消息压缩、配置与测试，并验证服务可以在异常时安全降级。';
  try {
    const result = await summarizer.summarize(text);
    console.log(JSON.stringify({
      ok: true,
      provider: result.provider,
      model: result.model,
      sourceChars: result.sourceChars,
      summaryChars: result.text.length,
      summary: result.text,
    }, null, 2));
  } finally {
    stepfunClient.stop();
  }
}

async function main() {
  const [command = 'start', ...args] = process.argv.slice(2);
  if (command === 'start') await startBridge();
  else if (command === 'doctor') await doctor();
  else if (command === 'voices') await listVoices();
  else if (command === 'speak') await speak(args);
  else if (command === 'summarize') await summarize(args);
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
