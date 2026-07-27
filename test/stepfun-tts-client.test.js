import test from 'node:test';
import assert from 'node:assert/strict';
import { StepfunTtsClient } from '../src/stepfun-tts-client.js';

const config = {
  stepfunApiKey: 'step-test-key',
  stepfunTtsApiBaseUrl: 'https://api.stepfun.example/step_plan/v1',
  stepfunTtsModel: 'stepaudio-2.5-tts',
  stepfunTtsVoice: 'yuanqishaonv',
  stepfunTtsInstruction: '自然、轻快、温暖。',
  stepfunTtsSpeed: 1,
  stepfunTtsVolume: 1,
  stepfunTtsTextNormalization: 'enhanced',
  stepfunTtsSampleRate: 48_000,
  stepfunTtsTimeoutMs: 5000,
  stepfunTtsRetryLimit: 0,
  stepfunTtsMaxAudioBytes: 1024 * 1024,
};

test('StepFun TTS uses the Step Plan speech endpoint and returns WAV bytes', async () => {
  let request;
  const client = new StepfunTtsClient(config, {
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return new Response(Buffer.from('RIFF1234WAVEdata'), {
        status: 200,
        headers: { 'content-type': 'audio/wav' },
      });
    },
  });

  const audio = await client.synthesize('任务完成。');
  const payload = JSON.parse(request.options.body);
  assert.equal(request.url, 'https://api.stepfun.example/step_plan/v1/audio/speech');
  assert.equal(request.options.headers.Authorization, 'Bearer step-test-key');
  assert.deepEqual(payload, {
    model: 'stepaudio-2.5-tts',
    input: '任务完成。',
    voice: 'yuanqishaonv',
    response_format: 'wav',
    speed: 1,
    volume: 1,
    text_normalization: 'enhanced',
    sample_rate: 48_000,
    instruction: '自然、轻快、温暖。',
  });
  assert.equal(audio.toString(), 'RIFF1234WAVEdata');
});

test('StepFun TTS rejects unsupported audio and inputs over 1000 characters', async () => {
  const client = new StepfunTtsClient(config, {
    fetchImpl: async () => new Response('<html>gateway page</html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    }),
  });
  await assert.rejects(() => client.synthesize('测试'), /unsupported audio content type/);
  await assert.rejects(() => client.synthesize('长'.repeat(1001)), /must not exceed 1000/);
});

test('StepFun TTS exposes the configured official voice without a network request', async () => {
  const client = new StepfunTtsClient(config);
  assert.deepEqual(await client.resolveVoice(), { id: 'yuanqishaonv', name: '元气少女' });
  assert.ok((await client.listVoices()).some((voice) => voice.id === 'linjiajiejie'));
});
