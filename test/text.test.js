import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkSpeechText, toSpeechText } from '../src/text.js';

test('toSpeechText removes noisy markdown and private citation payloads', () => {
  const input = '# 完成\n- 已修复 [`app.js`](https://example.com).\nAuthorization: Bearer token-12345678901234567890\napi_key=sk-12345678901234567890\n| 状态 | 结果 |\n| --- | --- |\n| 检查 | 通过 |\n```js\nconst secret = 1;\n```\n<oai-mem-citation>hidden</oai-mem-citation>';
  const result = toSpeechText(input);
  assert.match(result, /完成/);
  assert.match(result, /app\.js/);
  assert.match(result, /授权信息已隐藏|密钥已隐藏/);
  assert.doesNotMatch(result, /https|secret|hidden|token-123|sk-123|```|---/);
});

test('chunkSpeechText preserves content and respects the configured limit', () => {
  const source = '第一句。第二句很长，但仍然可以分段。第三句。';
  const chunks = chunkSpeechText(source, 12);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= 12));
  assert.equal(chunks.join(''), source);
});
