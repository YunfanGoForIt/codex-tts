import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { applyPcmGainDb, normalizePcmWav } from './wav.js';
import { MediaController } from './media-controller.js';
import { AudioOutputDetector } from './audio-output-detector.js';

function runProcess(command, args, { stdin, cwd, onStart, spawnImpl = spawn } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(command, args, {
      cwd,
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    onStart?.(child);
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 2000) stderr += chunk;
    });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with code ${code}: ${stderr.trim().slice(0, 500)}`));
    });
    if (stdin) child.stdin.end(stdin);
    else child.stdin.end();
  });
}

export class AudioPlayer {
  constructor(config, {
    logger,
    platform = process.platform,
    runProcessImpl = runProcess,
    mediaController,
    audioOutputDetector,
  } = {}) {
    this.config = config;
    this.logger = logger;
    this.platform = platform;
    this.runProcessImpl = runProcessImpl;
    this.resolvedPlayer = config.player === 'auto' ? '' : config.player;
    this.pythonScript = path.join(config.projectRoot, 'scripts', 'play-wav.py');
    this.powerShellScript = path.join(config.projectRoot, 'scripts', 'play-wav.ps1');
    this.tempAudioDir = path.join(os.tmpdir(), 'codex-mosi-tts');
    this.activeChildren = new Set();
    this.mediaController = mediaController || new MediaController(config, { logger, platform });
    this.audioOutputDetector = audioOutputDetector || new AudioOutputDetector(config, { logger, platform });
  }

  async runTracked(command, args, options = {}) {
    let activeChild;
    try {
      await this.runProcessImpl(command, args, {
        ...options,
        onStart: (child) => {
          activeChild = child;
          this.activeChildren.add(child);
        },
      });
    } finally {
      if (activeChild) this.activeChildren.delete(activeChild);
    }
  }

  stop() {
    for (const child of this.activeChildren) {
      try {
        child.kill();
      } catch {
        // The child may have exited between iteration and kill.
      }
    }
    this.activeChildren.clear();
    this.mediaController.stop();
  }

  pauseOtherMedia() {
    return this.mediaController.pausePlaying();
  }

  resumeOtherMedia(handle) {
    return this.mediaController.resume(handle);
  }

  async hasAudioOutput(options) {
    if (!this.config.playbackEnabled || this.config.player === 'none') return false;
    return this.audioOutputDetector.isAvailable(options);
  }

  async cleanupStaleAudio({ olderThanMs = 0 } = {}) {
    await fs.mkdir(this.tempAudioDir, { recursive: true });
    const now = Date.now();
    const entries = await fs.readdir(this.tempAudioDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !/^speech-.*\.wav$/i.test(entry.name)) continue;
      const audioPath = path.join(this.tempAudioDir, entry.name);
      try {
        const stat = await fs.stat(audioPath);
        if (now - stat.mtimeMs >= olderThanMs) await fs.rm(audioPath, { force: true });
      } catch (error) {
        this.logger?.warn('stale_audio_cleanup_failed', { reason: error.code || error.name });
      }
    }
  }

  async check() {
    if (!this.config.playbackEnabled || this.config.player === 'none') return 'none';

    if (this.platform === 'darwin') {
      if (!['auto', 'afplay'].includes(this.config.player)) {
        throw new Error(`TTS_PLAYER=${this.config.player} is not available on macOS; use auto, afplay, or none.`);
      }
      await this.runProcessImpl(this.config.afplayCommand, ['-h'], { cwd: this.config.projectRoot });
      this.resolvedPlayer = 'afplay';
      return 'afplay';
    }

    if (this.platform !== 'win32') {
      throw new Error(`Audio playback is not supported on ${this.platform}. Use Windows or macOS.`);
    }
    if (this.config.player === 'afplay') {
      throw new Error('TTS_PLAYER=afplay is only available on macOS.');
    }
    if (Math.abs(this.config.playbackRate - 1) > 0.001) {
      if (this.config.player === 'python') throw new Error('TTS_PLAYBACK_RATE requires the PowerShell player on Windows.');
      this.resolvedPlayer = 'powershell';
      return 'powershell';
    }
    if (this.config.player === 'powershell') return 'powershell';
    try {
      await this.runProcessImpl(this.config.pythonCommand, ['-c', 'import winsound'], { cwd: this.config.projectRoot });
      this.resolvedPlayer = 'python';
      return 'python';
    } catch (error) {
      if (this.config.player === 'python') throw error;
      this.resolvedPlayer = 'powershell';
      return 'powershell';
    }
  }

  async play(audio) {
    if (!this.config.playbackEnabled || this.config.player === 'none') return;
    if (!Buffer.isBuffer(audio) || audio.length === 0) throw new Error('Audio buffer is empty.');

    const normalizedAudio = normalizePcmWav(audio);
    const playableAudio = applyPcmGainDb(normalizedAudio, this.config.playbackGainDb);
    const player = this.resolvedPlayer || await this.check();
    try {
      if (player === 'python') {
        await this.runTracked(this.config.pythonCommand, [this.pythonScript], { stdin: playableAudio, cwd: this.config.projectRoot });
      } else if (player === 'afplay') {
        await this.playWithAfplay(playableAudio);
      } else {
        await this.playWithPowerShell(playableAudio);
      }
      this.resolvedPlayer = player;
    } catch (error) {
      if (this.platform !== 'win32' || this.config.player !== 'auto' || player !== 'python') throw error;
      this.logger?.warn('python_player_failed_using_powershell', { reason: error.name || 'Error' });
      await this.playWithPowerShell(playableAudio);
      this.resolvedPlayer = 'powershell';
    }
  }

  async withTemporaryAudio(audio, callback) {
    await fs.mkdir(this.tempAudioDir, { recursive: true });
    const audioPath = path.join(this.tempAudioDir, `speech-${Date.now()}-${randomUUID()}.wav`);
    await fs.writeFile(audioPath, audio);
    try {
      await callback(audioPath);
    } finally {
      await fs.rm(audioPath, { force: true });
    }
  }

  async playWithPowerShell(audio) {
    await this.withTemporaryAudio(audio, (audioPath) => this.runTracked('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      this.powerShellScript,
      '-Path',
      audioPath,
      '-Rate',
      String(this.config.playbackRate),
    ], { cwd: this.config.projectRoot }));
  }

  async playWithAfplay(audio) {
    await this.withTemporaryAudio(audio, (audioPath) => this.runTracked(this.config.afplayCommand, [
      '-r',
      String(this.config.playbackRate),
      audioPath,
    ], { cwd: this.config.projectRoot }));
  }
}
