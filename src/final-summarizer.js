import { toSpeechText } from './text.js';

function extractSummaryContent(content) {
  const raw = String(content ?? '').trim();
  const unwrapped = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    const parsed = JSON.parse(unwrapped);
    if (typeof parsed?.summary === 'string') return parsed.summary;
  } catch {
    // Some compatible models may ignore JSON mode. Treat plain text as the summary.
  }
  return unwrapped
    .replace(/^\s*(?:摘要|summary)\s*[:：]\s*/i, '');
}

export function localFinalSummary(input, minChars = 100, maxChars = 150) {
  const text = toSpeechText(input);
  if (text.length <= maxChars) return text;

  const candidate = text.slice(0, maxChars);
  const boundaries = ['。', '！', '？', '；', '，', ',', ';'];
  const cut = Math.max(...boundaries.map((mark) => candidate.lastIndexOf(mark)));
  if (cut + 1 >= minChars) return candidate.slice(0, cut + 1).replace(/[，,；;]$/, '。');
  return `${candidate.slice(0, Math.max(1, maxChars - 1)).replace(/[，,；;：:\s]+$/g, '')}…`;
}

export function normalizeFinalSummary(content, source, minChars = 100, maxChars = 150) {
  const summary = toSpeechText(extractSummaryContent(content));
  if (!summary || (source.length > maxChars && summary.length < minChars)) {
    return localFinalSummary(source, minChars, maxChars);
  }
  if (summary.length <= maxChars) return summary;
  return localFinalSummary(summary, minChars, maxChars);
}

export class FinalSummarizer {
  constructor(config, { client, logger } = {}) {
    this.config = config;
    this.client = client;
    this.logger = logger;
  }

  async summarize(input) {
    const source = toSpeechText(input);
    const minChars = this.config.finalSummaryMinChars;
    const maxChars = this.config.finalSummaryMaxChars;
    if (!this.config.summarizeFinalAnswer || source.length <= maxChars) {
      return { text: source, provider: 'passthrough', model: '', sourceChars: source.length };
    }

    if (!this.client || !this.config.stepfunApiKey) {
      const text = localFinalSummary(source, minChars, maxChars);
      return { text, provider: 'local_fallback', model: '', sourceChars: source.length };
    }

    try {
      const result = await this.client.summarize(source, { minChars, maxChars });
      return {
        text: normalizeFinalSummary(result.content, source, minChars, maxChars),
        provider: 'stepfun',
        model: result.model,
        sourceChars: source.length,
      };
    } catch (error) {
      this.logger?.warn('final_summary_failed_using_local_fallback', {
        status: error.status || 0,
        code: error.code || '',
        reason: error.name || 'Error',
      });
      return {
        text: localFinalSummary(source, minChars, maxChars),
        provider: 'local_fallback',
        model: '',
        sourceChars: source.length,
      };
    }
  }
}
