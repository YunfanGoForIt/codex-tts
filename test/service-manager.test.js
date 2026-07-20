import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLaunchAgentPlist, launchAgentLabel, manageService } from '../src/service-manager.js';

test('launch agent plist uses absolute arguments and escapes local paths', () => {
  const plist = buildLaunchAgentPlist({
    nodePath: '/opt/homebrew/bin/node',
    cliPath: '/Users/test/Work & Play/codex-tts/src/cli.js',
    projectRoot: '/Users/test/Work & Play/codex-tts',
    stdoutPath: '/Users/test/Work & Play/codex-tts/.runtime/bridge.log',
    stderrPath: '/Users/test/Work & Play/codex-tts/.runtime/bridge-error.log',
  });

  assert.match(plist, new RegExp(`<string>${launchAgentLabel}</string>`));
  assert.match(plist, /<string>\/opt\/homebrew\/bin\/node<\/string>/);
  assert.match(plist, /Work &amp; Play/);
  assert.match(plist, /<key>RunAtLoad<\/key>\n  <true\/>/);
  assert.match(plist, /<key>KeepAlive<\/key>\n  <true\/>/);
  assert.doesNotMatch(plist, /Work & Play/);
});

test('service manager rejects unsupported operating systems before changing state', async () => {
  await assert.rejects(
    manageService('start', { platform: 'linux', projectRoot: '/tmp/codex-tts' }),
    /not supported on linux/,
  );
});
