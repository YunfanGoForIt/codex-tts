import { chunkSpeechText, toSpeechText } from './text.js';
import { inspectWav } from './wav.js';

export class SpeechQueue {
  constructor({ client, player, config, logger }) {
    this.client = client;
    this.player = player;
    this.config = config;
    this.logger = logger;
    this.queue = [];
    this.running = false;
    this.idleWaiters = [];
  }

  enqueue({ phase, message, sessionId = '', timestamp = '' }) {
    const clean = toSpeechText(message);
    if (!clean) return false;

    const prefix = phase === 'final_answer' ? this.config.finalPrefix : this.config.commentaryPrefix;
    const chunks = chunkSpeechText(`${prefix || ''}${clean}`, this.config.maxCharsPerRequest);
    this.queue.push({ phase, chunks, sessionId, timestamp, enqueuedAt: Date.now() });
    this.logger.info('speech_queued', { phase, chunks: chunks.length, chars: clean.length, pending: this.queue.length });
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
              const eventMs = Date.parse(item.timestamp || '');
              this.logger.info('speech_started', {
                phase: item.phase,
                queueWaitMs: Date.now() - item.enqueuedAt,
                eventAgeMs: Number.isFinite(eventMs) ? Math.max(0, Date.now() - eventMs) : 0,
              });
              for (let index = 0; index < item.chunks.length; index += 1) {
                const chunk = item.chunks[index];
                this.logger.info('speech_synthesizing', { phase: item.phase, chunk: index + 1, chunks: item.chunks.length, chars: chunk.length });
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
                  chunks: item.chunks.length,
                  synthesisMs,
                  playbackMs: Date.now() - playbackStartedAt,
                  audioDurationMs: wav.durationMs || 0,
                  audioFormat: wav.audioFormat || 0,
                });
              }
              this.logger.info('speech_played', { phase: item.phase, chunks: item.chunks.length });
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
          await this.player.resumeOtherMedia(mediaHandle);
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
