import fs from 'node:fs';
import path from 'node:path';

const CONTEXT_WARN_THRESHOLD = 200_000;
const SESSION_TOKEN_WARN_THRESHOLD = 500_000;
const LOW_CACHE_HIT_THRESHOLD = 0.3;
const LOW_CACHE_MIN_CALLS = 4;
const HIGH_TOOL_OUTPUT_PCT = 70;
const HIGH_TOOL_OUTPUT_MIN_CONTEXT = 100_000;
const SWARM_HINT_MIN_EDITED_FILES = 4;
const SWARM_HINT_MIN_MODEL_CALLS = 8;
const SWARM_HINT_MIN_DURATION_MS = 180_000;
const INSTRUCTION_FILE_WARN_LINES = 150;
const DEFAULT_CONTEXT_LIMIT = 1_000_000;
const CONTEXT_BAR_WIDTH = 16;

const GEMINI_API_HINT_RE =
  /@google\/genai|google-genai|generativelanguage\.googleapis\.com|ai\.google\.dev|aistudio\.google\.com\/docs|vertexai/i;
const DOC_MCP_HINT_RE = /context7|gemini.*doc|resolve-library-id|query-docs/i;

function parseArgValue(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (
    trimmed === 'true' ||
    trimmed === 'false' ||
    trimmed === 'null' ||
    trimmed.startsWith('"') ||
    trimmed.startsWith('[') ||
    trimmed.startsWith('{') ||
    /^-?\d+(\.\d+)?$/.test(trimmed)
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return value;
    }
  }
  return value;
}

function getArg(args, key) {
  if (!args || typeof args !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(args, key)) {
    return parseArgValue(args[key]);
  }
  return undefined;
}

function parseTimestampMs(iso) {
  if (!iso || typeof iso !== 'string') return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function createTokenBucket() {
  return { input: 0, cacheRead: 0, output: 0, total: 0, cacheHitRate: 0 };
}

function addTokens(bucket, entry) {
  const input = Number(entry?.input_tokens) || 0;
  const cacheRead = Number(entry?.cache_read_tokens) || 0;
  const output = Number(entry?.output_tokens) || 0;
  bucket.input += input;
  bucket.cacheRead += cacheRead;
  bucket.output += output;
  bucket.total += input + cacheRead + output;
  return { input, cacheRead, output };
}

function finalizeTokenBucket(bucket) {
  const promptTotal = bucket.input + bucket.cacheRead;
  bucket.cacheHitRate = promptTotal > 0 ? bucket.cacheRead / promptTotal : 0;
  return bucket;
}

function countSubagentsFromCall(call) {
  const name = call?.name || '';
  const args = call?.args || {};
  if (name === 'invoke_subagent') {
    const list = getArg(args, 'Subagents');
    return Array.isArray(list) ? Math.max(list.length, 0) : 1;
  }
  if (name === 'swarm') {
    const action = getArg(args, 'action');
    if (action === 'add') {
      const tasks = getArg(args, 'tasks');
      if (Array.isArray(tasks) && tasks.length > 0) return tasks.length;
      const n = Number(getArg(args, 'n'));
      if (Number.isFinite(n) && n > 0) return Math.floor(n);
      return 1;
    }
  }
  return 0;
}

function getDurationMs(entries, nowMs) {
  const timestamps = entries
    .map((e) => parseTimestampMs(e?.created_at))
    .filter((t) => t !== null);
  if (timestamps.length === 0) return 0;
  const start = timestamps[0];
  const end = timestamps[timestamps.length - 1];
  const effectiveEnd = Number.isFinite(nowMs) && nowMs > end ? nowMs : end;
  return Math.max(0, effectiveEnd - start);
}

export function parseTranscriptFile(transcriptPath) {
  if (!transcriptPath || typeof transcriptPath !== 'string') return [];
  if (!fs.existsSync(transcriptPath)) return [];
  const raw = fs.readFileSync(transcriptPath, 'utf8');
  if (!raw.trim()) return [];
  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        entries.push(parsed);
      }
    } catch {
      // Skip malformed partial lines safely.
    }
  }
  return entries;
}

function textLength(value) {
  if (!value) return 0;
  if (typeof value === 'string') return value.length;
  try {
    return JSON.stringify(value).length;
  } catch {
    return 0;
  }
}

function computeContextComposition(entries) {
  let messages = 0;
  let tools = 0;
  let system = 0;

  for (const entry of entries) {
    const type = entry?.type;
    if (type === 'USER_INPUT') {
      messages += textLength(entry?.content);
    } else if (type === 'PLANNER_RESPONSE') {
      messages += textLength(entry?.content) + textLength(entry?.thinking);
      if (Array.isArray(entry?.tool_calls) && entry.tool_calls.length > 0) {
        tools += textLength(entry.tool_calls);
      }
    } else if (type === 'GENERIC') {
      tools += textLength(entry?.content) + textLength(entry?.error);
    } else if (type === 'SYSTEM_MESSAGE' || type === 'CHECKPOINT') {
      system += textLength(entry?.content);
    }
  }

  const totalChars = messages + tools + system;
  if (totalChars <= 0) {
    return {
      messages,
      tools,
      system,
      totalChars: 0,
      messagesPct: 0,
      toolsPct: 0,
      systemPct: 0,
    };
  }

  return {
    messages,
    tools,
    system,
    totalChars,
    messagesPct: Math.round((messages / totalChars) * 1000) / 10,
    toolsPct: Math.round((tools / totalChars) * 1000) / 10,
    systemPct: Math.round((system / totalChars) * 1000) / 10,
  };
}

function buildProgressBar(rate, width = CONTEXT_BAR_WIDTH) {
  const clamped = Math.max(0, Math.min(1, Number(rate) || 0));
  const filled = Math.round(clamped * width);
  return `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, width - filled))}`;
}

function detectPendingAsyncWork(turnEntries) {
  const pendingTasks = new Map();
  const pendingSubagents = new Set();
  let recentDaemonHints = [];
  let recentTimerHints = [];
  let recentAllBackgroundCallsAreDaemon = false;

  for (const entry of turnEntries) {
    const type = entry?.type;
    if (type === 'PLANNER_RESPONSE') {
      recentDaemonHints = [];
      recentTimerHints = [];
      let bgCallCount = 0;
      let daemonBgCallCount = 0;

      if (Array.isArray(entry?.tool_calls)) {
        for (const call of entry.tool_calls) {
          const name = call?.name || '';
          const args = call?.args || {};
          if (name === 'run_command') {
            bgCallCount += 1;
            if (getArg(args, 'IsDaemon') === true) {
              daemonBgCallCount += 1;
              const cmd = getArg(args, 'CommandLine');
              const summary = getArg(args, 'toolSummary');
              if (cmd) recentDaemonHints.push(String(cmd));
              if (summary) recentDaemonHints.push(String(summary));
            }
          } else if (name === 'schedule') {
            bgCallCount += 1;
            if (getArg(args, 'IsDaemon') === true) {
              daemonBgCallCount += 1;
              const prompt = getArg(args, 'Prompt');
              const cron = getArg(args, 'CronExpression');
              if (prompt) recentDaemonHints.push(String(prompt));
              if (cron) recentDaemonHints.push(String(cron));
            } else {
              recentTimerHints.push({
                prompt: String(getArg(args, 'Prompt') || ''),
                timerCondition: String(getArg(args, 'TimerCondition') || 'never'),
              });
            }
          } else if (name === 'run_workflow') {
            bgCallCount += 1;
          } else if (name === 'manage_task') {
            if (getArg(args, 'Action') === 'kill') {
              const taskId = String(getArg(args, 'TaskId') || '');
              if (taskId) pendingTasks.delete(taskId);
            }
          } else if (name === 'send_message') {
            const recipient = getArg(args, 'Recipient');
            if (recipient) pendingSubagents.add(String(recipient));
          } else if (name === 'manage_subagents') {
            const action = getArg(args, 'Action');
            if (action === 'kill_all') {
              pendingSubagents.clear();
            } else if (action === 'kill') {
              const ids = getArg(args, 'ConversationIds');
              if (Array.isArray(ids)) {
                for (const id of ids) {
                  if (id) pendingSubagents.delete(String(id));
                }
              }
            }
          }
        }
      }

      recentAllBackgroundCallsAreDaemon = bgCallCount > 0 && bgCallCount === daemonBgCallCount;
    } else if (type === 'GENERIC') {
      const content = typeof entry?.content === 'string' ? entry.content : '';
      const taskMatch = content.match(/Tool is running as a background task with task id:\s*([^\s\r\n]+)/i);
      if (taskMatch) {
        const taskId = taskMatch[1];
        const taskDesc = (content.match(/Task Description:\s*([^\r\n]+)/i)?.[1] || '').trim();
        const isDaemonTask =
          recentAllBackgroundCallsAreDaemon ||
          recentDaemonHints.some((hint) => hint && (taskDesc.includes(hint) || hint.includes(taskDesc)));
        if (!isDaemonTask) {
          const isTimer = /^Timer:/i.test(taskDesc);
          let timerCondition = 'never';
          if (isTimer && recentTimerHints.length > 0) {
            const matchedHint = recentTimerHints.find((h) => h.prompt && taskDesc.includes(h.prompt));
            timerCondition = (matchedHint || recentTimerHints[0]).timerCondition || 'never';
          }
          pendingTasks.set(taskId, { isTimer, timerCondition });
        }
      }

      const subagentSliceMatch = content.match(/Created the following subagent[\s\S]*$/i);
      if (subagentSliceMatch) {
        const slice = subagentSliceMatch[0];
        const idRegex = /"conversationId"\s*:\s*"([^"]+)"/g;
        let idMatch;
        while ((idMatch = idRegex.exec(slice)) !== null) {
          pendingSubagents.add(idMatch[1]);
        }
      }
    } else if (type === 'SYSTEM_MESSAGE' && entry?.source !== 'SYSTEM_SDK') {
      const content = typeof entry?.content === 'string' ? entry.content : '';
      const senders = new Set();
      const senderRegex = /sender=([^\s\]\r\n]+)/g;
      let match;
      while ((match = senderRegex.exec(content)) !== null) {
        senders.add(match[1]);
      }
      const taskFinishedRegex = /Task id "([^"]+)" finished/g;
      while ((match = taskFinishedRegex.exec(content)) !== null) {
        senders.add(match[1]);
      }

      for (const sender of senders) {
        pendingTasks.delete(sender);
        pendingSubagents.delete(sender);
        for (const [tid, meta] of pendingTasks.entries()) {
          if (meta.isTimer && (meta.timerCondition === 'any' || meta.timerCondition === sender)) {
            pendingTasks.delete(tid);
          }
        }
      }
    }
  }

  return {
    pendingBackgroundTasks: Array.from(pendingTasks.keys()),
    pendingSubagents: Array.from(pendingSubagents),
  };
}

export function inspectInstructionFiles(workspaceDirs = [], maxLines = INSTRUCTION_FILE_WARN_LINES) {
  if (!Array.isArray(workspaceDirs) || workspaceDirs.length === 0) return [];
  const seenDirs = new Set();
  const oversized = [];
  const candidates = ['AGENTS.md', 'GEMINI.md'];

  for (const dir of workspaceDirs) {
    if (typeof dir !== 'string' || !dir.trim()) continue;
    const resolvedDir = path.resolve(dir);
    if (seenDirs.has(resolvedDir)) continue;
    seenDirs.add(resolvedDir);

    for (const fileName of candidates) {
      const filePath = path.join(resolvedDir, fileName);
      try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) continue;
        const content = fs.readFileSync(filePath, 'utf8');
        const lineCount = content.split(/\r?\n/).length;
        if (lineCount > maxLines) {
          oversized.push({ filePath, fileName, lineCount });
        }
      } catch {
        // Ignore missing or unreadable files.
      }
    }
  }

  return oversized;
}

export function analyzeTranscript(entries, { nowMs, contextLimit, workspaceDirs } = {}) {
  const safeEntries = Array.isArray(entries) ? entries : [];
  const effectiveContextLimit =
    Number.isFinite(contextLimit) && contextLimit > 0 ? contextLimit : DEFAULT_CONTEXT_LIMIT;
  let lastUserIdx = -1;
  for (let i = safeEntries.length - 1; i >= 0; i -= 1) {
    if (safeEntries[i]?.type === 'USER_INPUT') {
      lastUserIdx = i;
      break;
    }
  }
  const turnEntries = lastUserIdx >= 0 ? safeEntries.slice(lastUserIdx) : safeEntries;

  let lastResp = null;
  let lastRespIdx = -1;
  for (let i = turnEntries.length - 1; i >= 0; i -= 1) {
    if (turnEntries[i]?.type === 'PLANNER_RESPONSE') {
      lastResp = turnEntries[i];
      lastRespIdx = i;
      break;
    }
  }

  const hasToolCalls = Array.isArray(lastResp?.tool_calls) && lastResp.tool_calls.length > 0;
  const { pendingBackgroundTasks, pendingSubagents } = detectPendingAsyncWork(turnEntries);
  const hasPendingAsync = pendingBackgroundTasks.length > 0 || pendingSubagents.length > 0;
  const hasUnansweredEventAfterLastResp =
    lastRespIdx >= 0 &&
    turnEntries
      .slice(lastRespIdx + 1)
      .some((e) => e?.type === 'GENERIC' || (e?.type === 'SYSTEM_MESSAGE' && e?.source !== 'SYSTEM_SDK'));
  const isTurnComplete = Boolean(
    lastResp && !hasToolCalls && !hasPendingAsync && !hasUnansweredEventAfterLastResp
  );
  const finalStepIndex = typeof lastResp?.step_index === 'number' ? lastResp.step_index : null;

  const turnDurationMs = getDurationMs(turnEntries, nowMs);
  const sessionDurationMs = getDurationMs(safeEntries, nowMs);

  const turnTokens = createTokenBucket();
  const sessionTokens = createTokenBucket();
  const byModel = {};
  let peakContextTokens = 0;
  let latestContextTokens = 0;
  let turnModelCalls = 0;

  let turnSubagents = 0;
  let sessionSubagents = 0;
  let daemonStarted = 0;
  let daemonKilled = 0;
  const daemonLabels = [];
  let turnFailedCommands = 0;
  let sessionFailedCommands = 0;
  let turnTouchedGeminiApi = false;
  let turnUsedDocsMcp = false;
  const turnEditedFiles = new Set();

  for (const entry of safeEntries) {
    if (entry?.type === 'PLANNER_RESPONSE') {
      const { input, cacheRead, output } = addTokens(sessionTokens, entry);
      const contextSize = input + cacheRead;
      if (contextSize > peakContextTokens) peakContextTokens = contextSize;
      if (contextSize > 0) latestContextTokens = contextSize;

      const model = typeof entry?.model === 'string' && entry.model.trim() ? entry.model.trim() : 'unknown';
      if (!byModel[model]) {
        byModel[model] = { calls: 0, input: 0, cacheRead: 0, output: 0 };
      }
      byModel[model].calls += 1;
      byModel[model].input += input;
      byModel[model].cacheRead += cacheRead;
      byModel[model].output += output;

      if (Array.isArray(entry?.tool_calls)) {
        for (const call of entry.tool_calls) {
          sessionSubagents += countSubagentsFromCall(call);
          const name = call?.name || '';
          const args = call?.args || {};
          if (name === 'run_command' && getArg(args, 'IsDaemon') === true) {
            daemonStarted += 1;
            const label =
              getArg(args, 'toolSummary') ||
              String(getArg(args, 'CommandLine') || 'daemon').slice(0, 48);
            daemonLabels.push(label);
          } else if (name === 'schedule' && getArg(args, 'IsDaemon') === true) {
            daemonStarted += 1;
            daemonLabels.push('scheduled-daemon');
          } else if (name === 'manage_task' && getArg(args, 'Action') === 'kill') {
            daemonKilled += 1;
          }
        }
      }
    } else if (entry?.type === 'GENERIC' && typeof entry?.exit_code === 'number' && entry.exit_code !== 0) {
      sessionFailedCommands += 1;
    }
  }

  for (const entry of turnEntries) {
    if (entry?.type === 'PLANNER_RESPONSE') {
      turnModelCalls += 1;
      addTokens(turnTokens, entry);
      if (Array.isArray(entry?.tool_calls)) {
        for (const call of entry.tool_calls) {
          turnSubagents += countSubagentsFromCall(call);
          const name = call?.name || '';
          const args = call?.args || {};
          if (name === 'edit_file' || name === 'write_file') {
            const targetPath = getArg(args, 'Path');
            if (typeof targetPath === 'string' && targetPath.trim()) {
              turnEditedFiles.add(targetPath.trim());
            }
          }
          if (name === 'call_mcp_tool') {
            const serverName = String(getArg(args, 'ServerName') || '');
            const toolName = String(getArg(args, 'ToolName') || '');
            if (DOC_MCP_HINT_RE.test(serverName) || DOC_MCP_HINT_RE.test(toolName)) {
              turnUsedDocsMcp = true;
            }
          } else if (DOC_MCP_HINT_RE.test(name)) {
            turnUsedDocsMcp = true;
          }
          if (!turnTouchedGeminiApi) {
            const serializedArgs = (() => {
              try {
                return JSON.stringify(args);
              } catch {
                return '';
              }
            })();
            if (serializedArgs && GEMINI_API_HINT_RE.test(serializedArgs)) {
              turnTouchedGeminiApi = true;
            }
          }
        }
      }
    } else if (entry?.type === 'GENERIC' && typeof entry?.exit_code === 'number' && entry.exit_code !== 0) {
      turnFailedCommands += 1;
    }
  }

  finalizeTokenBucket(turnTokens);
  finalizeTokenBucket(sessionTokens);

  const activeDaemonCount = Math.max(0, daemonStarted - daemonKilled);
  const resolvedLatestContext = latestContextTokens > 0 ? latestContextTokens : peakContextTokens;
  const contextUsageRate = Math.min(1, Math.max(0, resolvedLatestContext / effectiveContextLimit));
  const turnOutputTokPerSec =
    turnDurationMs >= 1000 && turnTokens.output > 0
      ? Math.round(turnTokens.output / (turnDurationMs / 1000))
      : null;
  const contextComposition = computeContextComposition(safeEntries);
  const anomalies = [];

  if (turnFailedCommands >= 3) {
    anomalies.push({
      severity: 'warn',
      code: 'repeated-command-failures',
      message: `本轮出现 ${turnFailedCommands} 次命令非零退出，可能存在反复试错循环，建议检查根因或走紧急修复流程。`,
    });
  } else if (turnFailedCommands >= 1) {
    anomalies.push({
      severity: 'info',
      code: 'command-failures',
      message: `本轮有 ${turnFailedCommands} 次命令退出异常（已收尾或已重试），必要时可复核报错输出。`,
    });
  }

  if (activeDaemonCount > 0) {
    const labelSuffix = daemonLabels.length > 0 ? `（如：${daemonLabels.slice(-3).join('、')}）` : '';
    anomalies.push({
      severity: 'warn',
      code: 'active-daemons',
      message: `会话中启动的后台守护任务疑似仍有 ${activeDaemonCount} 个未终止${labelSuffix}，建议确认是否需要清理。`,
    });
  }

  if (peakContextTokens >= CONTEXT_WARN_THRESHOLD || sessionTokens.total >= SESSION_TOKEN_WARN_THRESHOLD) {
    anomalies.push({
      severity: 'warn',
      code: 'high-context-usage',
      message: `上下文峰值达 ${formatTokens(peakContextTokens)}（累计总 Token ${formatTokens(sessionTokens.total)}），建议执行 \`/compact\` 压缩后再继续。`,
    });
  }

  if (turnModelCalls >= LOW_CACHE_MIN_CALLS && turnTokens.cacheHitRate < LOW_CACHE_HIT_THRESHOLD) {
    anomalies.push({
      severity: 'info',
      code: 'low-cache-hit-rate',
      message: `本轮缓存命中率偏低（${formatPercent(turnTokens.cacheHitRate)}），多轮长任务可尽量保持单会话连续或先 \`/plan\` 收敛范围。`,
    });
  }

  if (
    resolvedLatestContext >= HIGH_TOOL_OUTPUT_MIN_CONTEXT &&
    contextComposition.toolsPct >= HIGH_TOOL_OUTPUT_PCT
  ) {
    anomalies.push({
      severity: 'info',
      code: 'high-tool-output-ratio',
      message: `工具输出占上下文约 ${contextComposition.toolsPct.toFixed(1)}%，可能整读了大文件或长日志；下次优先按行切片（StartLine/EndLine）、\`rg\` 过滤或 File Slicing。`,
    });
  }

  if (turnTouchedGeminiApi && !turnUsedDocsMcp) {
    anomalies.push({
      severity: 'info',
      code: 'gemini-api-without-docs-mcp',
      message:
        '检测到本轮涉及 Gemini API/SDK，但未查询实时文档 MCP（如 `context7` / Gemini Docs MCP）；建议先查文档防过时写法（官方评测通过率 96.3%、省 63% token）。',
    });
  }

  if (
    turnSubagents === 0 &&
    turnEditedFiles.size >= SWARM_HINT_MIN_EDITED_FILES &&
    (turnModelCalls >= SWARM_HINT_MIN_MODEL_CALLS || turnDurationMs >= SWARM_HINT_MIN_DURATION_MS)
  ) {
    anomalies.push({
      severity: 'info',
      code: 'solo-large-turn-swarm-hint',
      message: `本轮单会话改动了 ${turnEditedFiles.size} 个文件且未派并发；下次跨模块任务可先定契约再切 \`/swarm\` 隔离工作区并行推进（或用 Remote Agents 异步执行）；SOP 明确的批量子任务可为 worker 指定 \`flash\` / 轻量模型提速降本。`,
    });
  }

  if (Array.isArray(workspaceDirs) && workspaceDirs.length > 0) {
    const bloatedFiles = inspectInstructionFiles(workspaceDirs);
    if (bloatedFiles.length > 0) {
      const details = bloatedFiles.map((f) => `\`${f.fileName}\`（${f.lineCount} 行）`).join('、');
      anomalies.push({
        severity: 'info',
        code: 'bloated-instruction-file',
        message: `当前工作区常驻指令文件偏长：${details}；建议精简至 ≤ 60~150 行（仅保留目录地图、验证命令、模型分工与安全红线），将长 SOP 拆分为按需 \`SKILL.md\`。`,
      });
    }
  }

  return {
    isTurnComplete,
    finalStepIndex,
    pendingBackgroundTasks,
    pendingSubagents,
    hasPendingAsync,
    turnDurationMs,
    sessionDurationMs,
    turnModelCalls,
    turnTokens,
    sessionTokens,
    peakContextTokens,
    latestContextTokens: resolvedLatestContext,
    contextLimit: effectiveContextLimit,
    contextUsageRate,
    turnOutputTokPerSec,
    contextComposition,
    byModel,
    turnSubagents,
    sessionSubagents,
    daemonStarted,
    daemonKilled,
    activeDaemonCount,
    daemonLabels,
    turnFailedCommands,
    sessionFailedCommands,
    anomalies,
  };
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return sec > 0 ? `${min}m ${sec}s` : `${min}m`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin > 0 ? `${hr}h ${remMin}m` : `${hr}h`;
}

function formatTokens(count) {
  const n = Math.max(0, Math.round(Number(count) || 0));
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function formatPercent(rate) {
  const pct = Math.max(0, Math.min(1, Number(rate) || 0)) * 100;
  return `${pct.toFixed(1)}%`;
}

export function renderDiagnosticCard(report, { mode = 'standard' } = {}) {
  if (!report) return '';
  const normalizedMode =
    mode === 'compact' || mode === 'detailed' ? mode : 'standard';
  const speedPart =
    typeof report.turnOutputTokPerSec === 'number' && report.turnOutputTokPerSec > 0
      ? ` (均速 \`~${report.turnOutputTokPerSec} tok/s\`)`
      : '';
  const telemetryLine = `⏱️ 本轮 \`${formatDuration(report.turnDurationMs)}\`${speedPart} · 累计 \`${formatDuration(report.sessionDurationMs)}\` ｜ 🪙 累计 \`${formatTokens(report.sessionTokens.total)} tok\` · 缓存命中 \`${formatPercent(report.sessionTokens.cacheHitRate)}\``;

  const contextLimit = report.contextLimit || DEFAULT_CONTEXT_LIMIT;
  const latestCtx =
    typeof report.latestContextTokens === 'number'
      ? report.latestContextTokens
      : report.peakContextTokens || 0;
  const usageRate =
    typeof report.contextUsageRate === 'number'
      ? report.contextUsageRate
      : Math.min(1, Math.max(0, latestCtx / contextLimit));
  const bar = buildProgressBar(usageRate);
  const contextLine = `📊 **上下文窗口** \`${bar}\` \`${formatPercent(usageRate)}\`（当前 \`${formatTokens(latestCtx)}\` / \`${formatTokens(contextLimit)}\`，峰值 \`${formatTokens(report.peakContextTokens)}\`）`;

  const lines = [
    '### 🧭 Antigravity-Go 任务结项诊断',
    '',
    telemetryLine,
    '',
    contextLine,
  ];

  const comp = report.contextComposition;
  if (normalizedMode !== 'compact' && comp && comp.totalChars > 0) {
    lines.push(
      `  - 内容构成估算：消息 \`${comp.messagesPct.toFixed(1)}%\` · 工具 \`${comp.toolsPct.toFixed(1)}%\` · 系统/压缩 \`${comp.systemPct.toFixed(1)}%\``
    );
  }

  if (normalizedMode !== 'compact') {
    lines.push(
      `- **本轮 Token**：\`${formatTokens(report.turnTokens.total)}\`（Input \`${formatTokens(report.turnTokens.input)}\` / Cache \`${formatTokens(report.turnTokens.cacheRead)}\` / Output \`${formatTokens(report.turnTokens.output)}\`，缓存命中率 \`${formatPercent(report.turnTokens.cacheHitRate)}\`）`,
      `- **并发与后台**：Subagent 本轮 \`${report.turnSubagents}\` / 累计 \`${report.sessionSubagents}\` · 疑似运行中的后台守护任务 \`${report.activeDaemonCount}\` · 命令异常退出 本轮 \`${report.turnFailedCommands}\` / 累计 \`${report.sessionFailedCommands}\``
    );

    const modelNames = Object.keys(report.byModel || {});
    const showModelTable =
      normalizedMode === 'detailed' ? modelNames.length >= 1 : modelNames.length > 1;
    if (showModelTable) {
      lines.push('', '| 模型 | 调用次数 | Input | Cache Read | Output |');
      lines.push('| :--- | ---: | ---: | ---: | ---: |');
      for (const model of modelNames) {
        const m = report.byModel[model];
        lines.push(
          `| \`${model}\` | ${m.calls} | ${formatTokens(m.input)} | ${formatTokens(m.cacheRead)} | ${formatTokens(m.output)} |`
        );
      }
    }
  }

  const anomalies = Array.isArray(report.anomalies) ? report.anomalies : [];
  if (normalizedMode === 'compact') {
    if (anomalies.length > 0) {
      lines.push('', '**异常提醒**');
      for (const item of anomalies) {
        const icon = item.severity === 'warn' ? '⚠️' : 'ℹ️';
        lines.push(`- ${icon} ${item.message}`);
      }
    }
  } else {
    lines.push('', '**自动运行分析**');
    if (anomalies.length === 0) {
      lines.push('- ✅ 运行健康，未检测到明显异常');
    } else {
      for (const item of anomalies) {
        const icon = item.severity === 'warn' ? '⚠️' : 'ℹ️';
        lines.push(`- ${icon} ${item.message}`);
      }
    }
  }

  const hasWarn = anomalies.some((a) => a.severity === 'warn');
  const nextActions = [
    '是否需要执行 `/learn` 沉淀本次纠偏或规则？',
    '是否需要复盘本项目并沉淀到 Notion（调用 `/review-and-reflection`）？',
  ];
  if (report.peakContextTokens >= CONTEXT_WARN_THRESHOLD || report.sessionTokens.total >= SESSION_TOKEN_WARN_THRESHOLD) {
    nextActions.push('是否立即执行 `/compact` 释放上下文？');
  }
  if (hasWarn) {
    nextActions.push('检测到告警项，是否需要针对上述问题做优化或紧急修复？');
  }
  lines.push('', `> **结项提醒**：${nextActions.join(' · ')}`);

  return lines.join('\n');
}
