export function inspectWav(audio) {
  if (!Buffer.isBuffer(audio) || audio.length < 12) return { valid: false };
  const riff = audio.subarray(0, 4).toString('ascii');
  const wave = audio.subarray(8, 12).toString('ascii');
  if ((riff !== 'RIFF' && riff !== 'RF64') || wave !== 'WAVE') return { valid: false, riff, wave };

  const result = { valid: true, riff, wave, bytes: audio.length };
  let offset = 12;
  while (offset + 8 <= audio.length) {
    const id = audio.subarray(offset, offset + 4).toString('ascii');
    const size = audio.readUInt32LE(offset + 4);
    const dataOffset = offset + 8;
    if (dataOffset > audio.length) break;

    if (id === 'fmt ' && size >= 16 && dataOffset + 16 <= audio.length) {
      result.audioFormat = audio.readUInt16LE(dataOffset);
      result.channels = audio.readUInt16LE(dataOffset + 2);
      result.sampleRate = audio.readUInt32LE(dataOffset + 4);
      result.byteRate = audio.readUInt32LE(dataOffset + 8);
      result.blockAlign = audio.readUInt16LE(dataOffset + 12);
      result.bitsPerSample = audio.readUInt16LE(dataOffset + 14);
    } else if (id === 'data') {
      result.dataOffset = dataOffset;
      result.dataBytes = Math.min(size, Math.max(0, audio.length - dataOffset));
    }

    const next = dataOffset + size + (size % 2);
    if (next <= offset || next > audio.length) break;
    offset = next;
  }

  if (result.byteRate && Number.isFinite(result.dataBytes)) {
    result.durationMs = Math.round((result.dataBytes / result.byteRate) * 1000);
  }
  return result;
}

export function normalizePcmWav(audio, targetSampleRate = 48_000) {
  const info = inspectWav(audio);
  if (
    !info.valid
    || info.audioFormat !== 1
    || info.bitsPerSample !== 16
    || !info.channels
    || !info.sampleRate
    || !Number.isFinite(info.dataOffset)
    || !Number.isFinite(info.dataBytes)
    || info.sampleRate === targetSampleRate
  ) {
    return audio;
  }

  const frameBytes = info.channels * 2;
  const inputFrames = Math.floor(info.dataBytes / frameBytes);
  const outputFrames = Math.max(1, Math.round(inputFrames * targetSampleRate / info.sampleRate));
  const outputDataBytes = outputFrames * frameBytes;
  const output = Buffer.allocUnsafe(44 + outputDataBytes);

  output.write('RIFF', 0, 'ascii');
  output.writeUInt32LE(output.length - 8, 4);
  output.write('WAVE', 8, 'ascii');
  output.write('fmt ', 12, 'ascii');
  output.writeUInt32LE(16, 16);
  output.writeUInt16LE(1, 20);
  output.writeUInt16LE(info.channels, 22);
  output.writeUInt32LE(targetSampleRate, 24);
  output.writeUInt32LE(targetSampleRate * frameBytes, 28);
  output.writeUInt16LE(frameBytes, 32);
  output.writeUInt16LE(16, 34);
  output.write('data', 36, 'ascii');
  output.writeUInt32LE(outputDataBytes, 40);

  for (let outputFrame = 0; outputFrame < outputFrames; outputFrame += 1) {
    const sourcePosition = outputFrame * info.sampleRate / targetSampleRate;
    const lowerFrame = Math.min(inputFrames - 1, Math.floor(sourcePosition));
    const upperFrame = Math.min(inputFrames - 1, lowerFrame + 1);
    const fraction = sourcePosition - lowerFrame;
    for (let channel = 0; channel < info.channels; channel += 1) {
      const lowerOffset = info.dataOffset + ((lowerFrame * info.channels + channel) * 2);
      const upperOffset = info.dataOffset + ((upperFrame * info.channels + channel) * 2);
      const lower = audio.readInt16LE(lowerOffset);
      const upper = audio.readInt16LE(upperOffset);
      const sample = Math.max(-32768, Math.min(32767, Math.round(lower + ((upper - lower) * fraction))));
      output.writeInt16LE(sample, 44 + ((outputFrame * info.channels + channel) * 2));
    }
  }

  return output;
}

export function applyPcmGainDb(audio, gainDb = 0, ceilingDb = -1) {
  const info = inspectWav(audio);
  if (
    !info.valid
    || info.audioFormat !== 1
    || info.bitsPerSample !== 16
    || !Number.isFinite(info.dataOffset)
    || !Number.isFinite(info.dataBytes)
    || !Number.isFinite(gainDb)
    || gainDb === 0
  ) {
    return audio;
  }

  const end = info.dataOffset + (info.dataBytes - (info.dataBytes % 2));
  let peak = 0;
  for (let offset = info.dataOffset; offset < end; offset += 2) {
    peak = Math.max(peak, Math.abs(audio.readInt16LE(offset)));
  }
  if (peak === 0) return audio;

  const requestedGain = 10 ** (gainDb / 20);
  const ceiling = Math.round(32767 * (10 ** (ceilingDb / 20)));
  const effectiveGain = requestedGain > 1
    ? Math.max(1, Math.min(requestedGain, ceiling / peak))
    : requestedGain;
  if (Math.abs(effectiveGain - 1) < 1e-9) return audio;

  const output = Buffer.from(audio);
  for (let offset = info.dataOffset; offset < end; offset += 2) {
    const amplified = Math.round(audio.readInt16LE(offset) * effectiveGain);
    output.writeInt16LE(Math.max(-32768, Math.min(32767, amplified)), offset);
  }
  return output;
}
