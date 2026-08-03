import { chunkSpeechText, toSpeechText } from './text.js';
import { inspectWav } from './wav.js';

export class SpeechQueue {
  constructor({ client, player, summarizer, config, logger }) {
    this.client = client;
    this.player = player;
    this.summarizer = summarizer;
    this.config = config;
    this.logger = logger;
    this.queue = [];
    this.running = false;
    this.idleWaiters = [];
  }

  enqueue({ phase, message, sessionId = '', timestamp = '' }) {
    const clean = toSpeechText(message);
    if (!clean) return false;

    this.queue.push({ phase, clean, sessionId, timestamp, enqueuedAt: Date.now() });
    this.logger.info('speech_queued', { phase, sourceChars: clean.length, pending: this.queue.length });
    void this.pump();
    return true;
  }

  async pump() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length) {
        let mediaPauseAttempted = false;
        let mediaHandle = null;
        try {
          while (this.queue.length) {
            const item = this.queue.shift();
            try {
              const audioOutputAvailable = typeof this.player.hasAudioOutput !== 'function'
                || await this.player.hasAudioOutput();
              if (!audioOutputAvailable) {
                this.logger.info('speech_skipped_no_audio_output', {
                  phase: item.phase,
                  sourceChars: item.clean.length,
                  queueWaitMs: Date.now() - item.enqueuedAt,
                });
                continue;
              }
              let speechText = item.clean;
              if (item.phase === 'final_answer' && this.summarizer) {
                const summaryStartedAt = Date.now();
                const summary = await this.summarizer.summarize(speechText);
                speechText = summary.text;
                this.logger.info('final_summary_ready', {
                  provider: summary.provider,
                  model: summary.model || '',
                  sourceChars: summary.sourceChars,
                  summaryChars: speechText.length,
                  summaryMs: Date.now() - summaryStartedAt,
                });
              }
              const prefix = item.phase === 'final_answer' ? this.config.finalPrefix : this.config.commentaryPrefix;
              const chunks = chunkSpeechText(`${prefix || ''}${speechText}`, this.config.maxCharsPerRequest);
              if (chunks.length === 0) continue;
              const eventMs = Date.parse(item.timestamp || '');
              this.logger.info('speech_started', {
                phase: item.phase,
                chars: speechText.length,
                chunks: chunks.length,
                queueWaitMs: Date.now() - item.enqueuedAt,
                eventAgeMs: Number.isFinite(eventMs) ? Math.max(0, Date.now() - eventMs) : 0,
              });
              for (let index = 0; index < chunks.length; index += 1) {
                const chunk = chunks[index];
                this.logger.info('speech_synthesizing', { phase: item.phase, chunk: index + 1, chunks: chunks.length, chars: chunk.length });
                const synthesisStartedAt = Date.now();
                const audio = await this.client.synthesize(chunk);
                const synthesisMs = Date.now() - synthesisStartedAt;
                const wav = inspectWav(audio);
                if (!mediaPauseAttempted) {
                  mediaPauseAttempted = true;
                  mediaHandle = await this.player.pauseOtherMedia();
                }
                const playbackStartedAt = Date.now();
                await this.player.play(audio);
                this.logger.info('speech_chunk_played', {
                  phase: item.phase,
                  chunk: index + 1,
                  chunks: chunks.length,
                  synthesisMs,
                  playbackMs: Date.now() - playbackStartedAt,
                  audioDurationMs: wav.durationMs || 0,
                  audioFormat: wav.audioFormat || 0,
                });
              }
              this.logger.info('speech_played', { phase: item.phase, chunks: chunks.length });
            } catch (error) {
              this.logger.error('speech_failed', {
                phase: item.phase,
                status: error.status || 0,
                code: error.code || '',
                reason: error.name || 'Error',
              });
            }
          }
        } finally {
          if (mediaPauseAttempted) await this.player.resumeOtherMedia(mediaHandle);
        }
        // enqueue() may run while media restoration is in flight. Re-check the
        // queue under the same pump before declaring it idle.
      }
    } finally {
      this.running = false;
      if (this.queue.length) {
        void this.pump();
      } else {
        for (const resolve of this.idleWaiters.splice(0)) resolve();
      }
    }
  }

  onIdle() {
    if (!this.running && this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }
}
