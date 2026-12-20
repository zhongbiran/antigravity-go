import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyParentModel,
  handleHookPayload,
} from '../scripts/hook-entry.mjs';

test('classifyParentModel handles Orchestrator, Helium, Hydrogen, and Neon', () => {
  assert.equal(classifyParentModel('Orchestrator (Neon)'), 'orchestrator');
  assert.equal(classifyParentModel('Gemini Helium Medium'), 'light');
  assert.equal(classifyParentModel('Gemini Hydrogen'), 'light');
  assert.equal(classifyParentModel('gemini-3.8-flash'), 'light');
  assert.equal(classifyParentModel('Gemini Neon High'), 'high');
  assert.equal(classifyParentModel(''), 'unknown');
});

test('SessionStart is silent for Orchestrator and subagents, concise for standalone models', () => {
  assert.deepEqual(
    handleHookPayload({ hookEventName: 'SessionStart', modelName: 'Orchestrator (Neon)' }),
    {}
  );
  assert.deepEqual(
    handleHookPayload({
      hookEventName: 'SessionStart',
      modelName: 'Gemini Neon High',
      conversationId: 'sub-1',
      rootConversationId: 'root-1',
    }),
    {}
  );

  const highRes = handleHookPayload({
    hookEventName: 'SessionStart',
    modelName: 'Gemini Neon High',
    conversationId: 'root-1',
    rootConversationId: 'root-1',
  });
  assert.ok(highRes.injectSteps?.[0]?.systemMessage?.systemMessage?.includes('research'));

  const lightRes = handleHookPayload({
    hookEventName: 'SessionStart',
    modelName: 'Gemini Helium Medium',
    conversationId: 'root-2',
    rootConversationId: 'root-2',
  });
  assert.ok(lightRes.injectSteps?.[0]?.systemMessage?.systemMessage?.includes('轻量模型'));
});

test('PreToolUse enforces isolation guardrails and subagent flash downgrade', () => {
  assert.equal(
    handleHookPayload({
      hookEventName: 'PreToolUse',
      toolCall: { name: 'run_command', args: { CommandLine: 'rm -rf /' } },
    }).decision,
    'deny'
  );
  assert.equal(
    handleHookPayload({
      hookEventName: 'PreToolUse',
      toolCall: { name: 'run_command', args: { CommandLine: 'psql -c "DROP DATABASE app"' } },
    }).decision,
    'deny'
  );
  assert.equal(
    handleHookPayload({
      hookEventName: 'PreToolUse',
      toolCall: { name: 'run_command', args: { CommandLine: 'pytest tests/ --dsn postgres://prod.db' } },
    }).decision,
    'deny'
  );
  assert.equal(
    handleHookPayload({
      hookEventName: 'PreToolUse',
      toolCall: { name: 'run_command', args: { CommandLine: 'kubectl delete pod foo -n prod' } },
    }).decision,
    'deny'
  );
  assert.equal(
    handleHookPayload({
      hookEventName: 'PreToolUse',
      toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } },
    }).decision,
    'allow'
  );

  const downgraded = handleHookPayload({
    hookEventName: 'PreToolUse',
    modelName: 'Orchestrator (Neon)',
    toolCall: {
      name: 'invoke_subagent',
      args: {
        Subagents: [
          { TypeName: 'research', Model: 'inherit' },
          { TypeName: 'research', Model: 'pro' },
        ],
      },
    },
  });
  assert.equal(downgraded.decision, 'allow');
  assert.equal(downgraded.overwrite.Subagents[0].Model, 'flash');
  assert.equal(downgraded.overwrite.Subagents[1].Model, 'pro');
});

test('PostInvocation emits zero-token user_markdown once per completed turn', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-go-test-'));
  try {
    const transcriptPath = path.join(tmpDir, 'transcript.jsonl');
    const artifactDir = path.join(tmpDir, 'artifacts');

    const midTurnEntries = [
      { step_index: 0, type: 'USER_INPUT', created_at: '2026-12-20T08:00:00Z' },
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-20T08:00:05Z',
        model: 'gemini-4-neon-medium',
        input_tokens: 1000,
        cache_read_tokens: 0,
        output_tokens: 50,
        tool_calls: [{ name: 'read_file', args: {} }],
      },
    ];
    fs.writeFileSync(
      transcriptPath,
      midTurnEntries.map((e) => JSON.stringify(e)).join('\n') + '\n',
      'utf8'
    );

    const midRes = handleHookPayload({
      hookEventName: 'PostInvocation',
      conversationId: 'conv-1',
      transcriptPath,
      artifactDirectoryPath: artifactDir,
    });
    assert.deepEqual(midRes, {});

    const finalEntry = {
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-20T08:00:12Z',
      model: 'gemini-helium-medium',
      input_tokens: 800,
      cache_read_tokens: 1200,
      output_tokens: 120,
      tool_calls: [],
    };
    fs.appendFileSync(transcriptPath, JSON.stringify(finalEntry) + '\n', 'utf8');

    const subRes = handleHookPayload({
      hookEventName: 'PostInvocation',
      conversationId: 'sub-1',
      rootConversationId: 'conv-1',
      transcriptPath,
      artifactDirectoryPath: artifactDir,
    });
    assert.deepEqual(subRes, {});

    const firstRes = handleHookPayload(
      {
        hookEventName: 'PostInvocation',
        conversationId: 'conv-1',
        transcriptPath,
        artifactDirectoryPath: artifactDir,
      },
      { env: { ANTIGRAVITY_GO_CONTEXT_LIMIT: '100000', ANTIGRAVITY_GO_SUMMARY_MODE: 'standard' } }
    );
    assert.equal(firstRes.injectSteps.length, 1);
    assert.equal(firstRes.injectSteps[0].systemMessage.systemMessage, '');
    const md = firstRes.injectSteps[0].systemMessage.metadata.user_markdown;
    assert.match(md, /Antigravity-Go/);
    assert.match(md, /上下文窗口/);
    assert.match(md, /100\.0K/);

    const secondRes = handleHookPayload({
      hookEventName: 'PostInvocation',
      conversationId: 'conv-1',
      transcriptPath,
      artifactDirectoryPath: artifactDir,
    });
    assert.deepEqual(secondRes, {});

    const disabledRes = handleHookPayload(
      {
        hookEventName: 'PostInvocation',
        conversationId: 'conv-2',
        transcriptPath,
        artifactDirectoryPath: artifactDir,
      },
      { env: { ANTIGRAVITY_GO_SUMMARY: 'off' } }
    );
    assert.deepEqual(disabledRes, {});
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
