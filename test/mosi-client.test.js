import test from 'node:test';
import assert from 'node:assert/strict';
import { MosiClient } from '../src/mosi-client.js';

const config = {
  apiKey: 'test-key',
  apiBaseUrl: 'https://api.example.test',
  model: 'moss-tts',
  voiceId: 'voice-123',
  voiceName: '',
  requestTimeoutMs: 5000,
  retryLimit: 0,
  maxAudioBytes: 1024 * 1024,
};

test('synthesize sends the current Mosi speech contract and returns bytes', async () => {
  let request;
  const client = new MosiClient(config, {
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return new Response(Buffer.from('RIFF1234WAVEdata'), { status: 200, headers: { 'content-type': 'audio/wav' } });
    },
  });

  const audio = await client.synthesize('测试消息');
  const body = JSON.parse(request.options.body);
  assert.equal(request.url, 'https://api.example.test/v1/audio/speech');
  assert.equal(request.options.headers.Authorization, 'Bearer test-key');
  assert.deepEqual(body, {
    model: 'moss-tts',
    input: '测试消息',
    voice_id: 'voice-123',
    response_format: 'wav',
    delivery_method: 'audio',
  });
  assert.equal(audio.toString(), 'RIFF1234WAVEdata');
});

test('synthesize rejects a successful non-WAV response', async () => {
  const client = new MosiClient(config, {
    fetchImpl: async () => new Response('<html>gateway page</html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    }),
  });
  await assert.rejects(() => client.synthesize('测试'), /unsupported audio content type/);
});
