import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeTranscript,
  renderDiagnosticCard,
} from '../scripts/transcript-analyzer.mjs';

test('mid-turn PLANNER_RESPONSE with tool_calls is incomplete', () => {
  const entries = [
    {
      step_index: 0,
      type: 'USER_INPUT',
      created_at: '2026-12-20T08:00:00Z',
      content: 'implement feature',
    },
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-20T08:00:05Z',
      model: 'gemini-4-neon-medium',
      input_tokens: 1000,
      cache_read_tokens: 2000,
      output_tokens: 150,
      tool_calls: [{ name: 'read_file', args: { Path: '/tmp/a.ts' } }],
    },
  ];
  const report = analyzeTranscript(entries);
  assert.equal(report.isTurnComplete, false);
  assert.equal(report.finalStepIndex, 1);
});

test('completed multi-model turn computes durations, tokens, subagents, daemons, and anomalies', () => {
  const entries = [
    {
      step_index: 0,
      type: 'USER_INPUT',
      created_at: '2026-12-20T08:00:00Z',
    },
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-20T08:00:10Z',
      model: 'gemini-4-neon-medium',
      input_tokens: 10000,
      cache_read_tokens: 0,
      output_tokens: 500,
      tool_calls: [
        {
          name: 'invoke_subagent',
          args: {
            Subagents: '[{"TypeName":"research"},{"TypeName":"research"}]',
          },
        },
        {
          name: 'run_command',
          args: {
            CommandLine: 'npm run dev',
            IsDaemon: 'true',
            toolSummary: 'Start dev server',
          },
        },
      ],
    },
    {
      step_index: 2,
      type: 'GENERIC',
      created_at: '2026-12-20T08:00:20Z',
      exit_code: 0,
    },
    {
      step_index: 3,
      type: 'USER_INPUT',
      created_at: '2026-12-20T08:01:00Z',
    },
    {
      step_index: 4,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-20T08:01:15Z',
      model: 'gemini-helium-medium',
      input_tokens: 50000,
      cache_read_tokens: 160000,
      output_tokens: 1000,
      tool_calls: [
        { name: 'swarm', args: { action: '"add"', tasks: '["a","b","c"]' } },
      ],
    },
    {
      step_index: 5,
      type: 'GENERIC',
      created_at: '2026-12-20T08:01:20Z',
      exit_code: 1,
    },
    {
      step_index: 6,
      type: 'GENERIC',
      created_at: '2026-12-20T08:01:25Z',
      exit_code: 1,
    },
    {
      step_index: 7,
      type: 'GENERIC',
      created_at: '2026-12-20T08:01:30Z',
      exit_code: 2,
    },
    {
      step_index: 8,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-20T08:02:00Z',
      model: 'gemini-helium-medium',
      input_tokens: 2000,
      cache_read_tokens: 190000,
      output_tokens: 400,
      tool_calls: [],
    },
  ];

  const report = analyzeTranscript(entries);
  assert.equal(report.isTurnComplete, true);
  assert.equal(report.finalStepIndex, 8);
  assert.equal(report.turnDurationMs, 60_000);
  assert.equal(report.sessionDurationMs, 120_000);
  assert.equal(report.turnSubagents, 3);
  assert.equal(report.sessionSubagents, 5);
  assert.equal(report.activeDaemonCount, 1);
  assert.equal(report.daemonLabels[0], 'Start dev server');
  assert.equal(report.turnFailedCommands, 3);
  assert.equal(report.peakContextTokens, 210_000);
  assert.equal(Object.keys(report.byModel).length, 2);

  const codes = report.anomalies.map((a) => a.code);
  assert.ok(codes.includes('repeated-command-failures'));
  assert.ok(codes.includes('active-daemons'));
  assert.ok(codes.includes('high-context-usage'));

  const card = renderDiagnosticCard(report);
  assert.match(card, /Antigravity-Go 任务结项诊断/);
  assert.match(card, /上下文窗口/);
  assert.match(card, /均速/);
  assert.match(card, /gemini-4-neon-medium/);
  assert.match(card, /gemini-helium-medium/);
  assert.match(card, /\/learn/);
  assert.match(card, /\/compact/);
});

test('daemon kill reduces activeDaemonCount and clean turn reports healthy', () => {
  const entries = [
    {
      step_index: 0,
      type: 'USER_INPUT',
      created_at: '2026-12-20T08:00:00Z',
    },
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-20T08:00:02Z',
      model: 'gemini-helium-medium',
      input_tokens: 1000,
      cache_read_tokens: 5000,
      output_tokens: 100,
      tool_calls: [
        { name: 'run_command', args: { IsDaemon: true, toolSummary: 'temp srv' } },
        { name: 'manage_task', args: { Action: 'kill', TaskId: 't1' } },
      ],
    },
    {
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-20T08:00:08Z',
      model: 'gemini-helium-medium',
      input_tokens: 500,
      cache_read_tokens: 5500,
      output_tokens: 200,
      tool_calls: [],
    },
  ];
  const report = analyzeTranscript(entries);
  assert.equal(report.activeDaemonCount, 0);
  assert.equal(report.anomalies.length, 0);
  const card = renderDiagnosticCard(report);
  assert.match(card, /运行健康/);
});

test('low cache hit rate triggers info anomaly after >= 4 calls', () => {
  const entries = [{ step_index: 0, type: 'USER_INPUT', created_at: '2026-12-20T08:00:00Z' }];
  for (let i = 1; i <= 4; i += 1) {
    entries.push({
      step_index: i,
      type: 'PLANNER_RESPONSE',
      created_at: `2026-12-20T08:00:0${i}Z`,
      model: 'gemini-4-neon-medium',
      input_tokens: 5000,
      cache_read_tokens: 100,
      output_tokens: 100,
      tool_calls: i < 4 ? [{ name: 'read_file', args: {} }] : [],
    });
  }
  const report = analyzeTranscript(entries);
  assert.equal(report.isTurnComplete, true);
  assert.ok(report.anomalies.some((a) => a.code === 'low-cache-hit-rate'));
});

test('telemetry computes context usage bar, composition, and respects compact/standard/detailed modes', () => {
  const entries = [
    {
      step_index: 0,
      type: 'USER_INPUT',
      created_at: '2026-12-20T08:00:00Z',
      content: 'a'.repeat(100),
    },
    {
      step_index: 1,
      type: 'SYSTEM_MESSAGE',
      created_at: '2026-12-20T08:00:01Z',
      content: 's'.repeat(50),
    },
    {
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-20T08:00:02Z',
      model: 'gemini-4-neon-medium',
      input_tokens: 10000,
      cache_read_tokens: 40000,
      output_tokens: 200,
      thinking: 't'.repeat(100),
      tool_calls: [{ name: 'read_file', args: { Path: 'x'.repeat(20) } }],
    },
    {
      step_index: 3,
      type: 'GENERIC',
      created_at: '2026-12-20T08:00:05Z',
      content: 'g'.repeat(50),
      exit_code: 0,
    },
    {
      step_index: 4,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-20T08:00:10Z',
      model: 'gemini-4-neon-medium',
      input_tokens: 5000,
      cache_read_tokens: 95000,
      output_tokens: 300,
      content: 'r'.repeat(100),
      tool_calls: [],
    },
  ];

  const report = analyzeTranscript(entries, { contextLimit: 200_000 });
  assert.equal(report.latestContextTokens, 100_000);
  assert.equal(report.contextLimit, 200_000);
  assert.equal(report.contextUsageRate, 0.5);
  assert.equal(report.turnOutputTokPerSec, 50);
  assert.ok(report.contextComposition.totalChars > 0);
  const sumPct =
    report.contextComposition.messagesPct +
    report.contextComposition.toolsPct +
    report.contextComposition.systemPct;
  assert.ok(sumPct >= 99.5 && sumPct <= 100.5);

  const compactCard = renderDiagnosticCard(report, { mode: 'compact' });
  assert.match(compactCard, /上下文窗口/);
  assert.doesNotMatch(compactCard, /内容构成估算/);
  assert.doesNotMatch(compactCard, /并发与后台/);
  assert.doesNotMatch(compactCard, /\| 模型 \|/);

  const standardCard = renderDiagnosticCard(report, { mode: 'standard' });
  assert.match(standardCard, /内容构成估算/);
  assert.match(standardCard, /并发与后台/);
  assert.doesNotMatch(standardCard, /\| 模型 \|/);

  const detailedCard = renderDiagnosticCard(report, { mode: 'detailed' });
  assert.match(detailedCard, /\| 模型 \|/);
  assert.match(detailedCard, /gemini-4-neon-medium/);
});

test('coaching hints detect high tool output ratio, Gemini API without docs MCP, and solo large edits', () => {
  const entries = [
    {
      step_index: 0,
      type: 'USER_INPUT',
      created_at: '2026-12-20T08:00:00Z',
      content: 'add gemini api call across files',
    },
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-20T08:00:10Z',
      model: 'gemini-4-neon-medium',
      input_tokens: 10000,
      cache_read_tokens: 100000,
      output_tokens: 200,
      tool_calls: [
        { name: 'edit_file', args: { Path: '/repo/a.ts', Replacement: 'import { GoogleGenAI } from "@google/genai"' } },
        { name: 'edit_file', args: { Path: '/repo/b.ts', Replacement: 'b' } },
        { name: 'edit_file', args: { Path: '/repo/c.ts', Replacement: 'c' } },
        { name: 'write_file', args: { Path: '/repo/d.ts', Content: 'd' } },
      ],
    },
    {
      step_index: 2,
      type: 'GENERIC',
      created_at: '2026-12-20T08:00:15Z',
      content: 'x'.repeat(2000),
      exit_code: 0,
    },
    {
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-20T08:04:00Z',
      model: 'gemini-4-neon-medium',
      input_tokens: 5000,
      cache_read_tokens: 110000,
      output_tokens: 150,
      tool_calls: [],
    },
  ];

  const report = analyzeTranscript(entries);
  const codes = report.anomalies.map((a) => a.code);
  assert.ok(codes.includes('high-tool-output-ratio'));
  assert.ok(codes.includes('gemini-api-without-docs-mcp'));
  assert.ok(codes.includes('solo-large-turn-swarm-hint'));

  // Calling docs MCP suppresses gemini-api-without-docs-mcp
  const withDocsMcp = [
    ...entries.slice(0, 2),
    {
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-20T08:00:12Z',
      model: 'gemini-4-neon-medium',
      input_tokens: 1000,
      cache_read_tokens: 100000,
      output_tokens: 50,
      tool_calls: [{ name: 'call_mcp_tool', args: { ServerName: 'context7', ToolName: 'query-docs' } }],
    },
    ...entries.slice(2),
  ];
  const reportWithDocs = analyzeTranscript(withDocsMcp);
  assert.equal(
    reportWithDocs.anomalies.some((a) => a.code === 'gemini-api-without-docs-mcp'),
    false
  );
});
