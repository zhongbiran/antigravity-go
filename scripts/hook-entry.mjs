import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCommandIsolation } from './isolation-guard.mjs';
import {
  analyzeTranscript,
  parseTranscriptFile,
  renderDiagnosticCard,
} from './transcript-analyzer.mjs';

const FLASH_ELIGIBLE_SUBAGENTS = new Set(['research', 'fast-worker']);

const HIGH_TIER_HINT =
  '[Antigravity-Go] 单高阶模型会话：多文件搜证派 research（已自动降 flash），长日志命令优先单文件/快速失败，阶段结束记得 /compact。';

const LIGHT_TIER_HINT =
  '[Antigravity-Go] 轻量模型会话：常规改动直接执行并跑最小验证；遇跨端契约或同错连挂 2~3 轮时，切强模型或 /plan 定方案。';

function readStdinSync() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

export function classifyParentModel(modelName) {
  if (!modelName || typeof modelName !== 'string') return 'unknown';
  const trimmed = modelName.trim();
  if (!trimmed) return 'unknown';
  if (/orchestrator/i.test(trimmed)) return 'orchestrator';
  if (/\b(flash|flash_lite|hydrogen|helium|lite|haiku|mini)\b/i.test(trimmed)) return 'light';
  return 'high';
}

function isSubagentPayload(payload) {
  const convId = payload?.conversationId || '';
  const rootId = payload?.rootConversationId || '';
  return Boolean(rootId && convId && rootId !== convId);
}

function shouldDowngradeSpec(spec) {
  if (!spec || typeof spec !== 'object') return false;
  const typeName = spec.TypeName || spec.typeName || '';
  if (!FLASH_ELIGIBLE_SUBAGENTS.has(typeName)) return false;
  const requestedModel = spec.Model ?? spec.model;
  return !requestedModel || requestedModel === 'inherit';
}

function readState(stateFile) {
  try {
    if (!fs.existsSync(stateFile)) return {};
    const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeState(stateFile, state) {
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  } catch {
    // Fail safe if scratch directory cannot be written.
  }
}

export function handleHookPayload(payload, options = {}) {
  const env = options.env || process.env;
  if (env.ANTIGRAVITY_GO_GATE === 'off') {
    return {};
  }

  const event = payload?.hookEventName || '';
  const tokenSaverEnabled = env.ANTIGRAVITY_GO_TOKEN_SAVER !== 'off';
  const summaryEnabled = env.ANTIGRAVITY_GO_SUMMARY !== 'off';

  if (event === 'SessionStart') {
    if (!tokenSaverEnabled || isSubagentPayload(payload)) return {};
    const tier = classifyParentModel(payload?.modelName);
    if (tier === 'orchestrator' || tier === 'unknown') return {};
    const message = tier === 'light' ? LIGHT_TIER_HINT : HIGH_TIER_HINT;
    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: message,
          },
        },
      ],
    };
  }

  if (event === 'PreToolUse') {
    const toolName = payload?.toolCall?.name || '';
    const args = payload?.toolCall?.args || {};

    if (toolName === 'run_command') {
      const cmd = args.CommandLine || args.command || '';
      const iso = checkCommandIsolation(cmd);
      if (!iso.ok) {
        return {
          decision: 'deny',
          reason: iso.violations.map((v) => v.reason).join('；'),
        };
      }
      return { decision: 'allow' };
    }

    if (toolName === 'invoke_subagent' && tokenSaverEnabled) {
      const tier = classifyParentModel(payload?.modelName);
      if (tier === 'high' || tier === 'orchestrator') {
        if (Array.isArray(args.Subagents)) {
          let changed = false;
          const nextSubagents = args.Subagents.map((item) => {
            if (shouldDowngradeSpec(item)) {
              changed = true;
              return { ...item, Model: 'flash' };
            }
            return item;
          });
          if (changed) {
            return {
              decision: 'allow',
              overwrite: { Subagents: nextSubagents },
            };
          }
        } else if (shouldDowngradeSpec(args)) {
          return {
            decision: 'allow',
            overwrite: { Model: 'flash' },
          };
        }
      }
      return {};
    }
  }

  if (event === 'PostInvocation') {
    if (!summaryEnabled || isSubagentPayload(payload)) return {};
    const transcriptPath = payload?.transcriptPath || '';
    if (!transcriptPath) return {};

    const entries = parseTranscriptFile(transcriptPath);
    if (entries.length === 0) return {};

    const contextLimit = Number(env.ANTIGRAVITY_GO_CONTEXT_LIMIT) || undefined;
    const summaryMode = env.ANTIGRAVITY_GO_SUMMARY_MODE || 'standard';
    const rawWorkspaceDirs = Array.isArray(options.workspaceDirs)
      ? options.workspaceDirs
      : Array.isArray(payload?.workspaceRoots)
        ? payload.workspaceRoots
        : Array.isArray(payload?.workspacePaths)
          ? payload.workspacePaths
          : typeof payload?.cwd === 'string'
            ? [payload.cwd]
            : [];
    const workspaceDirs = rawWorkspaceDirs.filter((d) => typeof d === 'string' && d.trim());
    const report = analyzeTranscript(entries, { nowMs: options.nowMs, contextLimit, workspaceDirs });
    if (!report.isTurnComplete || report.finalStepIndex === null) {
      return {};
    }

    const artifactDir = payload?.artifactDirectoryPath || '';
    const convId = payload?.conversationId || 'default';
    const stateFile = artifactDir ? path.join(artifactDir, 'scratch', '.antigravity-go-state.json') : '';

    if (stateFile) {
      const state = readState(stateFile);
      if (state[convId]?.lastReportedFinalStepIndex === report.finalStepIndex) {
        return {};
      }
      state[convId] = {
        lastReportedFinalStepIndex: report.finalStepIndex,
        updatedAt: new Date(options.nowMs ?? Date.now()).toISOString(),
      };
      writeState(stateFile, state);
    }

    const markdown = renderDiagnosticCard(report, { mode: summaryMode });
    if (!markdown) return {};

    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: '',
            metadata: {
              user_markdown: markdown,
            },
          },
        },
      ],
    };
  }

  return {};
}

function normalizeRealPath(filePath) {
  try {
    return fs.realpathSync.native(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

export function isMainModule(metaUrl, argv1 = process.argv[1], platform = process.platform) {
  if (!argv1) return false;
  const selfPath = normalizeRealPath(fileURLToPath(metaUrl));
  const entryPath = normalizeRealPath(argv1);
  return platform === 'win32'
    ? selfPath.toLowerCase() === entryPath.toLowerCase()
    : selfPath === entryPath;
}

if (isMainModule(import.meta.url, process.argv[1])) {
  const raw = readStdinSync().trim();
  let payload = {};
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = {};
    }
  }
  const output = handleHookPayload(payload);
  process.stdout.write(`${JSON.stringify(output)}\n`);
  process.exit(0);
}
