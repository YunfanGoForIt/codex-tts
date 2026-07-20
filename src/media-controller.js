import path from 'node:path';
import { spawn } from 'node:child_process';

function waitForProtocolLine(child, timeoutMs) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => finish(new Error('Timed out waiting for media control.')), timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      child.stdout.off('data', onStdout);
      child.stderr.off('data', onStderr);
      child.off('error', onError);
      child.off('close', onClose);
    };
    const finish = (error, value) => {
      cleanup();
      if (error) reject(error);
      else resolve(value);
    };
    const onStdout = (chunk) => {
      stdout += chunk;
      if (stdout.length > 16_384) {
        finish(new Error('Media control returned too much output.'));
        return;
      }
      const newline = stdout.indexOf('\n');
      if (newline >= 0) finish(null, stdout.slice(0, newline).trim());
    };
    const onStderr = (chunk) => {
      if (stderr.length < 2_000) stderr += chunk;
    };
    const onError = (error) => finish(error);
    const onClose = (code) => finish(new Error(`Media control exited with code ${code}: ${stderr.trim().slice(0, 300)}`));

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', onStdout);
    child.stderr.on('data', onStderr);
    child.once('error', onError);
    child.once('close', onClose);
  });
}

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(false), timeoutMs);
    const finish = (exited) => {
      clearTimeout(timer);
      child.off('close', onClose);
      child.off('error', onError);
      resolve(exited);
    };
    const onClose = () => finish(true);
    const onError = () => finish(false);
    child.once('close', onClose);
    child.once('error', onError);
  });
}

export class MediaController {
  constructor(config, { logger, spawnImpl = spawn, platform = process.platform } = {}) {
    this.config = config;
    this.logger = logger;
    this.spawnImpl = spawnImpl;
    this.platform = platform;
    this.windowsScript = path.join(config.projectRoot, 'scripts', 'media-interrupt.ps1');
    this.macosHelper = path.join(config.projectRoot, 'scripts', 'media-interrupt-macos.js');
    this.active = new Set();
  }

  command() {
    if (this.platform === 'win32') {
      return {
        executable: 'powershell.exe',
        args: [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-STA',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          this.windowsScript,
          '-MaxHoldMilliseconds',
          String(this.config.mediaPauseMaxMs),
        ],
      };
    }
    if (this.platform === 'darwin') {
      return {
        executable: process.execPath,
        args: [
          this.macosHelper,
          '--max-hold-ms',
          String(this.config.mediaPauseMaxMs),
          '--apps',
          this.config.macosMediaApps.join(','),
        ],
      };
    }
    return null;
  }

  async pausePlaying() {
    if (!this.config.pauseOtherMedia) return null;
    const command = this.command();
    if (!command) {
      this.logger?.warn('other_media_pause_unsupported', { platform: this.platform });
      return null;
    }

    const child = this.spawnImpl(command.executable, command.args, {
      cwd: this.config.projectRoot,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.on('error', () => {});

    try {
      const line = await waitForProtocolLine(child, this.config.mediaControlTimeoutMs);
      const result = JSON.parse(line);
      if (result.status !== 'ready') throw new Error(`Media control was not ready (${result.reason || 'unknown'}).`);

      const handle = {
        child,
        paused: Number(result.paused) || 0,
        sources: Array.isArray(result.sources) ? result.sources : [],
        released: false,
      };
      this.active.add(handle);
      child.once('close', () => this.active.delete(handle));

      if (handle.paused === 0) {
        await this.resume(handle);
        return null;
      }
      this.logger?.info('other_media_paused', { sessions: handle.paused, sources: handle.sources });
      return handle;
    } catch (error) {
      child.stdin.end();
      const exited = await waitForExit(child, this.config.mediaControlTimeoutMs);
      if (!exited && child.exitCode === null) child.kill();
      this.logger?.warn('other_media_pause_failed', { reason: error.name || 'Error' });
      return null;
    }
  }

  async resume(handle) {
    if (!handle || handle.released) return;
    handle.released = true;

    if (handle.child.exitCode === null && handle.child.signalCode === null) {
      handle.child.stdin.end('release\n');
      const exited = await waitForExit(handle.child, this.config.mediaControlTimeoutMs);
      if (!exited && handle.child.exitCode === null) {
        handle.child.kill();
        this.logger?.warn('other_media_resume_timeout', { sessions: handle.paused });
      }
    }
    this.active.delete(handle);
    if (handle.paused > 0) this.logger?.info('other_media_resumed', { sessions: handle.paused, sources: handle.sources });
  }

  stop() {
    for (const handle of [...this.active]) void this.resume(handle);
  }
}
