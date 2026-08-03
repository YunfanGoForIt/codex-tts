import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceDir = path.dirname(fileURLToPath(import.meta.url));
export const projectRoot = path.resolve(sourceDir, '..');

export function parseDotEnv(source) {
  const values = {};

  for (const rawLine of String(source).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const match = line.match(/^(?:export\s+)?([^\s=]+)\s*=\s*(.*)$/);
    if (!match) continue;

    const key = match[1];
    let value = match[2].trim();

    if (value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1).replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    } else if (value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }

    values[key] = value;
  }

  return values;
}

export function parseStepfunApiKey(source) {
  const content = String(source ?? '');
  const match = content.match(/StepPlan-api-key\s*=\s*([^\s]+)/i)
    || content.match(/(?:STEPFUN_API_KEY|api[-_ ]?key)\s*[:=]\s*([^\s]+)/i);
  return match?.[1]?.trim() || '';
}

function boolValue(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return !['0', 'false', 'no', 'off'].includes(String(value).toLowerCase());
}

function intValue(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function numberValue(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function phaseSet(env, localSettings) {
  if (env.TTS_PHASES !== undefined && env.TTS_PHASES !== '') {
    return new Set(
      env.TTS_PHASES
        .split(',')
        .map((phase) => phase.trim())
        .filter(Boolean),
    );
  }

  const hasSwitches = env.TTS_SPEAK_COMMENTARY !== undefined
    || env.TTS_SPEAK_FINAL_ANSWER !== undefined
    || Object.hasOwn(localSettings, 'speakCommentary')
    || Object.hasOwn(localSettings, 'speakFinalAnswer');
  if (!hasSwitches) return new Set(['commentary', 'final_answer']);

  const phases = [];
  if (boolValue(env.TTS_SPEAK_COMMENTARY ?? localSettings.speakCommentary, true)) phases.push('commentary');
  if (boolValue(env.TTS_SPEAK_FINAL_ANSWER ?? localSettings.speakFinalAnswer, true)) phases.push('final_answer');
  return new Set(phases);
}

export async function loadConfig({
  envFile = path.join(projectRoot, '.env'),
  configFile = path.join(projectRoot, 'tts.config.json'),
  processEnv = process.env,
} = {}) {
  let fileValues = {};
  let localSettings = {};
  try {
    fileValues = parseDotEnv(await fs.readFile(envFile, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  try {
    localSettings = JSON.parse(await fs.readFile(configFile, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`Invalid ${configFile}: ${error.message}`);
  }

  const env = { ...fileValues, ...processEnv };
  const phases = phaseSet(env, localSettings);
  const threadSources = new Set(
    (env.TTS_THREAD_SOURCES || 'user,automation')
      .split(',')
      .map((source) => source.trim())
      .filter(Boolean),
  );
  const stepfunSecretFileValue = env.STEPFUN_SECRET_FILE || localSettings.stepfunSecretFile || '';
  const stepfunSecretFile = stepfunSecretFileValue ? path.resolve(stepfunSecretFileValue) : '';
  let stepfunApiKey = String(env.STEPFUN_API_KEY || '').trim();
  if (!stepfunApiKey && stepfunSecretFile) {
    try {
      stepfunApiKey = parseStepfunApiKey(await fs.readFile(stepfunSecretFile, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error(`StepFun secret file does not exist: ${stepfunSecretFile}`);
      throw error;
    }
    if (!stepfunApiKey) throw new Error(`StepFun API key was not found in ${stepfunSecretFile}`);
  }
  const finalSummaryMinChars = intValue(
    env.TTS_FINAL_SUMMARY_MIN_CHARS ?? localSettings.finalSummaryMinChars,
    100,
    50,
    500,
  );
  const finalSummaryMaxChars = intValue(
    env.TTS_FINAL_SUMMARY_MAX_CHARS ?? localSettings.finalSummaryMaxChars,
    150,
    finalSummaryMinChars,
    1000,
  );

  return {
    ttsProvider: String(env.TTS_PROVIDER || localSettings.ttsProvider || 'mosi').trim().toLowerCase(),
    apiKey: env.MOSI_API_KEY || env['MOSI-API-KEY'] || env.MOSS_API_KEY || '',
    apiBaseUrl: (env.MOSI_API_BASE_URL || 'https://api.mosi.cn').replace(/\/+$/, ''),
    model: env.MOSI_MODEL || 'moss-tts',
    voiceId: env.MOSI_VOICE_ID || env['MOSI-VOICE-ID'] || localSettings.voiceId || '',
    voiceName: env.MOSI_VOICE_NAME || localSettings.voiceName || '',
    sessionsDir: path.resolve(env.CODEX_SESSIONS_DIR || path.join(os.homedir(), '.codex', 'sessions')),
    runtimeDir: path.resolve(env.TTS_RUNTIME_DIR || path.join(projectRoot, '.runtime')),
    phases,
    threadSources,
    commentaryPrefix: env.TTS_COMMENTARY_PREFIX ?? '进度更新。',
    finalPrefix: env.TTS_FINAL_PREFIX ?? '任务完成。',
    summarizeFinalAnswer: boolValue(
      env.TTS_SUMMARIZE_FINAL ?? localSettings.summarizeFinalAnswer,
      true,
    ),
    finalSummaryMinChars,
    finalSummaryMaxChars,
    stepfunApiKey,
    stepfunSecretFile,
    stepfunApiBaseUrl: (env.STEPFUN_API_BASE || 'https://api.stepfun.com/step_plan/v1').replace(/\/+$/, ''),
    stepfunModel: env.STEPFUN_CHAT_MODEL || localSettings.stepfunModel || 'step-3.7-flash',
    stepfunTimeoutMs: intValue(env.STEPFUN_TIMEOUT_MS, 60_000, 5_000, 180_000),
    stepfunRetryLimit: intValue(env.STEPFUN_RETRY_LIMIT, 1, 0, 3),
    stepfunTtsApiBaseUrl: (env.STEPFUN_TTS_API_BASE || 'https://api.stepfun.com').replace(/\/+$/, ''),
    stepfunTtsModel: env.STEPFUN_TTS_MODEL || localSettings.stepfunTtsModel || 'stepaudio-2.5-tts',
    stepfunTtsVoice: env.STEPFUN_TTS_VOICE || localSettings.stepfunTtsVoice || 'yuanqishaonv',
    stepfunTtsInstruction: env.STEPFUN_TTS_INSTRUCTION
      ?? localSettings.stepfunTtsInstruction
      ?? '自然、轻快、温暖，像可靠的年轻女性助手，清晰播报任务结果，不过度夸张。',
    stepfunTtsSpeed: numberValue(env.STEPFUN_TTS_SPEED ?? localSettings.stepfunTtsSpeed, 1, 0.5, 2),
    stepfunTtsVolume: numberValue(env.STEPFUN_TTS_VOLUME ?? localSettings.stepfunTtsVolume, 1, 0.1, 2),
    stepfunTtsTextNormalization: String(
      env.STEPFUN_TTS_TEXT_NORMALIZATION || localSettings.stepfunTtsTextNormalization || 'enhanced',
    ).toLowerCase(),
    stepfunTtsSampleRate: intValue(
      env.STEPFUN_TTS_SAMPLE_RATE ?? localSettings.stepfunTtsSampleRate,
      48_000,
      8_000,
      48_000,
    ),
    stepfunTtsTimeoutMs: intValue(env.STEPFUN_TTS_TIMEOUT_MS, 180_000, 5_000, 600_000),
    stepfunTtsRetryLimit: intValue(env.STEPFUN_TTS_RETRY_LIMIT, 2, 0, 8),
    stepfunTtsMaxAudioBytes: intValue(
      env.STEPFUN_TTS_MAX_AUDIO_BYTES,
      100 * 1024 * 1024,
      1024,
      512 * 1024 * 1024,
    ),
    maxCharsPerRequest: intValue(env.TTS_MAX_CHARS_PER_REQUEST, 500, 200, 5000),
    requestTimeoutMs: intValue(env.MOSI_REQUEST_TIMEOUT_MS, 180_000, 5_000, 600_000),
    retryLimit: intValue(env.MOSI_RETRY_LIMIT, 3, 0, 8),
    maxAudioBytes: intValue(env.MOSI_MAX_AUDIO_BYTES, 100 * 1024 * 1024, 1024, 512 * 1024 * 1024),
    pollIntervalMs: intValue(env.TTS_POLL_INTERVAL_MS, 600, 100, 10_000),
    rescanIntervalMs: intValue(env.TTS_RESCAN_INTERVAL_MS, 3_000, 500, 60_000),
    playbackEnabled: boolValue(env.TTS_PLAYBACK, true),
    player: (env.TTS_PLAYER || 'auto').toLowerCase(),
    requireAudioOutput: boolValue(
      env.TTS_REQUIRE_AUDIO_OUTPUT ?? localSettings.requireAudioOutput,
      true,
    ),
    audioOutputCacheMs: intValue(env.TTS_AUDIO_OUTPUT_CACHE_MS, 2_000, 0, 60_000),
    audioOutputCheckTimeoutMs: intValue(env.TTS_AUDIO_OUTPUT_CHECK_TIMEOUT_MS, 3_000, 500, 30_000),
    pythonCommand: env.TTS_PYTHON || 'python',
    afplayCommand: env.TTS_AFPLAY || '/usr/bin/afplay',
    pauseOtherMedia: boolValue(env.TTS_PAUSE_OTHER_MEDIA, true),
    macosMediaApps: (env.TTS_MACOS_MEDIA_APPS || 'com.apple.Music,com.spotify.client')
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean),
    mediaControlTimeoutMs: intValue(env.TTS_MEDIA_CONTROL_TIMEOUT_MS, 5_000, 1_000, 30_000),
    mediaPauseMaxMs: intValue(env.TTS_MEDIA_PAUSE_MAX_MS, 15 * 60_000, 10_000, 60 * 60_000),
    playbackGainDb: numberValue(env.TTS_PLAYBACK_GAIN_DB ?? localSettings.playbackGainDb, 4, -12, 12),
    playbackRate: numberValue(env.TTS_PLAYBACK_RATE ?? localSettings.playbackRate, 1, 0.5, 2),
    logLevel: (env.TTS_LOG_LEVEL || 'info').toLowerCase(),
    envFile,
    configFile,
    projectRoot,
  };
}

export function assertConfig(config) {
  if (!['mosi', 'stepfun'].includes(config.ttsProvider)) {
    throw new Error('TTS_PROVIDER must be mosi or stepfun.');
  }
  if (config.ttsProvider === 'mosi' && !config.apiKey) {
    throw new Error(`Mosi API key is missing. Add MOSI-API-KEY to ${config.envFile}`);
  }
  if (config.ttsProvider === 'stepfun' && !config.stepfunApiKey) {
    throw new Error(`StepFun API key is missing. Add STEPFUN_API_KEY or STEPFUN_SECRET_FILE to ${config.envFile}`);
  }
  const validPhases = new Set(['commentary', 'final_answer']);
  if (config.phases.size === 0 || [...config.phases].some((phase) => !validPhases.has(phase))) {
    throw new Error('TTS_PHASES must contain commentary, final_answer, or both.');
  }
  if (config.threadSources.size === 0) throw new Error('TTS_THREAD_SOURCES must not be empty.');
  if (!['auto', 'python', 'powershell', 'afplay', 'none'].includes(config.player)) {
    throw new Error('TTS_PLAYER must be auto, python, powershell, afplay, or none.');
  }
  if (!config.model.trim()) throw new Error('MOSI_MODEL must not be empty.');
  if (!config.stepfunModel.trim()) throw new Error('STEPFUN_CHAT_MODEL must not be empty.');
  if (!config.stepfunTtsModel.trim()) throw new Error('STEPFUN_TTS_MODEL must not be empty.');
  if (!config.stepfunTtsVoice.trim()) throw new Error('STEPFUN_TTS_VOICE must not be empty.');
  if (!['standard', 'enhanced'].includes(config.stepfunTtsTextNormalization)) {
    throw new Error('STEPFUN_TTS_TEXT_NORMALIZATION must be standard or enhanced.');
  }
  if (![8000, 16000, 22050, 24000, 48000].includes(config.stepfunTtsSampleRate)) {
    throw new Error('STEPFUN_TTS_SAMPLE_RATE must be 8000, 16000, 22050, 24000, or 48000.');
  }
  if (config.stepfunTtsInstruction.length > 200) {
    throw new Error('STEPFUN_TTS_INSTRUCTION must not exceed 200 characters.');
  }
  if (config.ttsProvider === 'stepfun' && config.maxCharsPerRequest > 1000) {
    throw new Error('TTS_MAX_CHARS_PER_REQUEST must not exceed 1000 with StepFun TTS.');
  }
  let apiUrl;
  let stepfunUrl;
  let stepfunTtsUrl;
  try {
    apiUrl = new URL(config.apiBaseUrl);
    stepfunUrl = new URL(config.stepfunApiBaseUrl);
    stepfunTtsUrl = new URL(config.stepfunTtsApiBaseUrl);
  } catch {
    throw new Error('MOSI_API_BASE_URL, STEPFUN_API_BASE, and STEPFUN_TTS_API_BASE must be valid URLs.');
  }
  if (apiUrl.protocol !== 'https:') throw new Error('MOSI_API_BASE_URL must use HTTPS.');
  if (stepfunUrl.protocol !== 'https:') throw new Error('STEPFUN_API_BASE must use HTTPS.');
  if (stepfunTtsUrl.protocol !== 'https:') throw new Error('STEPFUN_TTS_API_BASE must use HTTPS.');
}
