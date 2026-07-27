import { setTimeout as delay } from 'node:timers/promises';
import { inspectWav } from './wav.js';

export const STEPFUN_OFFICIAL_VOICES = [
  { id: 'yuanqishaonv', name: '元气少女', status: 'official' },
  { id: 'linjiajiejie', name: '邻家姐姐', status: 'official' },
  { id: 'zhixingjiejie', name: '知性姐姐', status: 'official' },
  { id: 'jilingshaonv', name: '机灵少女', status: 'official' },
  { id: 'qingchunshaonv', name: '清纯少女', status: 'official' },
  { id: 'ruanmengnvsheng', name: '软萌女声', status: 'official' },
  { id: 'tianmeinvsheng', name: '甜美女声', status: 'official' },
  { id: 'wenrounvsheng', name: '温柔女声', status: 'official' },
  { id: 'elegantgentle-female', name: '气质温婉', status: 'official' },
  { id: 'livelybreezy-female', name: '活力轻快', status: 'official' },
  { id: 'ganliannvsheng', name: '干练女声', status: 'official' },
  { id: 'qinhenvsheng', name: '亲和女声', status: 'official' },
  { id: 'jingdiannvsheng', name: '经典女声', status: 'official' },
  { id: 'youyanvsheng', name: '优雅女声', status: 'official' },
  { id: 'lengyanyujie', name: '冷艳御姐', status: 'official' },
  { id: 'wenjingxuejie', name: '文静学姐', status: 'official' },
];

export class StepfunTtsError extends Error {
  constructor(message, { status = 0, code = '', retryable = false, retryAfterMs = 0 } = {}) {
    super(message);
    this.name = 'StepfunTtsError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}

function retryAfterMs(response) {
  const header = response.headers.get('retry-after');
  if (!header) return 0;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
}

async function responseError(response) {
  let details = {};
  try {
    details = await response.json();
  } catch {
    // Do not expose arbitrary response bodies, which may contain request data.
  }
  const error = details?.error || details;
  return new StepfunTtsError(
    String(error?.message || `StepFun TTS request failed with HTTP ${response.status}`),
    {
      status: response.status,
      code: String(error?.code || ''),
      retryable: response.status === 429 || response.status >= 500,
      retryAfterMs: retryAfterMs(response),
    },
  );
}

export class StepfunTtsClient {
  constructor(config, { fetchImpl = globalThis.fetch, logger } = {}) {
    this.config = config;
    this.fetch = fetchImpl;
    this.logger = logger;
    this.abortController = new AbortController();
  }

  requestSignal() {
    return AbortSignal.any([
      this.abortController.signal,
      AbortSignal.timeout(this.config.stepfunTtsTimeoutMs),
    ]);
  }

  stop() {
    this.abortController.abort(new Error('StepFun TTS client stopped'));
  }

  async requestWithRetry(operation, task) {
    let attempt = 0;
    while (true) {
      try {
        return await task();
      } catch (error) {
        if (this.abortController.signal.aborted) throw error;
        const retryable = error instanceof StepfunTtsError ? error.retryable : true;
        if (!retryable || attempt >= this.config.stepfunTtsRetryLimit) throw error;
        const waitMs = error.retryAfterMs || Math.min(15_000, 700 * (2 ** attempt));
        attempt += 1;
        this.logger?.warn('stepfun_tts_retry', {
          operation,
          attempt,
          waitMs,
          status: error.status || 0,
          code: error.code || '',
        });
        await delay(waitMs);
      }
    }
  }

  async listVoices({ limit = 100 } = {}) {
    return STEPFUN_OFFICIAL_VOICES.slice(0, Math.max(0, limit));
  }

  async resolveVoice() {
    const voice = STEPFUN_OFFICIAL_VOICES.find((item) => item.id === this.config.stepfunTtsVoice);
    return {
      id: this.config.stepfunTtsVoice,
      name: voice?.name || this.config.stepfunTtsVoice,
    };
  }

  async synthesize(text) {
    if (String(text).length > 1000) {
      throw new StepfunTtsError('StepFun TTS input must not exceed 1000 characters.', { code: 'input_too_long' });
    }

    const voice = await this.resolveVoice();
    const url = new URL('/step_plan/v1/audio/speech', this.config.stepfunTtsApiBaseUrl);
    const payload = {
      model: this.config.stepfunTtsModel,
      input: text,
      voice: voice.id,
      response_format: 'wav',
      speed: this.config.stepfunTtsSpeed,
      volume: this.config.stepfunTtsVolume,
      text_normalization: this.config.stepfunTtsTextNormalization,
      sample_rate: this.config.stepfunTtsSampleRate,
    };
    if (this.config.stepfunTtsInstruction && this.config.stepfunTtsModel === 'stepaudio-2.5-tts') {
      payload.instruction = this.config.stepfunTtsInstruction;
    }

    return this.requestWithRetry('synthesize', async () => {
      const response = await this.fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.stepfunApiKey}`,
          Accept: 'audio/wav',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: this.requestSignal(),
      });
      if (!response.ok) throw await responseError(response);

      const audioType = (response.headers.get('content-type') || '').toLowerCase();
      if (audioType && !audioType.includes('audio/wav') && !audioType.includes('audio/x-wav') && !audioType.includes('octet-stream')) {
        throw new StepfunTtsError(`StepFun returned an unsupported audio content type: ${audioType}`, { code: 'invalid_audio_format' });
      }
      const announcedLength = Number(response.headers.get('content-length'));
      if (Number.isFinite(announcedLength) && announcedLength > this.config.stepfunTtsMaxAudioBytes) {
        throw new StepfunTtsError('StepFun audio response is too large.', { code: 'audio_too_large' });
      }
      const audio = Buffer.from(await response.arrayBuffer());
      if (audio.length > this.config.stepfunTtsMaxAudioBytes) {
        throw new StepfunTtsError('StepFun audio response is too large.', { code: 'audio_too_large' });
      }
      if (!inspectWav(audio).valid) {
        throw new StepfunTtsError('StepFun returned a non-WAV or invalid audio response.', { code: 'invalid_audio_format' });
      }
      return audio;
    });
  }
}
