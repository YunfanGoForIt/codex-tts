#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const jxaScript = path.join(scriptDir, 'media-control.jxa');

function argument(name, fallback = '') {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] || fallback : fallback;
}

function runJxa(action, identifiers) {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', jxaScript, action, ...identifiers], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code !== 0) {
        reject(new Error(`osascript exited with code ${code}: ${stderr.trim().slice(0, 300)}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout.trim()));
      } catch {
        reject(new Error('osascript returned an invalid response.'));
      }
    });
  });
}

function waitForRelease(maxHoldMs) {
  return new Promise((resolve) => {
    let released = false;
    const finish = () => {
      if (released) return;
      released = true;
      clearTimeout(timer);
      process.stdin.off('data', onData);
      process.stdin.off('end', finish);
      process.off('SIGINT', finish);
      process.off('SIGTERM', finish);
      resolve();
    };
    const onData = (chunk) => {
      if (String(chunk).includes('release')) finish();
    };
    const timer = setTimeout(finish, maxHoldMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', onData);
    process.stdin.once('end', finish);
    process.once('SIGINT', finish);
    process.once('SIGTERM', finish);
    process.stdin.resume();
  });
}

async function main() {
  if (process.platform !== 'darwin') throw new Error('The macOS media helper requires macOS.');
  const maxHoldMs = Math.max(10_000, Number.parseInt(argument('--max-hold-ms', '900000'), 10) || 900_000);
  const identifiers = argument('--apps', '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

  const pauseResult = await runJxa('pause', identifiers);
  const paused = Array.isArray(pauseResult.paused) ? pauseResult.paused : [];
  process.stdout.write(`${JSON.stringify({ status: 'ready', paused: paused.length, sources: paused })}\n`);

  await waitForRelease(maxHoldMs);
  if (paused.length > 0) await runJxa('resume', paused);
}

main().catch((error) => {
  process.stdout.write(`${JSON.stringify({ status: 'error', reason: error.name || 'Error' })}\n`);
  process.exitCode = 1;
});
