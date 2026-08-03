import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AudioOutputDetector,
  macosHasActiveAudioOutput,
  windowsHasActiveAudioOutput,
} from '../src/audio-output-detector.js';

function config(overrides = {}) {
  return {
    requireAudioOutput: true,
    audioOutputCacheMs: 2_000,
    audioOutputCheckTimeoutMs: 3_000,
    ...overrides,
  };
}

test('Windows output detection requires an active render endpoint', () => {
  assert.equal(windowsHasActiveAudioOutput(`
    DeviceState    REG_DWORD    0x4
    DeviceState    REG_DWORD    0x8
    DeviceState    REG_DWORD    0x10000004
  `), false);
  assert.equal(windowsHasActiveAudioOutput(`
    DeviceState    REG_DWORD    0x8
    DeviceState    REG_DWORD    0x1
  `), true);
});

test('macOS output detection recognizes connected output devices', () => {
  assert.equal(macosHasActiveAudioOutput(JSON.stringify({ SPAudioDataType: [] })), false);
  assert.equal(macosHasActiveAudioOutput(JSON.stringify({
    SPAudioDataType: [{
      _items: [{
        _name: 'MacBook Pro Speakers',
        coreaudio_device_output: 'spaudio_yes',
        coreaudio_default_audio_output_device: 'spaudio_yes',
      }],
    }],
  })), true);
});

test('audio output detection caches state briefly and fails open on OS query errors', async () => {
  let calls = 0;
  let now = 100;
  const detector = new AudioOutputDetector(config(), {
    platform: 'win32',
    now: () => now,
    runCommand: async () => {
      calls += 1;
      return { stdout: 'DeviceState    REG_DWORD    0x4', stderr: '' };
    },
  });
  assert.equal(await detector.isAvailable(), false);
  now += 1_000;
  assert.equal(await detector.isAvailable(), false);
  assert.equal(calls, 1);

  const warnings = [];
  const failing = new AudioOutputDetector(config(), {
    platform: 'win32',
    logger: { warn(event) { warnings.push(event); } },
    runCommand: async () => { throw Object.assign(new Error('unavailable'), { code: 'EIO' }); },
  });
  assert.equal(await failing.isAvailable(), true);
  assert.deepEqual(warnings, ['audio_output_check_failed']);
});
