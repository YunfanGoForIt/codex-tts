const levels = new Map([
  ['debug', 10],
  ['info', 20],
  ['warn', 30],
  ['error', 40],
  ['silent', 100],
]);

function safeMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object') return '';
  const safe = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (/key|authorization|token|text|message|input|session|voice|path|dir|cwd/i.test(key)) continue;
    safe[key] = value;
  }
  return Object.keys(safe).length ? ` ${JSON.stringify(safe)}` : '';
}

export function createLogger(level = 'info', stream = process.stdout) {
  const threshold = levels.get(level) ?? levels.get('info');

  function write(entryLevel, event, metadata) {
    if ((levels.get(entryLevel) ?? 20) < threshold) return;
    stream.write(`${new Date().toISOString()} ${entryLevel.toUpperCase()} ${event}${safeMetadata(metadata)}\n`);
  }

  return {
    debug: (event, metadata) => write('debug', event, metadata),
    info: (event, metadata) => write('info', event, metadata),
    warn: (event, metadata) => write('warn', event, metadata),
    error: (event, metadata) => write('error', event, metadata),
  };
}
