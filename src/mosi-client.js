import { setTimeout as delay } from 'node:timers/promises';
import { inspectWav } from './wav.js';

export class MosiError extends Error {
  constructor(message, { status = 0, code = '', retryable = false, retryAfterMs = 0 } = {}) {
    super(message);
    this.name = 'MosiError';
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
    // Do not include arbitrary response bodies in logs or errors.
  }
  const error = details?.error || details;
  const code = String(error?.code || '');
  const message = String(error?.message || `Mosi request failed with HTTP ${response.status}`);
  return new MosiError(message, {
    status: response.status,
    code,
    retryable: response.status === 429 || response.status >= 500,
    retryAfterMs: retryAfterMs(response),
  });
}

export class MosiClient {
  constructor(config, { fetchImpl = globalThis.fetch, logger } = {}) {
    this.config = config;
    this.fetch = fetchImpl;
    this.logger = logger;
    this.resolvedVoice = null;
    this.abortController = new AbortController();
  }

  requestSignal() {
    return AbortSignal.any([
      this.abortController.signal,
      AbortSignal.timeout(this.config.requestTimeoutMs),
    ]);
  }

  stop() {
    this.abortController.abort(new Error('Mosi client stopped'));
  }

  headers(accept = 'application/json') {
    return {
      Authorization: `Bearer ${this.config.apiKey}`,
      Accept: accept,
    };
  }

  async requestWithRetry(operation, task) {
    let attempt = 0;
    while (true) {
      try {
        return await task();
      } catch (error) {
        if (this.abortController.signal.aborted) throw error;
        const retryable = error instanceof MosiError ? error.retryable : true;
        if (!retryable || attempt >= this.config.retryLimit) throw error;
        const waitMs = error.retryAfterMs || Math.min(15_000, 700 * (2 ** attempt));
        attempt += 1;
        this.logger?.warn('mosi_retry', { operation, attempt, waitMs, status: error.status || 0, code: error.code || '' });
        await delay(waitMs);
      }
    }
  }

  async listVoices({ limit = 100, status = 'ready' } = {}) {
    const url = new URL('/v1/audio/voices', this.config.apiBaseUrl);
    url.searchParams.set('limit', String(limit));
    if (status) url.searchParams.set('status', status);

    return this.requestWithRetry('list_voices', async () => {
      const response = await this.fetch(url, {
        headers: this.headers(),
        signal: this.requestSignal(),
      });
      if (!response.ok) throw await responseError(response);
      const body = await response.json();
      return Array.isArray(body?.data) ? body.data : [];
    });
  }

  async resolveVoice() {
    if (this.resolvedVoice) return this.resolvedVoice;
    if (this.config.voiceId) {
      this.resolvedVoice = { id: this.config.voiceId, name: this.config.voiceName || '' };
      return this.resolvedVoice;
    }

    let voices = await this.listVoices({ status: 'ready' });
    if (voices.length === 0) voices = await this.listVoices({ status: '' });
    if (voices.length === 0) {
      throw new MosiError('No Mosi voice is available. Add MOSI_VOICE_ID to .env or create a voice in Mosi.');
    }

    const wanted = this.config.voiceName.trim().toLowerCase();
    const voice = wanted
      ? voices.find((item) => String(item.name || '').toLowerCase() === wanted)
        || voices.find((item) => String(item.name || '').toLowerCase().includes(wanted))
      : voices[0];

    if (!voice) throw new MosiError(`No Mosi voice matched MOSI_VOICE_NAME=${this.config.voiceName}`);
    this.resolvedVoice = { id: voice.id, name: voice.name || '' };
    return this.resolvedVoice;
  }

  async synthesize(text) {
    const voice = await this.resolveVoice();
    const url = new URL('/v1/audio/speech', this.config.apiBaseUrl);
    const payload = {
      model: this.config.model,
      input: text,
      voice_id: voice.id,
      response_format: 'wav',
      delivery_method: 'audio',
    };

    return this.requestWithRetry('synthesize', async () => {
      let response = await this.fetch(url, {
        method: 'POST',
        headers: {
          ...this.headers('audio/wav'),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: this.requestSignal(),
      });
      if (!response.ok) throw await responseError(response);

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('json')) {
        const body = await response.json();
        if (!body?.url) throw new MosiError('Mosi returned JSON without an audio URL.');
        response = await this.fetch(body.url, { signal: this.requestSignal() });
        if (!response.ok) throw await responseError(response);
      }

      const audioType = (response.headers.get('content-type') || '').toLowerCase();
      if (audioType && !audioType.includes('audio/wav') && !audioType.includes('audio/x-wav') && !audioType.includes('octet-stream')) {
        throw new MosiError(`Mosi returned an unsupported audio content type: ${audioType}`, { code: 'invalid_audio_format' });
      }
      const announcedLength = Number(response.headers.get('content-length'));
      if (Number.isFinite(announcedLength) && announcedLength > this.config.maxAudioBytes) {
        throw new MosiError('Mosi audio response exceeds MOSI_MAX_AUDIO_BYTES.', { code: 'audio_too_large' });
      }
      const audio = Buffer.from(await response.arrayBuffer());
      const wav = inspectWav(audio);
      if (!wav.valid) {
        throw new MosiError('Mosi returned a non-WAV or invalid audio response.', { code: 'invalid_audio_format' });
      }
      if (audio.length > this.config.maxAudioBytes) {
        throw new MosiError('Mosi audio response exceeds MOSI_MAX_AUDIO_BYTES.', { code: 'audio_too_large' });
      }
      return audio;
    });
  }
}
