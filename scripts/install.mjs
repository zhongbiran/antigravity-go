import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PRESET, PRESETS, resolveMcodeBinary } from './mcode-run.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const PLUGIN_NAME = 'antigravity-go';
const PLUGINS_DIR = path.join(os.homedir(), '.gemini', 'config', 'plugins');
const TARGET_DIR = path.join(PLUGINS_DIR, PLUGIN_NAME);
const INSTALL_MARKER = '.antigravity-go-install.json';

export const DELEGATE_CLIS = {
  mcode: {
    id: 'mcode',
    label: 'MiniMax Code CLI (mcode)',
    skillName: 'mcode-delegator',
    defaultPreset: `${DEFAULT_PRESET} (${PRESETS[DEFAULT_PRESET].model} / DeepSeek-Flash-1214)`,
    detect: (env = process.env) => resolveMcodeBinary(env),
  },
};

const CORE_FILES = ['plugin.json', 'hooks.json', 'scripts', 'README.md'];

const COMPANION_PLUGINS = [
  {
    dir: 'context7',
    label: 'Context7',
    hint: '在 Marketplace 安装 Context7（查询最新框架/库文档，防止幻觉）',
  },
  {
    dir: 'modern-web-guidance-plugin',
    label: 'Modern Web Guidance',
    hint: '在 Marketplace 安装 modern-web-guidance-plugin（现代 HTML/CSS/JS 与 CWV 最佳实践）',
  },
  {
    dir: 'demolab',
    label: 'Gemini DemoLab',
    hint: '运行 agy plugin install https://github.com/google-gemini/demolab（无 agy CLI 可 git clone 到 ~/.gemini/config/plugins/demolab）',
  },
];

function log(msg) {
  console.log(`[antigravity-go] ${msg}`);
}

export function parseInstallArgs(argv = []) {
  const opts = {
    dryRun: false,
    useCopy: false,
    uninstall: false,
    showCompanions: false,
    checkOnly: false,
    delegate: undefined,
    argCount: argv.length,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--copy') opts.useCopy = true;
    else if (arg === '--uninstall') opts.uninstall = true;
    else if (arg === '--companions') opts.showCompanions = true;
    else if (arg === '--check') opts.checkOnly = true;
    else if (arg === '--with-mcode') opts.delegate = 'mcode';
    else if (arg === '--no-delegate') opts.delegate = 'none';
    else if (arg === '--delegate' || arg.startsWith('--delegate=')) {
      const value = arg.startsWith('--delegate=') ? arg.slice('--delegate='.length) : argv[++i];
      if (value !== 'none' && value !== 'mcode') {
        throw new Error(`不支持的 --delegate 值: "${value ?? ''}"（当前仅支持 none 或 mcode）`);
      }
      opts.delegate = value;
    }
  }

  return opts;
}

function isManagedInstallDir(dir) {
  const markerPath = path.join(dir, INSTALL_MARKER);
  try {
    const raw = fs.readFileSync(markerPath, 'utf8');
    const data = JSON.parse(raw);
    return data?.managedBy === PLUGIN_NAME;
  } catch {
    return false;
  }
}

function removeExisting(target, dryRun = false) {
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!stat) return false;
  if (stat.isSymbolicLink() || stat.isFile()) {
    if (!dryRun) fs.unlinkSync(target);
    return true;
  }
  if (stat.isDirectory()) {
    if (!dryRun) fs.rmSync(target, { recursive: true, force: true });
    return true;
  }
  return false;
}

function linkOrCopy(src, dest, useCopy, dryRun) {
  if (dryRun) return;
  const stat = fs.statSync(src);
  if (useCopy) {
    fs.cpSync(src, dest, {
      recursive: stat.isDirectory(),
      filter: (p) => !p.includes(`${path.sep}.git`) && !p.endsWith('.DS_Store'),
    });
  } else {
    fs.symlinkSync(src, dest, stat.isDirectory() ? 'dir' : 'file');
  }
}

function listCoreSkillNames(repoRoot) {
  const skillsDir = path.join(repoRoot, 'skills');
  return fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .map((entry) => entry.name)
    .sort();
}

const UNIX_HOOK_COMMAND = './scripts/run-node.sh ./scripts/hook-entry.mjs';
const WIN_HOOK_COMMAND = '.\\scripts\\run-node.cmd .\\scripts\\hook-entry.mjs';

export function resolveHookCommand(platform = process.platform) {
  return platform === 'win32' ? WIN_HOOK_COMMAND : UNIX_HOOK_COMMAND;
}

export function renderHooksConfig(rawHooksJson, platform = process.platform) {
  const targetCommand = resolveHookCommand(platform);
  const parsed = JSON.parse(rawHooksJson);

  const rewriteHandlers = (handlers) => {
    if (!Array.isArray(handlers)) return;
    for (const handler of handlers) {
      if (handler && typeof handler === 'object' && handler.command === UNIX_HOOK_COMMAND) {
        handler.command = targetCommand;
      }
    }
  };

  for (const hookSpec of Object.values(parsed)) {
    if (!hookSpec || typeof hookSpec !== 'object') continue;
    for (const [eventName, eventEntries] of Object.entries(hookSpec)) {
      if (eventName === 'enabled' || !Array.isArray(eventEntries)) continue;
      if (eventName === 'PreToolUse' || eventName === 'PostToolUse') {
        for (const group of eventEntries) {
          rewriteHandlers(group?.hooks);
        }
      } else {
        rewriteHandlers(eventEntries);
      }
    }
  }

  return `${JSON.stringify(parsed, null, 2)}\n`;
}

export function installPlugin({
  repoRoot = REPO_ROOT,
  targetDir = TARGET_DIR,
  delegate = 'none',
  useCopy = false,
  dryRun = false,
  platform = process.platform,
} = {}) {
  const delegateMeta = delegate && delegate !== 'none' ? DELEGATE_CLIS[delegate] : null;
  if (delegate !== 'none' && !delegateMeta) {
    throw new Error(`不支持的委派 CLI: "${delegate}"（当前仅支持 none 或 mcode）`);
  }

  const existingStat = fs.lstatSync(targetDir, { throwIfNoEntry: false });
  if (
    existingStat &&
    !existingStat.isSymbolicLink() &&
    !isManagedInstallDir(targetDir) &&
    !useCopy
  ) {
    throw new Error(
      `目标路径已存在且不是受管目录或软链，请先手动备份/移除或改用 --copy: ${targetDir}`
    );
  }

  const coreSkills = listCoreSkillNames(repoRoot);
  const installedSkills = [...coreSkills];
  if (delegateMeta) {
    installedSkills.push(delegateMeta.skillName);
  }

  const hookCommand = resolveHookCommand(platform);
  const marker = {
    managedBy: PLUGIN_NAME,
    mode: useCopy ? 'copy' : 'link',
    platform,
    delegateCli: delegateMeta ? delegateMeta.id : 'none',
    defaultPreset: delegateMeta ? DEFAULT_PRESET : null,
    installedAt: new Date().toISOString(),
  };

  if (!dryRun) {
    fs.mkdirSync(path.dirname(targetDir), { recursive: true });
    if (existingStat) {
      removeExisting(targetDir, false);
    }
    fs.mkdirSync(path.join(targetDir, 'skills'), { recursive: true });

    for (const rel of CORE_FILES) {
      const src = path.join(repoRoot, rel);
      if (!fs.existsSync(src)) continue;
      const dest = path.join(targetDir, rel);
      if (rel === 'hooks.json' && platform === 'win32') {
        const raw = fs.readFileSync(src, 'utf8');
        fs.writeFileSync(dest, renderHooksConfig(raw, platform), 'utf8');
      } else {
        linkOrCopy(src, dest, useCopy, false);
      }
    }

    for (const skillName of coreSkills) {
      linkOrCopy(
        path.join(repoRoot, 'skills', skillName),
        path.join(targetDir, 'skills', skillName),
        useCopy,
        false
      );
    }

    if (delegateMeta) {
      linkOrCopy(
        path.join(repoRoot, 'optional-skills', delegateMeta.skillName),
        path.join(targetDir, 'skills', delegateMeta.skillName),
        useCopy,
        false
      );
    }

    fs.writeFileSync(path.join(targetDir, INSTALL_MARKER), `${JSON.stringify(marker, null, 2)}\n`);
  }

  return {
    targetDir,
    mode: marker.mode,
    platform,
    hookCommand,
    delegateCli: marker.delegateCli,
    defaultPreset: marker.defaultPreset,
    coreSkills,
    installedSkills,
  };
}

async function promptDelegateSelection({
  env = process.env,
  stdin = process.stdin,
  stdout = process.stdout,
} = {}) {
  if (!stdin.isTTY || !stdout.isTTY) {
    log('非交互终端默认不启用额外委派 CLI；如需启用请加参数 --delegate mcode');
    return 'none';
  }

  const mcodeBin = DELEGATE_CLIS.mcode.detect(env);
  const defaultChoice = mcodeBin ? '2' : '1';
  const detectLabel = mcodeBin ? `已检测到: ${mcodeBin}` : '未检测到';

  console.log('');
  log('请选择是否启用额外的委派 CLI（当前仅支持 mcode）：');
  console.log('  1) 不启用额外委派 CLI（仅安装内置 9 个核心技能）');
  console.log(
    `  2) 启用 MiniMax Code CLI (mcode)（默认 fast = DeepSeek-Flash-1214）[${detectLabel}]`
  );

  const rl = readline.createInterface({ input: stdin, output: stdout });
  try {
    const answer = (await rl.question(`请输入选项 [1/2]（默认 ${defaultChoice}）: `)).trim();
    const choice = answer || defaultChoice;
    if (choice === '2' || choice.toLowerCase() === 'mcode') {
      return 'mcode';
    }
    return 'none';
  } finally {
    rl.close();
  }
}

function readDelegateEnabledStatus(targetDir = TARGET_DIR) {
  const skillPath = path.join(targetDir, 'skills', DELEGATE_CLIS.mcode.skillName);
  return fs.existsSync(skillPath);
}

function printEnvironmentCheck(targetDir = TARGET_DIR) {
  log('伴生插件与执行环境自检（均为可选增强，缺失不影响内置 9 个核心技能运行）：');
  console.log('');
  console.log('  插件 / 工具                     状态          说明');
  console.log('  ------------------------------  ------------  ----------------------------------------------');
  for (const item of COMPANION_PLUGINS) {
    const installed = fs.existsSync(path.join(PLUGINS_DIR, item.dir));
    const status = installed ? '[已就绪]    ' : '[可选未装]  ';
    const note = installed ? '已检测到插件目录' : item.hint;
    console.log(`  ${item.label.padEnd(30)}  ${status}  ${note}`);
  }
  const mcodeBin = DELEGATE_CLIS.mcode.detect(process.env);
  const delegateEnabled = readDelegateEnabledStatus(targetDir);
  const mcodeStatus = mcodeBin && delegateEnabled ? '[已启用]    ' : mcodeBin ? '[未启用]    ' : '[可选未装]  ';
  const delegateNote = delegateEnabled
    ? `已启用 mcode-delegator（默认 ${DEFAULT_PRESET} = DeepSeek-Flash-1214）`
    : '未启用 mcode-delegator（重装时加 --delegate mcode 可启用）';
  const mcodeNote = mcodeBin
    ? `${delegateNote} | ${mcodeBin}`
    : `${delegateNote} | 未检测到 mcode`;
  console.log(`  ${'MiniMax Code CLI (mcode)'.padEnd(30)}  ${mcodeStatus}  ${mcodeNote}`);
  console.log('');
}

function printCompanions() {
  log('可选伴生工具（按需手动安装，不随插件强制绑定）：');
  console.log('  - Gemini Docs MCP（接入最新 Gemini API 实时文档，防过时 SDK 幻觉）:');
  console.log('      https://aistudio.google.com/docs/coding-agents');
  console.log('  - chrome-devtools-mcp（浏览器性能抓包与网络调试）:');
  console.log('      npx -y chrome-devtools-mcp@latest');
  console.log('  - codegraph（Rust 本地代码知识图谱索引）:');
  console.log('      npx @colbymchenry/codegraph');
}

async function main() {
  let opts;
  try {
    opts = parseInstallArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[antigravity-go] 错误：${err.message}`);
    process.exit(2);
  }

  if (opts.checkOnly) {
    printEnvironmentCheck(TARGET_DIR);
    process.exit(0);
  }

  if (opts.showCompanions) {
    printCompanions();
    if (!opts.uninstall && !opts.useCopy && opts.argCount === 1) {
      process.exit(0);
    }
  }

  if (opts.uninstall) {
    const removed = removeExisting(TARGET_DIR, opts.dryRun);
    log(
      removed
        ? `${opts.dryRun ? '[dry-run] 将卸载' : '已卸载'}: ${TARGET_DIR}`
        : `未检测到已安装的插件: ${TARGET_DIR}`
    );
    process.exit(0);
  }

  const delegate =
    opts.delegate !== undefined
      ? opts.delegate
      : await promptDelegateSelection({
          env: process.env,
          stdin: process.stdin,
          stdout: process.stdout,
        });

  let result;
  try {
    result = installPlugin({
      repoRoot: REPO_ROOT,
      targetDir: TARGET_DIR,
      delegate,
      useCopy: opts.useCopy,
      dryRun: opts.dryRun,
    });
  } catch (err) {
    console.error(`[antigravity-go] 错误：${err.message}`);
    process.exit(1);
  }

  const action = opts.dryRun
    ? opts.useCopy
      ? '[dry-run] 将复制安装'
      : '[dry-run] 将软链安装'
    : opts.useCopy
      ? '已复制安装'
      : '已软链安装';

  log(`${action}: ${result.targetDir}`);
  log(`核心技能 (${result.coreSkills.length}): ${result.coreSkills.join(', ')}`);
  if (result.delegateCli === 'mcode') {
    log(
      `额外委派 CLI: mcode（已安装 mcode-delegator，默认预设 ${DEFAULT_PRESET} = DeepSeek-Flash-1214）`
    );
  } else {
    log('额外委派 CLI: 未启用（不包含 mcode-delegator）');
  }
  log(`${opts.dryRun ? '预览完成' : '安装完成'}！在 Antigravity Plugins 页面确认 [Antigravity Go] 已启用。`);
  console.log('');
  printEnvironmentCheck(result.targetDir);
  if (!opts.showCompanions) {
    log('如需查看可选伴生工具（chrome-devtools-mcp / codegraph），运行: node scripts/install.mjs --companions');
  }
}

function normalizeRealPath(filePath) {
  try {
    return fs.realpathSync.native(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function isMainModule(metaUrl, argv1 = process.argv[1], platform = process.platform) {
  if (!argv1) return false;
  const selfPath = normalizeRealPath(fileURLToPath(metaUrl));
  const entryPath = normalizeRealPath(argv1);
  return platform === 'win32'
    ? selfPath.toLowerCase() === entryPath.toLowerCase()
    : selfPath === entryPath;
}

if (isMainModule(import.meta.url, process.argv[1])) {
  main();
}
