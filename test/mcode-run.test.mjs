import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import {
  DEFAULT_PRESET,
  PRESETS,
  buildMcodeArgs,
  parseMcodeOutput,
  validateCwd,
} from '../scripts/mcode-run.mjs';

test('buildMcodeArgs defaults to fast preset (DeepSeek-Flash / low effort)', () => {
  const def = buildMcodeArgs({ cwd: '/tmp/repo-a', prompt: 'quick edit' });
  assert.equal(DEFAULT_PRESET, 'fast');
  assert.equal(def.preset, 'fast');
  assert.equal(def.model, 'minimax/DeepSeek-Flash');
  assert.equal(def.effort, 'low');
  assert.equal(def.maxSteps, 10);
  assert.equal(def.timeoutSec, 90);
});

test('buildMcodeArgs configures official flags for fast, standard, heavy, and review presets', () => {
  const std = buildMcodeArgs({
    preset: 'standard',
    cwd: '/tmp/repo-a',
    files: ['src/a.ts'],
    prompt: 'implement feature',
  });
  assert.equal(std.model, PRESETS.standard.model);
  assert.equal(std.effort, 'medium');
  assert.ok(std.args.includes('--prompt-mode'));
  assert.ok(std.args.includes('coding'));
  assert.ok(std.args.includes('--ptc'));
  assert.ok(std.args.includes('--advisor'));
  assert.ok(std.args.includes('off'));
  assert.ok(std.args.includes('--output-format'));
  assert.ok(std.args.includes('json'));
  assert.ok(std.args.includes('--permission'));
  assert.ok(std.args.includes('full'));
  assert.ok(std.args.includes('--max-steps'));
  assert.ok(std.args.includes('15'));
  assert.ok(std.args.includes('--file'));
  assert.ok(std.args.includes('src/a.ts'));

  const fast = buildMcodeArgs({ preset: 'fast', cwd: '/tmp/repo-a', prompt: 'add test' });
  assert.equal(fast.model, 'minimax/DeepSeek-Flash');
  assert.equal(fast.effort, 'low');

  const heavy = buildMcodeArgs({ preset: 'heavy', cwd: '/tmp/repo-a', prompt: 'refactor core' });
  assert.equal(heavy.model, 'minimax/MiniMax-M4');
  assert.equal(heavy.effort, 'medium');

  const rev = buildMcodeArgs({ preset: 'review', cwd: '/tmp/repo-a' });
  assert.equal(rev.isReview, true);
  assert.equal(rev.args[0], 'exec');
  assert.equal(rev.args[1], 'review');
  assert.ok(!rev.args.includes('--prompt-mode'));
  assert.ok(!rev.args.includes('--max-steps'));
});

test('validateCwd rejects root, home, and missing directories', () => {
  assert.equal(validateCwd('/').ok, false);
  assert.equal(validateCwd(os.homedir()).ok, false);
  assert.equal(validateCwd('/definitely/does/not/exist/agy-go-test').ok, false);
  assert.equal(validateCwd(os.tmpdir()).ok, true);
});

test('parseMcodeOutput handles JSON output, plain text truncation, and timeout', () => {
  const jsonRes = parseMcodeOutput(
    JSON.stringify({
      finalMessage: 'All tests passed.',
      usage: { input_tokens: 1200, output_tokens: 300, total_tokens: 1500 },
    }),
    '',
    { exitCode: 0, preset: 'standard', model: 'minimax/MiniMax-M3.1-Flash', effort: 'medium', durationSec: 4.2 }
  );
  assert.equal(jsonRes.ok, true);
  assert.match(jsonRes.summary, /status=OK/);
  assert.match(jsonRes.summary, /in=1200 out=300 total=1500/);
  assert.match(jsonRes.summary, /All tests passed\./);

  const longLines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
  const textRes = parseMcodeOutput(longLines, '', { exitCode: 0, preset: 'fast' });
  assert.equal(textRes.ok, true);
  assert.match(textRes.summary, /已截断/);
  assert.ok(textRes.summary.split('\n').length <= 20);

  const timeoutRes = parseMcodeOutput('', 'hung', { exitCode: 1, timedOut: true, preset: 'heavy' });
  assert.equal(timeoutRes.ok, false);
  assert.match(timeoutRes.summary, /status=TIMEOUT/);
});
