import test from 'node:test';
import assert from 'node:assert/strict';
import { FinalSummarizer, localFinalSummary, normalizeFinalSummary } from '../src/final-summarizer.js';

const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };

function config(overrides = {}) {
  return {
    summarizeFinalAnswer: true,
    finalSummaryMinChars: 100,
    finalSummaryMaxChars: 150,
    stepfunApiKey: 'configured',
    ...overrides,
  };
}

test('local fallback keeps long final messages within the requested range', () => {
  const source = '已经完成重复播报修复，并将去重依据改为真实可朗读文本。'.repeat(10);
  const summary = localFinalSummary(source, 100, 150);
  assert.ok(summary.length >= 100);
  assert.ok(summary.length <= 150);
});

test('AI JSON summary is cleaned and kept within 100 to 150 characters', async () => {
  const source = '这是需要压缩的任务完成消息。'.repeat(30);
  const modelSummary = `已完成重复播报修复，并按真实朗读内容去重。${'同时接入文字模型，将完成消息压缩为适合语音收听的长度。'.repeat(2)}`;
  const summarizer = new FinalSummarizer(config(), {
    logger: silentLogger,
    client: {
      async summarize() {
        return { content: JSON.stringify({ summary: modelSummary }), model: 'step-3.7-flash' };
      },
    },
  });

  const result = await summarizer.summarize(source);
  assert.equal(result.provider, 'stepfun');
  assert.equal(result.model, 'step-3.7-flash');
  assert.ok(result.text.length >= 100);
  assert.ok(result.text.length <= 150);
  assert.doesNotMatch(result.text, /summary|\{|\}/);
});

test('short final messages pass through without calling StepFun', async () => {
  let calls = 0;
  const summarizer = new FinalSummarizer(config(), {
    logger: silentLogger,
    client: { async summarize() { calls += 1; } },
  });
  const result = await summarizer.summarize('已完成修改并通过测试。');
  assert.equal(result.provider, 'passthrough');
  assert.equal(result.text, '已完成修改并通过测试');
  assert.equal(calls, 0);
});

test('StepFun failure falls back to a bounded local summary', async () => {
  const source = '任务已经完成，包含实现、测试、文档和发布验证。'.repeat(20);
  const summarizer = new FinalSummarizer(config(), {
    logger: silentLogger,
    client: { async summarize() { throw new Error('synthetic upstream failure'); } },
  });
  const result = await summarizer.summarize(source);
  assert.equal(result.provider, 'local_fallback');
  assert.ok(result.text.length >= 100);
  assert.ok(result.text.length <= 150);
});

test('too-short or oversized model content is normalized safely', () => {
  const source = '完整结果与验证信息。'.repeat(30);
  const tooShort = normalizeFinalSummary('{"summary":"完成。"}', source, 100, 150);
  const tooLong = normalizeFinalSummary(`摘要：${'完成核心修改并验证。'.repeat(30)}`, source, 100, 150);
  assert.ok(tooShort.length >= 100 && tooShort.length <= 150);
  assert.ok(tooLong.length >= 100 && tooLong.length <= 150);
});
