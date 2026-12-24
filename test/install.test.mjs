import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  installPlugin,
  parseInstallArgs,
  renderHooksConfig,
  resolveHookCommand,
} from '../scripts/install.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempTarget() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-go-install-test-'));
  return {
    root,
    targetDir: path.join(root, 'antigravity-go'),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test('parseInstallArgs parses delegate flags and rejects unknown values', () => {
  assert.equal(parseInstallArgs([]).delegate, undefined);
  assert.equal(parseInstallArgs(['--delegate', 'mcode']).delegate, 'mcode');
  assert.equal(parseInstallArgs(['--delegate=none']).delegate, 'none');
  assert.equal(parseInstallArgs(['--with-mcode']).delegate, 'mcode');
  assert.equal(parseInstallArgs(['--no-delegate']).delegate, 'none');
  assert.throws(() => parseInstallArgs(['--delegate', 'codex']), /不支持/);
});

test('installPlugin links 9 core skills without mcode-delegator when delegate=none', () => {
  const tmp = makeTempTarget();
  try {
    const res = installPlugin({
      repoRoot: REPO_ROOT,
      targetDir: tmp.targetDir,
      delegate: 'none',
      useCopy: false,
      platform: 'darwin',
    });
    assert.equal(res.coreSkills.length, 9);
    assert.equal(res.installedSkills.length, 9);
    assert.equal(res.delegateCli, 'none');
    assert.equal(res.hookCommand, './scripts/run-node.sh ./scripts/hook-entry.mjs');
    assert.ok(fs.lstatSync(path.join(tmp.targetDir, 'plugin.json')).isSymbolicLink());
    assert.ok(fs.lstatSync(path.join(tmp.targetDir, 'hooks.json')).isSymbolicLink());
    assert.ok(fs.lstatSync(path.join(tmp.targetDir, 'scripts')).isSymbolicLink());
    const hooks = JSON.parse(fs.readFileSync(path.join(tmp.targetDir, 'hooks.json'), 'utf8'));
    assert.equal(
      hooks['antigravity-go-guard'].SessionStart[0].command,
      './scripts/run-node.sh ./scripts/hook-entry.mjs'
    );
    assert.equal(fs.existsSync(path.join(tmp.targetDir, 'skills', 'mcode-delegator')), false);
    const marker = JSON.parse(
      fs.readFileSync(path.join(tmp.targetDir, '.antigravity-go-install.json'), 'utf8')
    );
    assert.equal(marker.managedBy, 'antigravity-go');
    assert.equal(marker.delegateCli, 'none');
  } finally {
    tmp.cleanup();
  }
});

test('installPlugin adds and cleanly removes mcode-delegator across reinstalls', () => {
  const tmp = makeTempTarget();
  try {
    const withMcode = installPlugin({
      repoRoot: REPO_ROOT,
      targetDir: tmp.targetDir,
      delegate: 'mcode',
      useCopy: false,
    });
    assert.equal(withMcode.coreSkills.length, 9);
    assert.equal(withMcode.installedSkills.length, 10);
    assert.equal(withMcode.defaultPreset, 'fast');
    assert.ok(
      fs.lstatSync(path.join(tmp.targetDir, 'skills', 'mcode-delegator')).isSymbolicLink()
    );

    const withoutMcode = installPlugin({
      repoRoot: REPO_ROOT,
      targetDir: tmp.targetDir,
      delegate: 'none',
      useCopy: false,
    });
    assert.equal(withoutMcode.installedSkills.length, 9);
    assert.equal(fs.existsSync(path.join(tmp.targetDir, 'skills', 'mcode-delegator')), false);
  } finally {
    tmp.cleanup();
  }
});

test('resolveHookCommand and renderHooksConfig differentiate darwin and win32', () => {
  assert.equal(resolveHookCommand('darwin'), './scripts/run-node.sh ./scripts/hook-entry.mjs');
  assert.equal(resolveHookCommand('win32'), '.\\scripts\\run-node.cmd .\\scripts\\hook-entry.mjs');

  const rawHooks = fs.readFileSync(path.join(REPO_ROOT, 'hooks.json'), 'utf8');
  const winHooks = JSON.parse(renderHooksConfig(rawHooks, 'win32'));
  const winGuard = winHooks['antigravity-go-guard'];
  assert.equal(winGuard.SessionStart[0].command, '.\\scripts\\run-node.cmd .\\scripts\\hook-entry.mjs');
  assert.equal(
    winGuard.PreToolUse[0].hooks[0].command,
    '.\\scripts\\run-node.cmd .\\scripts\\hook-entry.mjs'
  );
  assert.equal(
    winGuard.PostInvocation[0].command,
    '.\\scripts\\run-node.cmd .\\scripts\\hook-entry.mjs'
  );
});

test('installPlugin writes Windows hooks.json as regular file with run-node.cmd', () => {
  const tmp = makeTempTarget();
  try {
    const res = installPlugin({
      repoRoot: REPO_ROOT,
      targetDir: tmp.targetDir,
      delegate: 'none',
      useCopy: false,
      platform: 'win32',
    });
    assert.equal(res.platform, 'win32');
    assert.equal(res.hookCommand, '.\\scripts\\run-node.cmd .\\scripts\\hook-entry.mjs');
    assert.equal(fs.lstatSync(path.join(tmp.targetDir, 'hooks.json')).isSymbolicLink(), false);
    assert.ok(fs.existsSync(path.join(tmp.targetDir, 'scripts', 'run-node.cmd')));

    const hooks = JSON.parse(fs.readFileSync(path.join(tmp.targetDir, 'hooks.json'), 'utf8'));
    const guard = hooks['antigravity-go-guard'];
    assert.equal(guard.SessionStart[0].command, '.\\scripts\\run-node.cmd .\\scripts\\hook-entry.mjs');
    assert.equal(
      guard.PreToolUse[0].hooks[0].command,
      '.\\scripts\\run-node.cmd .\\scripts\\hook-entry.mjs'
    );
    assert.equal(
      guard.PostInvocation[0].command,
      '.\\scripts\\run-node.cmd .\\scripts\\hook-entry.mjs'
    );
  } finally {
    tmp.cleanup();
  }
});

test('installPlugin copy mode copies files and optional mcode skill without symlinks', () => {
  const tmp = makeTempTarget();
  try {
    const res = installPlugin({
      repoRoot: REPO_ROOT,
      targetDir: tmp.targetDir,
      delegate: 'mcode',
      useCopy: true,
    });
    assert.equal(res.mode, 'copy');
    assert.equal(fs.lstatSync(path.join(tmp.targetDir, 'plugin.json')).isSymbolicLink(), false);
    assert.equal(
      fs.lstatSync(path.join(tmp.targetDir, 'skills', 'mcode-delegator')).isSymbolicLink(),
      false
    );
    assert.ok(fs.existsSync(path.join(tmp.targetDir, 'skills', 'mcode-delegator', 'SKILL.md')));
  } finally {
    tmp.cleanup();
  }
});
