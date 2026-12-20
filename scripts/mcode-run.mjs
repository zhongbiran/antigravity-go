import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const DEFAULT_PRESET = 'fast';

export const PRESETS = {
  fast: {
    model: 'minimax/DeepSeek-Flash',
    effort: 'low',
    maxSteps: 10,
    timeoutSec: 90,
  },
  standard: {
    model: 'minimax/MiniMax-M3.1-Flash',
    effort: 'medium',
    maxSteps: 15,
    timeoutSec: 120,
  },
  heavy: {
    model: 'minimax/MiniMax-M4',
    effort: 'medium',
    maxSteps: 18,
    timeoutSec: 180,
  },
  review: {
    model: 'minimax/MiniMax-M3.1-Flash',
    effort: 'medium',
    timeoutSec: 120,
    isReview: true,
  },
};

function compareSemverDesc(a, b) {
  const pa = a.replace(/^v/, '').split('.').map((n) => Number(n) || 0);
  const pb = b.replace(/^v/, '').split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pb[i] || 0) - (pa[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function isExecutableFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveMcodeBinary(env = process.env) {
  if (env?.MCODE_BIN && isExecutableFile(env.MCODE_BIN)) {
    return env.MCODE_BIN;
  }

  const pathEnv = env?.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, 'mcode');
    if (isExecutableFile(candidate)) return candidate;
  }

  const home = env?.HOME || os.homedir();
  const nvmDir = path.join(home, '.nvm', 'versions', 'node');
  try {
    const versions = fs.readdirSync(nvmDir).sort(compareSemverDesc);
    for (const ver of versions) {
      const candidate = path.join(nvmDir, ver, 'bin', 'mcode');
      if (isExecutableFile(candidate)) return candidate;
    }
  } catch {
    // nvm directory may not exist
  }

  for (const candidate of ['/opt/homebrew/bin/mcode', '/usr/local/bin/mcode']) {
    if (isExecutableFile(candidate)) return candidate;
  }

  return null;
}

export function validateCwd(cwd) {
  if (!cwd || typeof cwd !== 'string') {
    return { ok: false, reason: '缺少有效的 --cwd 目录' };
  }
  const resolved = path.resolve(cwd);
  const home = path.resolve(os.homedir());
  if (resolved === path.parse(resolved).root) {
    return { ok: false, reason: `禁止在系统根目录执行 mcode: ${resolved}` };
  }
  if (resolved === home) {
    return { ok: false, reason: `禁止在用户主目录直接执行 mcode: ${resolved}` };
  }
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      return { ok: false, reason: `--cwd 不是目录: ${resolved}` };
    }
  } catch {
    return { ok: false, reason: `--cwd 目录不存在: ${resolved}` };
  }
  return { ok: true, resolved };
}

export function buildMcodeArgs(opts = {}) {
  const presetName = PRESETS[opts.preset] ? opts.preset : DEFAULT_PRESET;
  const preset = PRESETS[presetName];
  const isReview = Boolean(preset.isReview);
  const model = opts.model || preset.model;
  const effort = opts.effort || preset.effort;
  const timeoutSec = Number(opts.timeoutSec) > 0 ? Math.floor(Number(opts.timeoutSec)) : preset.timeoutSec;
  const maxSteps =
    Number(opts.maxSteps) > 0
      ? Math.floor(Number(opts.maxSteps))
      : preset.maxSteps;
  const cwd = opts.cwd ? path.resolve(opts.cwd) : process.cwd();
  const files = Array.isArray(opts.files) ? opts.files.filter(Boolean) : [];

  const args = ['exec'];
  if (isReview) {
    args.push('review');
  }

  args.push(
    '--cwd', cwd,
    '--model', model,
    '--effort', effort,
    '--timeout', `${timeoutSec}s`,
    '--output-format', 'json',
    '--advisor', 'off',
    '--ptc',
    '--permission', 'full'
  );

  if (!isReview) {
    args.push('--prompt-mode', 'coding');
    if (maxSteps) {
      args.push('--max-steps', String(maxSteps));
    }
  }

  for (const file of files) {
    args.push('--file', file);
  }

  if (typeof opts.prompt === 'string' && opts.prompt.trim().length > 0) {
    args.push(opts.prompt.trim());
  }

  return {
    preset: presetName,
    model,
    effort,
    timeoutSec,
    maxSteps: isReview ? null : maxSteps,
    isReview,
    cwd,
    args,
  };
}

function truncateLines(text, maxLines = 12, maxChars = 1200) {
  const cleaned = String(text || '').trim();
  if (!cleaned) return '';
  const clipped = cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned;
  const lines = clipped.split(/\r?\n/);
  if (lines.length <= maxLines) return clipped;
  return `${lines.slice(0, maxLines).join('\n')}\n…（已截断 ${lines.length - maxLines} 行）`;
}

export function parseMcodeOutput(rawStdout, rawStderr = '', meta = {}) {
  const trimmedOut = String(rawStdout || '').trim();
  const trimmedErr = String(rawStderr || '').trim();
  let parsed = null;

  if (trimmedOut) {
    try {
      parsed = JSON.parse(trimmedOut);
    } catch {
      const lines = trimmedOut.split(/\r?\n/).reverse();
      for (const line of lines) {
        const l = line.trim();
        if (l.startsWith('{') && l.endsWith('}')) {
          try {
            parsed = JSON.parse(l);
            break;
          } catch {
            // continue searching
          }
        }
      }
    }
  }

  const finalText = parsed
    ? parsed.finalMessage ||
      parsed.lastMessage ||
      parsed.result ||
      parsed.message ||
      parsed.content ||
      parsed.output ||
      ''
    : trimmedOut;

  const usage = parsed?.usage || parsed?.tokenUsage || null;
  let usageLine = '';
  if (usage && typeof usage === 'object') {
    const input = usage.input_tokens ?? usage.inputTokens ?? usage.prompt_tokens;
    const output = usage.output_tokens ?? usage.outputTokens ?? usage.completion_tokens;
    const total = usage.total_tokens ?? usage.totalTokens;
    const parts = [];
    if (typeof input === 'number') parts.push(`in=${input}`);
    if (typeof output === 'number') parts.push(`out=${output}`);
    if (typeof total === 'number') parts.push(`total=${total}`);
    if (parts.length > 0) usageLine = parts.join(' ');
  }

  const exitCode = meta.exitCode ?? 0;
  const timedOut = Boolean(meta.timedOut);
  const status = timedOut ? 'TIMEOUT' : exitCode === 0 ? 'OK' : `FAIL(${exitCode})`;

  const lines = [
    `[mcode-run] status=${status} preset=${meta.preset || DEFAULT_PRESET} model=${meta.model || '-'} effort=${meta.effort || '-'} duration=${meta.durationSec ?? '-'}s`,
  ];
  if (usageLine) {
    lines.push(`[mcode-run] tokens: ${usageLine}`);
  }
  if (finalText) {
    lines.push(truncateLines(typeof finalText === 'string' ? finalText : JSON.stringify(finalText), 12, 1200));
  } else if (trimmedErr) {
    lines.push(truncateLines(trimmedErr, 8, 800));
  } else {
    lines.push('[mcode-run] (无返回正文)');
  }

  return {
    ok: !timedOut && exitCode === 0,
    status,
    parsed,
    summary: lines.slice(0, 20).join('\n'),
  };
}

function parseCliArgs(argv) {
  const opts = {
    preset: DEFAULT_PRESET,
    cwd: process.cwd(),
    files: [],
    prompt: '',
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--preset') opts.preset = argv[++i] || DEFAULT_PRESET;
    else if (arg === '--model') opts.model = argv[++i];
    else if (arg === '--effort') opts.effort = argv[++i];
    else if (arg === '--timeout') opts.timeoutSec = Number(argv[++i]);
    else if (arg === '--max-steps') opts.maxSteps = Number(argv[++i]);
    else if (arg === '--cwd') opts.cwd = argv[++i];
    else if (arg === '--file') opts.files.push(argv[++i]);
    else if (arg === '--prompt') opts.prompt = argv[++i] || '';
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (!arg.startsWith('--') && !opts.prompt) opts.prompt = arg;
  }

  return opts;
}

function readStdinIfPiped() {
  if (process.stdin.isTTY) return '';
  try {
    return fs.readFileSync(0, 'utf8').trim();
  } catch {
    return '';
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.prompt && opts.preset !== 'review') {
    opts.prompt = readStdinIfPiped();
  }

  const cwdCheck = validateCwd(opts.cwd);
  if (!cwdCheck.ok) {
    console.error(`[mcode-run] 错误：${cwdCheck.reason}`);
    process.exit(2);
  }
  opts.cwd = cwdCheck.resolved;

  const built = buildMcodeArgs(opts);
  if (!built.isReview && !opts.prompt) {
    console.error('[mcode-run] 错误：请通过 --prompt 或 stdin 提供任务描述（review 预设除外）');
    process.exit(2);
  }

  const bin = resolveMcodeBinary(process.env);
  if (opts.dryRun) {
    console.log(
      JSON.stringify(
        {
          binary: bin,
          preset: built.preset,
          model: built.model,
          effort: built.effort,
          timeoutSec: built.timeoutSec,
          maxSteps: built.maxSteps,
          cwd: built.cwd,
          args: built.args,
        },
        null,
        2
      )
    );
    process.exit(bin ? 0 : 1);
  }

  if (!bin) {
    console.error('[mcode-run] 错误：未找到 mcode 可执行文件，请先安装 MiniMax Code CLI 或设置 MCODE_BIN');
    process.exit(127);
  }

  const startedAt = Date.now();
  let stdout = '';
  let stderr = '';
  let timedOut = false;

  const child = spawn(bin, built.args, {
    cwd: built.cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
  });

  const hardTimer = setTimeout(() => {
    timedOut = true;
    child.kill('SIGTERM');
    setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // already exited
      }
    }, 5000).unref();
  }, (built.timeoutSec + 10) * 1000);
  hardTimer.unref();

  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  const exitCode = await new Promise((resolve) => {
    child.on('error', (err) => {
      stderr += `\n${err.message}`;
      resolve(1);
    });
    child.on('close', (code) => resolve(code ?? 1));
  });
  clearTimeout(hardTimer);

  const durationSec = Math.round(((Date.now() - startedAt) / 1000) * 10) / 10;
  const result = parseMcodeOutput(stdout, stderr, {
    exitCode,
    timedOut,
    preset: built.preset,
    model: built.model,
    effort: built.effort,
    durationSec,
  });

  console.log(result.summary);
  process.exit(result.ok ? 0 : timedOut ? 124 : exitCode || 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
