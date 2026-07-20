#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { loadConfig, projectRoot } from '../src/env.js';
import { createLogger } from '../src/logger.js';
import { MosiClient } from '../src/mosi-client.js';
import { applyPcmGainDb, inspectWav, normalizePcmWav } from '../src/wav.js';

function safeFileName(value) {
  return value.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').replace(/[. ]+$/g, '') || 'voice';
}

function sampleText(name) {
  return `你好，这是${name}的音色试听。Codex 正在陪你一起工作，有新进展时，我会及时告诉你。`;
}

async function loadCandidates(inputPath) {
  let parsed;
  try {
    parsed = JSON.parse(await fs.readFile(inputPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(
        `Voice list not found: ${inputPath}. Copy voice-samples.config.example.json to voice-samples.config.json and add your Mosi voice IDs.`,
      );
    }
    throw new Error(`Invalid voice list ${inputPath}: ${error.message}`);
  }

  const candidates = Array.isArray(parsed) ? parsed : parsed.voices;
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new Error('Voice list must contain a non-empty "voices" array.');
  }

  const seenIds = new Set();
  return candidates.map((candidate, index) => {
    const name = String(candidate?.name || '').trim();
    const id = String(candidate?.id || '').trim();
    if (!name || !id) throw new Error(`Voice ${index + 1} must include a non-empty name and id.`);
    if (seenIds.has(id)) throw new Error(`Duplicate voice ID at item ${index + 1}.`);
    seenIds.add(id);
    return { name, id };
  });
}

async function createOutputDir(outputDir) {
  try {
    await fs.mkdir(outputDir, { recursive: false });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Output directory already exists: ${outputDir}`);
    if (error.code === 'ENOENT') {
      await fs.mkdir(path.dirname(outputDir), { recursive: true });
      await fs.mkdir(outputDir);
      return;
    }
    throw error;
  }
}

async function main() {
  const inputArg = process.argv[2] || 'voice-samples.config.json';
  const outputArg = process.argv[3] || path.join('voice-samples', `comparison-${Date.now()}`);
  const inputPath = path.resolve(projectRoot, inputArg);
  const outputDir = path.resolve(projectRoot, outputArg);
  const candidates = await loadCandidates(inputPath);
  const config = await loadConfig();
  const logger = createLogger(config.logLevel);

  await createOutputDir(outputDir);

  const results = [];
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    const number = String(index + 1).padStart(2, '0');
    const fileName = `${number}-${safeFileName(candidate.name)}.wav`;
    const text = sampleText(candidate.name);
    const client = new MosiClient({
      ...config,
      voiceId: candidate.id,
      voiceName: candidate.name,
    }, { logger });

    process.stdout.write(`[${number}/${candidates.length}] 正在生成 ${candidate.name}... `);
    try {
      const rawAudio = await client.synthesize(text);
      const normalized = normalizePcmWav(rawAudio);
      const audio = applyPcmGainDb(normalized, config.playbackGainDb);
      const info = inspectWav(audio);
      await fs.writeFile(path.join(outputDir, fileName), audio, { flag: 'wx' });
      results.push({
        index: index + 1,
        ...candidate,
        fileName,
        text,
        durationMs: info.durationMs || 0,
        sampleRate: info.sampleRate || 0,
        playbackGainDb: config.playbackGainDb,
        bytes: audio.length,
        status: 'ok',
      });
      process.stdout.write(`完成（${((info.durationMs || 0) / 1000).toFixed(1)} 秒）\n`);
    } catch (error) {
      results.push({
        index: index + 1,
        ...candidate,
        fileName,
        text,
        status: 'failed',
        reason: error.name || 'Error',
      });
      process.stdout.write(`失败（${error.name || 'Error'}）\n`);
    } finally {
      client.stop();
    }
  }

  const successful = results.filter((item) => item.status === 'ok');
  const manifest = {
    generatedAt: new Date().toISOString(),
    outputDir: path.relative(projectRoot, outputDir),
    format: 'PCM WAV',
    targetSampleRate: 48_000,
    playbackGainDb: config.playbackGainDb,
    total: results.length,
    successful: successful.length,
    failed: results.length - successful.length,
    voices: results,
  };
  await fs.writeFile(path.join(outputDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });

  const rows = results.map((item) => {
    const duration = item.status === 'ok' ? `${(item.durationMs / 1000).toFixed(1)} 秒` : '生成失败';
    const file = item.status === 'ok' ? `[${item.fileName}](./${encodeURI(item.fileName)})` : '—';
    return `| ${item.index} | ${item.name} | ${file} | ${duration} |`;
  });
  const readme = [
    '# Codex 音色试听',
    '',
    `统一文案：${sampleText('音色名称')}`,
    '',
    `处理参数：48 kHz PCM WAV，峰值保护增益 ${config.playbackGainDb >= 0 ? '+' : ''}${config.playbackGainDb} dB。`,
    '',
    '| 序号 | 音色 | 文件 | 时长 |',
    '| ---: | --- | --- | ---: |',
    ...rows,
    '',
  ].join('\n');
  await fs.writeFile(path.join(outputDir, 'README.md'), readme, { flag: 'wx' });

  const playlist = ['#EXTM3U'];
  for (const item of successful) {
    playlist.push(`#EXTINF:${Math.ceil(item.durationMs / 1000)},${item.index}. ${item.name}`);
    playlist.push(item.fileName);
  }
  await fs.writeFile(path.join(outputDir, 'voice-samples.m3u8'), `${playlist.join('\n')}\n`, { flag: 'wx' });

  console.log(`完成：${successful.length}/${results.length} 个音色，目录 ${outputDir}`);
  if (successful.length !== results.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`${error.name || 'Error'}: ${error.message}`);
  process.exitCode = 1;
});
