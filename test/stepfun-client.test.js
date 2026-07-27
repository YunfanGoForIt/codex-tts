import test from 'node:test';
import assert from 'node:assert/strict';
import { StepfunClient } from '../src/stepfun-client.js';

const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };

function response(body, { status = 200 } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-request-id': 'request-1' },
  });
}

test('StepFun summary uses the Step Plan chat completion contract', async () => {
  const calls = [];
  const client = new StepfunClient({
    stepfunApiKey: 'step-secret',
    stepfunApiBaseUrl: 'https://api.stepfun.com/step_plan/v1',
    stepfunModel: 'step-3.7-flash',
    stepfunTimeoutMs: 5_000,
    stepfunRetryLimit: 0,
  }, {
    logger: silentLogger,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      return response({
        model: 'step-3.7-flash',
        choices: [{ finish_reason: 'stop', message: { content: '{"summary":"已完成核心修复与验证。"}' } }],
        usage: { total_tokens: 42 },
      });
    },
  });

  const result = await client.summarize('很长的完成消息', { minChars: 100, maxChars: 150 });
  assert.equal(result.content, '{"summary":"已完成核心修复与验证。"}');
  assert.equal(result.model, 'step-3.7-flash');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.stepfun.com/step_plan/v1/chat/completions');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer step-secret');
  const payload = JSON.parse(calls[0].options.body);
  assert.equal(payload.model, 'step-3.7-flash');
  assert.equal(payload.response_format.type, 'json_object');
  assert.match(payload.messages[0].content, /100 到 150/);
  assert.doesNotMatch(JSON.stringify(payload), /MOSI/);
});

test('StepFun summary rejects incomplete model output', async () => {
  const client = new StepfunClient({
    stepfunApiKey: 'step-secret',
    stepfunApiBaseUrl: 'https://api.stepfun.com/step_plan/v1',
    stepfunModel: 'step-3.7-flash',
    stepfunTimeoutMs: 5_000,
    stepfunRetryLimit: 0,
  }, {
    logger: silentLogger,
    fetchImpl: async () => response({
      choices: [{ finish_reason: 'length', message: { content: '{"summary":"截断"}' } }],
    }),
  });

  await assert.rejects(
    client.summarize('原文', { minChars: 100, maxChars: 150 }),
    (error) => error.code === 'incomplete_response',
  );
});
