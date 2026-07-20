import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPcmGainDb, inspectWav, normalizePcmWav } from '../src/wav.js';

test('inspectWav reports PCM metadata and duration', () => {
  const audio = Buffer.alloc(44 + 48_000);
  audio.write('RIFF', 0, 'ascii');
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write('WAVE', 8, 'ascii');
  audio.write('fmt ', 12, 'ascii');
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(24_000, 24);
  audio.writeUInt32LE(48_000, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write('data', 36, 'ascii');
  audio.writeUInt32LE(48_000, 40);
  assert.deepEqual(inspectWav(audio), {
    valid: true,
    riff: 'RIFF',
    wave: 'WAVE',
    bytes: 48_044,
    audioFormat: 1,
    channels: 1,
    sampleRate: 24_000,
    byteRate: 48_000,
    blockAlign: 2,
    bitsPerSample: 16,
    dataOffset: 44,
    dataBytes: 48_000,
    durationMs: 1000,
  });
});

test('normalizePcmWav resamples 24 kHz PCM to a Windows-friendly 48 kHz without changing duration', () => {
  const audio = Buffer.alloc(44 + 48_000);
  audio.write('RIFF', 0, 'ascii');
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write('WAVE', 8, 'ascii');
  audio.write('fmt ', 12, 'ascii');
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(24_000, 24);
  audio.writeUInt32LE(48_000, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write('data', 36, 'ascii');
  audio.writeUInt32LE(48_000, 40);
  const normalized = inspectWav(normalizePcmWav(audio));
  assert.equal(normalized.sampleRate, 48_000);
  assert.equal(normalized.byteRate, 96_000);
  assert.equal(normalized.durationMs, 1000);
  assert.equal(normalized.dataBytes, 96_000);
});

function sampleWav(samples) {
  const audio = Buffer.alloc(44 + (samples.length * 2));
  audio.write('RIFF', 0, 'ascii');
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write('WAVE', 8, 'ascii');
  audio.write('fmt ', 12, 'ascii');
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(48_000, 24);
  audio.writeUInt32LE(96_000, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write('data', 36, 'ascii');
  audio.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((sample, index) => audio.writeInt16LE(sample, 44 + (index * 2)));
  return audio;
}

test('applyPcmGainDb raises PCM16 speech samples without mutating the source', () => {
  const audio = sampleWav([-10_000, 0, 10_000]);
  const louder = applyPcmGainDb(audio, 6);
  assert.deepEqual([
    louder.readInt16LE(44),
    louder.readInt16LE(46),
    louder.readInt16LE(48),
  ], [-19_953, 0, 19_953]);
  assert.deepEqual([
    audio.readInt16LE(44),
    audio.readInt16LE(46),
    audio.readInt16LE(48),
  ], [-10_000, 0, 10_000]);
});

test('applyPcmGainDb limits positive gain to the configured peak ceiling', () => {
  const audio = sampleWav([-20_000, 20_000]);
  const louder = applyPcmGainDb(audio, 12, -1);
  const expectedCeiling = Math.round(32767 * (10 ** (-1 / 20)));
  assert.equal(Math.abs(louder.readInt16LE(44)), expectedCeiling);
  assert.equal(louder.readInt16LE(46), expectedCeiling);
});

test('applyPcmGainDb never lowers already-hot audio when positive gain is requested', () => {
  const audio = sampleWav([-32_000, 32_000]);
  assert.equal(applyPcmGainDb(audio, 4), audio);
  assert.equal(applyPcmGainDb(audio, 0), audio);
});
