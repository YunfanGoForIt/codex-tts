import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { toSpeechText } from './text.js';

async function walkJsonl(root) {
  const files = [];
  const stack = [root];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(current, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(fullPath);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(fullPath);
    }
  }
  return files;
}

function newDecoder() {
  return new StringDecoder('utf8');
}

export class CodexWatcher {
  constructor({
    sessionsDir,
    phases,
    threadSources = new Set(['user', 'automation']),
    pollIntervalMs = 600,
    rescanIntervalMs = 3000,
    forkSettleMs = 1800,
    logger,
    onMessage,
  }) {
    this.sessionsDir = sessionsDir;
    this.phases = phases;
    this.threadSources = threadSources;
    this.pollIntervalMs = pollIntervalMs;
    this.rescanIntervalMs = rescanIntervalMs;
    this.forkSettleMs = forkSettleMs;
    this.logger = logger;
    this.onMessage = onMessage;
    this.trackers = new Map();
    this.watcher = null;
    this.pollTimer = null;
    this.rescanTimer = null;
    this.stopped = true;
    this.seen = new Map();
    this.startedAtMs = 0;
    this.historyGraceMs = 10_000;
    this.dedupeWindowMs = 5_000;
  }

  async start() {
    this.stopped = false;
    this.startedAtMs = Date.now();

    const existing = await walkJsonl(this.sessionsDir);
    await Promise.all(existing.map((file) => this.addFile(file, true)));
    await this.attachFilesystemWatcher();

    this.pollTimer = setInterval(() => void this.pollAll(), this.pollIntervalMs);
    this.rescanTimer = setInterval(() => void this.rescan(), this.rescanIntervalMs);
    this.logger.info('codex_watcher_started', { files: this.trackers.size, sessionsDir: this.sessionsDir });
  }

  async attachFilesystemWatcher() {
    if (this.stopped || this.watcher) return;
    try {
      const stat = await fsp.stat(this.sessionsDir);
      if (!stat.isDirectory()) return;
      this.watcher = fs.watch(this.sessionsDir, { recursive: true }, (_event, filename) => {
        if (!filename || !String(filename).endsWith('.jsonl')) return;
        const file = path.resolve(this.sessionsDir, String(filename));
        void this.handleChangedFile(file);
      });
      this.watcher.on('error', (error) => {
        this.logger.warn('filesystem_watch_error', { reason: error.code || error.name });
        this.watcher?.close();
        this.watcher = null;
      });
    } catch (error) {
      if (error.code !== 'ENOENT') this.logger.warn('recursive_watch_unavailable', { reason: error.code || error.name });
    }
  }

  async stop() {
    this.stopped = true;
    this.watcher?.close();
    this.watcher = null;
    clearInterval(this.pollTimer);
    clearInterval(this.rescanTimer);
  }

  async addFile(file, startAtEnd) {
    if (this.trackers.has(file)) return this.trackers.get(file);
    let stat;
    try {
      stat = await fsp.stat(file);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    const tracker = {
      file,
      position: startAtEnd ? stat.size : 0,
      pending: '',
      decoder: newDecoder(),
      classification: 'pending',
      sessionId: '',
      sessionMetaSeen: false,
      skipForkHistory: !startAtEnd,
      forkedFromId: '',
      forkLastGrowthAt: 0,
      forkSkippedBytes: 0,
      reading: false,
      rerun: false,
    };
    this.trackers.set(file, tracker);
    if (!startAtEnd) await this.readTracker(tracker);
    else await this.classifyExisting(tracker);
    return tracker;
  }

  async classifyExisting(tracker) {
    const handle = await fsp.open(tracker.file, 'r');
    try {
      const parts = [];
      let position = 0;
      while (true) {
        const buffer = Buffer.allocUnsafe(64 * 1024);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
        if (bytesRead === 0) break;
        const chunk = buffer.subarray(0, bytesRead);
        const newline = chunk.indexOf(0x0a);
        if (newline >= 0) {
          parts.push(chunk.subarray(0, newline));
          this.processLine(tracker, Buffer.concat(parts).toString('utf8').replace(/\r$/, ''));
          return;
        }
        parts.push(chunk);
        position += bytesRead;
      }

      // The metadata line may still be in-flight. Re-read from byte zero on the
      // next poll instead of leaving this tracker permanently unclassified.
      tracker.position = 0;
      tracker.pending = '';
      tracker.decoder = newDecoder();
    } finally {
      await handle.close();
    }
  }

  async handleChangedFile(file) {
    const tracker = this.trackers.get(file) || await this.addFile(file, false);
    if (tracker) await this.readTracker(tracker);
  }

  async rescan() {
    if (this.stopped) return;
    try {
      await this.attachFilesystemWatcher();
      const files = await walkJsonl(this.sessionsDir);
      for (const file of files) {
        if (!this.trackers.has(file)) await this.addFile(file, false);
      }
    } catch (error) {
      this.logger.warn('session_rescan_failed', { reason: error.code || error.name });
    }
  }

  async pollAll() {
    if (this.stopped) return;
    await Promise.all([...this.trackers.values()].map((tracker) => this.readTracker(tracker)));
  }

  async readTracker(tracker) {
    if (tracker.classification === 'ignored') return;
    if (tracker.reading) {
      tracker.rerun = true;
      return;
    }
    tracker.reading = true;
    try {
      do {
        tracker.rerun = false;
        if (tracker.classification === 'fork_history') {
          await this.settleForkHistory(tracker);
          continue;
        }
        let stat;
        try {
          stat = await fsp.stat(tracker.file);
        } catch (error) {
          if (error.code === 'ENOENT') break;
          throw error;
        }
        if (stat.size < tracker.position) {
          tracker.position = 0;
          tracker.pending = '';
          tracker.decoder = newDecoder();
          tracker.classification = 'pending';
          tracker.sessionId = '';
          tracker.sessionMetaSeen = false;
          tracker.forkedFromId = '';
          tracker.forkLastGrowthAt = 0;
          tracker.forkSkippedBytes = 0;
        }
        if (stat.size === tracker.position) continue;

        const handle = await fsp.open(tracker.file, 'r');
        try {
          while (tracker.position < stat.size) {
            const length = Math.min(256 * 1024, stat.size - tracker.position);
            const buffer = Buffer.allocUnsafe(length);
            const { bytesRead } = await handle.read(buffer, 0, length, tracker.position);
            if (bytesRead === 0) break;
            tracker.position += bytesRead;
            tracker.pending += tracker.decoder.write(buffer.subarray(0, bytesRead));
            const lines = tracker.pending.split('\n');
            tracker.pending = lines.pop();
            for (const line of lines) this.processLine(tracker, line.replace(/\r$/, ''));
          }
        } finally {
          await handle.close();
        }
        if (tracker.classification === 'fork_history') {
          tracker.forkSkippedBytes = Math.max(tracker.forkSkippedBytes, tracker.position);
          tracker.forkLastGrowthAt = Date.now();
        }
      } while (tracker.rerun);
    } catch (error) {
      this.logger.warn('session_read_failed', { reason: error.code || error.name });
    } finally {
      tracker.reading = false;
    }
  }

  async settleForkHistory(tracker) {
    let stat;
    try {
      stat = await fsp.stat(tracker.file);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }

    const now = Date.now();
    const quietForMs = now - tracker.forkLastGrowthAt;
    if (stat.size > tracker.position) {
      if (quietForMs >= this.forkSettleMs) {
        // The inherited snapshot was already quiet before this append, so the
        // newly appended bytes belong to the live fork and must be processed.
        this.finishForkHistory(tracker);
        tracker.rerun = true;
        return;
      }

      tracker.forkSkippedBytes += stat.size - tracker.position;
      tracker.position = stat.size;
      tracker.pending = '';
      tracker.decoder = newDecoder();
      tracker.forkLastGrowthAt = now;
      return;
    }

    if (quietForMs >= this.forkSettleMs) this.finishForkHistory(tracker);
  }

  finishForkHistory(tracker) {
    tracker.classification = 'root';
    tracker.pending = '';
    tracker.decoder = newDecoder();
    this.logger.info('fork_history_skipped', {
      sessionId: tracker.sessionId,
      skippedBytes: tracker.forkSkippedBytes,
    });
  }

  processLine(tracker, line) {
    if (!line) return;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      this.logger.debug('session_line_parse_failed', { file: path.basename(tracker.file) });
      return;
    }

    if (event.type === 'session_meta') {
      // Forked subagent rollouts contain their own session_meta first and then
      // a copied root-thread session_meta. Only the first metadata record
      // belongs to this file; later records are history and must not change
      // its identity or turn an ignored subagent file back into a root file.
      if (tracker.sessionMetaSeen) return;
      tracker.sessionMetaSeen = true;
      tracker.sessionId = event.payload?.session_id || event.payload?.id || '';
      const source = event.payload?.thread_source;
      tracker.forkedFromId = event.payload?.forked_from_id || '';
      if (!this.threadSources.has(source)) {
        tracker.classification = 'ignored';
      } else if (tracker.skipForkHistory && tracker.forkedFromId) {
        // A user-visible fork is written as a new file containing a rewritten
        // copy of its parent's full history. Those copied records receive fresh
        // timestamps, so timestamp-based history filtering cannot distinguish
        // them from live messages. Absorb the initial file growth instead.
        tracker.classification = 'fork_history';
        tracker.forkLastGrowthAt = Date.now();
        tracker.forkSkippedBytes = tracker.position;
      } else {
        tracker.classification = 'root';
      }
      return;
    }
    if (tracker.classification !== 'root') return;

    let phase = '';
    let message = '';
    let shape = '';
    if (event.type === 'event_msg' && event.payload?.type === 'agent_message') {
      phase = event.payload.phase;
      message = event.payload.message;
      shape = 'event_msg';
    } else if (
      event.type === 'response_item'
      && event.payload?.type === 'message'
      && event.payload?.role === 'assistant'
    ) {
      phase = event.payload.phase;
      message = Array.isArray(event.payload.content)
        ? event.payload.content
          .filter((item) => item?.type === 'output_text' && typeof item.text === 'string')
          .map((item) => item.text)
          .join('\n')
        : '';
      shape = 'response_item';
    }
    if (!this.phases.has(phase) || typeof message !== 'string' || !message.trim()) return;

    const eventMs = Date.parse(event.timestamp || '');
    if (Number.isFinite(eventMs) && eventMs < this.startedAtMs - this.historyGraceMs) return;

    // Codex commonly writes the same visible response twice: first as an
    // event_msg and then as a response_item that may contain extra directives
    // or citation payloads. Deduplicate what would actually be spoken instead
    // of comparing the raw records byte-for-byte.
    const speechText = toSpeechText(message);
    if (!speechText) return;
    const dedupeKey = `${tracker.sessionId}\u0000${phase}\u0000${speechText}`;
    const previous = this.seen.get(dedupeKey);
    const receivedAt = Date.now();
    if (previous && receivedAt - previous < this.dedupeWindowMs) return;

    try {
      this.onMessage({ phase, message, sessionId: tracker.sessionId, timestamp: event.timestamp, file: tracker.file });
    } catch (error) {
      this.logger.error('message_dispatch_failed', { phase, reason: error.name || 'Error' });
      return;
    }

    this.seen.set(dedupeKey, receivedAt);
    if (this.seen.size > 2000) this.seen.delete(this.seen.keys().next().value);
    this.logger.info('codex_message_received', { phase, shape, chars: message.length, sessionId: tracker.sessionId });
  }
}
