import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { MediaController } from '../src/media-controller.js';

test('macOS media control uses the guarded Node helper and configured apps', () => {
  const controller = new MediaController({
    projectRoot: '/tmp/codex-tts',
    mediaPauseMaxMs: 900_000,
    macosMediaApps: ['com.apple.Music', 'com.spotify.client'],
  }, { platform: 'darwin' });

  const command = controller.command();
  assert.equal(command.executable, process.execPath);
  assert.equal(command.args[0], path.join('/tmp/codex-tts', 'scripts', 'media-interrupt-macos.js'));
  assert.deepEqual(command.args.slice(1), [
    '--max-hold-ms',
    '900000',
    '--apps',
    'com.apple.Music,com.spotify.client',
  ]);
});

test('unsupported platforms skip media interruption', async () => {
  const warnings = [];
  const controller = new MediaController({
    projectRoot: '.',
    pauseOtherMedia: true,
  }, {
    platform: 'linux',
    logger: { warn(event) { warnings.push(event); } },
  });

  assert.equal(await controller.pausePlaying(), null);
  assert.deepEqual(warnings, ['other_media_pause_unsupported']);
});
