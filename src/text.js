export function toSpeechText(input) {
  let text = String(input ?? '').normalize('NFKC');

  text = text
    .replace(/<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/gi, ' ')
    .replace(/```[\s\S]*?```/g, ' 代码内容已省略。 ')
    .replace(/\bAuthorization\s*:\s*Bearer\s+[^\s`]+/gi, '授权信息已隐藏')
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]{12,}/gi, '授权信息已隐藏')
    .replace(/\b(?:sk|pk)[-_][A-Za-z0-9_-]{16,}\b/gi, '密钥已隐藏')
    .replace(/\b(api[-_ ]?key|password|passwd|secret|access[-_ ]?token)\s*[:=]\s*[^\s,;。，`]+/gi, '$1 已隐藏')
    .replace(/::[a-z-]+\{[^\n]*\}/gi, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, '$1')
    .replace(/<https?:\/\/[^>]+>/gi, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/^\s*(?:[-*+] |\d+[.)]\s+)/gm, '。')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/gm, ' ')
    .replace(/\s*\|\s*/g, '，')
    .replace(/[\t ]+/g, ' ')
    .replace(/\s*\n\s*/g, '。')
    .replace(/[。，,;；:：]{2,}/g, (marks) => marks.at(-1))
    .replace(/\s+([，。！？；：,.!?;:])/g, '$1')
    .replace(/([，。！？；：,.!?;:])\s+/g, '$1')
    .trim();

  return text.replace(/^。+|。+$/g, '').trim();
}

function hardSplit(text, maxChars) {
  const chunks = [];
  let rest = text.trim();
  while (rest.length > maxChars) {
    let cut = maxChars;
    const preferred = Math.max(
      rest.lastIndexOf('，', maxChars),
      rest.lastIndexOf(',', maxChars),
      rest.lastIndexOf(' ', maxChars),
    );
    if (preferred >= Math.floor(maxChars * 0.55)) cut = preferred + 1;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

export function chunkSpeechText(text, maxChars = 1800) {
  const normalized = String(text ?? '').trim();
  if (!normalized) return [];
  if (normalized.length <= maxChars) return [normalized];

  const sentences = normalized.match(/[^\u3002！？!?\uff1b;]+[\u3002！？!?\uff1b;]?/g) || [normalized];
  const chunks = [];
  let current = '';

  for (const sentence of sentences) {
    const piece = sentence.trim();
    if (!piece) continue;
    if (piece.length > maxChars) {
      if (current) chunks.push(current);
      chunks.push(...hardSplit(piece, maxChars));
      current = '';
      continue;
    }
    if (!current) {
      current = piece;
    } else if (current.length + piece.length <= maxChars) {
      current += piece;
    } else {
      chunks.push(current);
      current = piece;
    }
  }

  if (current) chunks.push(current);
  return chunks;
}
