import { spawn } from 'node:child_process';

const WINDOWS_RENDER_KEY = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\MMDevices\\Audio\\Render';

function runCapture(command, args, { timeoutMs = 2_000, spawnImpl = spawn } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(command, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill();
      const error = new Error(`${command} timed out while checking audio output.`);
      error.code = 'ETIMEDOUT';
      finish(error);
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { if (stdout.length < 1024 * 1024) stdout += chunk; });
    child.stderr.on('data', (chunk) => { if (stderr.length < 4_000) stderr += chunk; });
    child.once('error', (error) => finish(error));
    child.once('close', (code) => {
      if (code === 0) finish(null, { stdout, stderr });
      else {
        const error = new Error(`${command} exited with code ${code}: ${stderr.trim().slice(0, 500)}`);
        error.code = `EXIT_${code}`;
        finish(error);
      }
    });
  });
}

export function windowsHasActiveAudioOutput(stdout) {
  const states = [...String(stdout).matchAll(/\bREG_DWORD\s+0x([0-9a-f]+)/gi)]
    .map((match) => Number.parseInt(match[1], 16));
  return states.some((state) => Number.isFinite(state) && (state & 1) === 1);
}

function affirmative(value) {
  return value === true
    || value === 1
    || /^(?:yes|true|spaudio_yes|1)$/i.test(String(value || '').trim());
}

function collectMacOutputFlags(value, flags) {
  if (Array.isArray(value)) {
    for (const item of value) collectMacOutputFlags(item, flags);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    const normalized = key.toLowerCase();
    if (normalized.includes('default_audio_output_device') && affirmative(item)) flags.defaultOutput = true;
    if (normalized.includes('device_output') && affirmative(item)) flags.output = true;
    collectMacOutputFlags(item, flags);
  }
}

export function macosHasActiveAudioOutput(stdout) {
  const flags = { defaultOutput: false, output: false };
  collectMacOutputFlags(JSON.parse(String(stdout)), flags);
  return flags.defaultOutput || flags.output;
}

export class AudioOutputDetector {
  constructor(config, {
    logger,
    platform = process.platform,
    runCommand = runCapture,
    now = () => Date.now(),
  } = {}) {
    this.config = config;
    this.logger = logger;
    this.platform = platform;
    this.runCommand = runCommand;
    this.now = now;
    this.cachedAt = 0;
    this.cachedAvailable = true;
  }

  async isAvailable({ fresh = false } = {}) {
    if (!this.config.requireAudioOutput) return true;
    const checkedAt = this.now();
    if (!fresh && this.cachedAt > 0 && checkedAt - this.cachedAt < this.config.audioOutputCacheMs) {
      return this.cachedAvailable;
    }

    try {
      let available;
      if (this.platform === 'win32') {
        const { stdout } = await this.runCommand('reg.exe', [
          'query',
          WINDOWS_RENDER_KEY,
          '/s',
          '/v',
          'DeviceState',
        ], { timeoutMs: this.config.audioOutputCheckTimeoutMs });
        available = windowsHasActiveAudioOutput(stdout);
      } else if (this.platform === 'darwin') {
        const { stdout } = await this.runCommand('/usr/sbin/system_profiler', [
          'SPAudioDataType',
          '-json',
        ], { timeoutMs: this.config.audioOutputCheckTimeoutMs });
        available = macosHasActiveAudioOutput(stdout);
      } else {
        return true;
      }
      this.cachedAt = checkedAt;
      this.cachedAvailable = available;
      return available;
    } catch (error) {
      // Detection is an optimization. A transient OS query failure should not
      // turn the companion permanently silent, so failures deliberately open.
      this.logger?.warn('audio_output_check_failed', { reason: error.code || error.name || 'Error' });
      return true;
    }
  }
}
