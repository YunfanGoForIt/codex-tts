import fs from 'node:fs/promises';
import { closeSync, openSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const launchAgentLabel = 'io.github.yunfangoforit.codex-tts';

function xmlEscape(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function buildLaunchAgentPlist({ nodePath, cliPath, projectRoot, stdoutPath, stderrPath }) {
  const string = (value) => `    <string>${xmlEscape(value)}</string>`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    string(launchAgentLabel),
    '  <key>ProgramArguments</key>',
    '  <array>',
    string(nodePath),
    string(cliPath),
    string('start'),
    '  </array>',
    '  <key>WorkingDirectory</key>',
    string(projectRoot),
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    '  <key>ProcessType</key>',
    string('Background'),
    '  <key>ThrottleInterval</key>',
    '  <integer>10</integer>',
    '  <key>StandardOutPath</key>',
    string(stdoutPath),
    '  <key>StandardErrorPath</key>',
    string(stderrPath),
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

function servicePaths(projectRoot, homeDir = os.homedir()) {
  const runtimeDir = path.join(projectRoot, '.runtime');
  return {
    projectRoot,
    runtimeDir,
    cliPath: path.join(projectRoot, 'src', 'cli.js'),
    pidPath: path.join(runtimeDir, 'bridge.pid.json'),
    readyPath: path.join(runtimeDir, 'bridge.ready.json'),
    stdoutPath: path.join(runtimeDir, 'bridge.log'),
    stderrPath: path.join(runtimeDir, 'bridge-error.log'),
    launchAgentsDir: path.join(homeDir, 'Library', 'LaunchAgents'),
    plistPath: path.join(homeDir, 'Library', 'LaunchAgents', `${launchAgentLabel}.plist`),
  };
}

function run(command, args, { allowFailure = false, capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      windowsHide: true,
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    let stdout = '';
    let stderr = '';
    if (capture) {
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
    }
    child.once('error', reject);
    child.once('close', (code) => {
      const result = { code, stdout, stderr };
      if (code === 0 || allowFailure) resolve(result);
      else reject(new Error(`${command} exited with code ${code}: ${stderr.trim().slice(0, 500)}`));
    });
  });
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function readPid(paths) {
  try {
    const state = JSON.parse(await fs.readFile(paths.pidPath, 'utf8'));
    return Number.isInteger(state.pid) ? state.pid : 0;
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return 0;
    throw error;
  }
}

async function readReady(paths) {
  try {
    return JSON.parse(await fs.readFile(paths.readyPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function currentBridgePid(paths) {
  const pid = await readPid(paths);
  return isProcessAlive(pid) ? pid : 0;
}

async function waitUntilReady(paths, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await readReady(paths);
    if (ready && isProcessAlive(ready.pid)) return ready.pid;
    await delay(200);
  }
  let details = '';
  try {
    details = (await fs.readFile(paths.stderrPath, 'utf8')).trim().slice(-1000);
  } catch {}
  throw new Error(`Codex Mosi TTS did not become ready within ${timeoutMs / 1000} seconds.${details ? ` ${details}` : ''}`);
}

async function cleanupRuntime(paths) {
  await fs.rm(paths.pidPath, { force: true });
  await fs.rm(paths.readyPath, { force: true });
  const tempAudioDir = path.join(os.tmpdir(), 'codex-mosi-tts');
  let entries = [];
  try {
    entries = await fs.readdir(tempAudioDir, { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await Promise.all(entries
    .filter((entry) => entry.isFile() && /^speech-.*\.wav$/i.test(entry.name))
    .map((entry) => fs.rm(path.join(tempAudioDir, entry.name), { force: true })));
}

async function stopStandalone(paths) {
  const pid = await currentBridgePid(paths);
  if (!pid) {
    await cleanupRuntime(paths);
    return 0;
  }

  const processInfo = await run('/bin/ps', ['-p', String(pid), '-o', 'command='], { allowFailure: true, capture: true });
  if (processInfo.code !== 0 || !processInfo.stdout.includes(paths.cliPath)) {
    throw new Error(`PID ${pid} does not belong to this Codex Mosi TTS project; it was not stopped.`);
  }

  process.kill(pid, 'SIGTERM');
  const deadline = Date.now() + 3_000;
  while (isProcessAlive(pid) && Date.now() < deadline) await delay(100);
  if (isProcessAlive(pid)) process.kill(pid, 'SIGKILL');
  await cleanupRuntime(paths);
  return pid;
}

async function startStandalone(paths) {
  const existingPid = await currentBridgePid(paths);
  if (existingPid) {
    console.log(`Codex Mosi TTS is already running (PID ${existingPid}).`);
    return existingPid;
  }

  await fs.mkdir(paths.runtimeDir, { recursive: true });
  await fs.rm(paths.readyPath, { force: true });
  const stdoutFd = openSync(paths.stdoutPath, 'a');
  const stderrFd = openSync(paths.stderrPath, 'a');
  let child;
  try {
    child = spawn(process.execPath, [paths.cliPath, 'start'], {
      cwd: paths.projectRoot,
      detached: true,
      stdio: ['ignore', stdoutFd, stderrFd],
    });
    child.unref();
  } finally {
    closeSync(stdoutFd);
    closeSync(stderrFd);
  }
  const pid = await waitUntilReady(paths);
  console.log(`Codex Mosi TTS is ready in background (PID ${pid}).`);
  return pid;
}

function launchTarget() {
  if (typeof process.getuid !== 'function') throw new Error('Unable to resolve the current macOS user ID.');
  return `gui/${process.getuid()}`;
}

async function bootout(paths) {
  return run('/bin/launchctl', ['bootout', launchTarget(), paths.plistPath], { allowFailure: true, capture: true });
}

async function bootstrap(paths) {
  await run('/bin/launchctl', ['bootstrap', launchTarget(), paths.plistPath], { capture: true });
  await run('/bin/launchctl', ['kickstart', '-k', `${launchTarget()}/${launchAgentLabel}`], { capture: true });
}

async function startMac(paths) {
  const existingPid = await currentBridgePid(paths);
  if (existingPid) {
    console.log(`Codex Mosi TTS is already running (PID ${existingPid}).`);
    return;
  }
  try {
    await fs.access(paths.plistPath);
  } catch {
    await startStandalone(paths);
    return;
  }

  await fs.mkdir(paths.runtimeDir, { recursive: true });
  await fs.rm(paths.readyPath, { force: true });
  const result = await run('/bin/launchctl', ['bootstrap', launchTarget(), paths.plistPath], { allowFailure: true, capture: true });
  if (result.code !== 0 && !/already loaded|service already loaded/i.test(result.stderr)) {
    const kick = await run('/bin/launchctl', ['kickstart', '-k', `${launchTarget()}/${launchAgentLabel}`], { allowFailure: true, capture: true });
    if (kick.code !== 0) throw new Error(`launchctl could not start ${launchAgentLabel}: ${kick.stderr.trim() || result.stderr.trim()}`);
  } else {
    await run('/bin/launchctl', ['kickstart', '-k', `${launchTarget()}/${launchAgentLabel}`], { capture: true });
  }
  const pid = await waitUntilReady(paths);
  console.log(`Codex Mosi TTS is ready through launchd (PID ${pid}).`);
}

async function stopMac(paths) {
  try {
    await fs.access(paths.plistPath);
    await bootout(paths);
  } catch {}
  const pid = await stopStandalone(paths);
  console.log(pid ? `Codex Mosi TTS stopped (PID ${pid}).` : 'Codex Mosi TTS is not running.');
}

async function installMac(paths) {
  await fs.mkdir(paths.runtimeDir, { recursive: true });
  await fs.mkdir(paths.launchAgentsDir, { recursive: true });
  await bootout(paths);
  await stopStandalone(paths);

  const plist = buildLaunchAgentPlist({
    nodePath: process.execPath,
    cliPath: paths.cliPath,
    projectRoot: paths.projectRoot,
    stdoutPath: paths.stdoutPath,
    stderrPath: paths.stderrPath,
  });
  const temporaryPath = `${paths.plistPath}.${process.pid}.tmp`;
  await fs.writeFile(temporaryPath, plist, { encoding: 'utf8', mode: 0o644 });
  await fs.rename(temporaryPath, paths.plistPath);
  await fs.rm(paths.readyPath, { force: true });
  await bootstrap(paths);
  const pid = await waitUntilReady(paths);
  console.log(`Autostart installed for the current macOS user: ${launchAgentLabel} (PID ${pid}).`);
}

async function uninstallMac(paths) {
  await bootout(paths);
  const pid = await stopStandalone(paths);
  await fs.rm(paths.plistPath, { force: true });
  console.log(`Autostart removed for the current macOS user: ${launchAgentLabel}${pid ? ` (stopped PID ${pid})` : ''}.`);
}

async function runWindowsAction(action, projectRoot) {
  const scripts = {
    start: 'start-background.ps1',
    stop: 'stop.ps1',
    install: 'install-autostart.ps1',
    uninstall: 'uninstall-autostart.ps1',
  };
  const script = scripts[action];
  if (!script) throw new Error(`Unknown service action: ${action}`);
  await run('powershell.exe', [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    path.join(projectRoot, 'scripts', script),
  ]);
}

export async function manageService(action, {
  platform = process.platform,
  projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  homeDir = os.homedir(),
} = {}) {
  if (!['start', 'stop', 'install', 'uninstall'].includes(action)) {
    throw new Error('Service action must be start, stop, install, or uninstall.');
  }
  if (platform === 'win32') {
    await runWindowsAction(action, projectRoot);
    return;
  }
  if (platform !== 'darwin') throw new Error(`Background service management is not supported on ${platform}.`);

  const paths = servicePaths(projectRoot, homeDir);
  if (action === 'start') await startMac(paths);
  else if (action === 'stop') await stopMac(paths);
  else if (action === 'install') await installMac(paths);
  else await uninstallMac(paths);
}
