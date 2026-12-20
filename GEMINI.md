# Antigravity Go Maintenance Rules

维护 `antigravity-go` 插件仓库时必须遵守以下硬约束：

1. **Orchestrator 零冲突铁律**
   - 严禁在插件分发目录中引入常驻 `always_on` 的 `rules/AGENTS.md`。
   - `SessionStart` 在原生 `Orchestrator` 与子代理会话下必须保持完全静默（0 token）。

2. **Hook 与 Manifest 协议约束**
   - `PostInvocation` 诊断报告必须保持 `systemMessage: ""` + `metadata.user_markdown`（对模型不可见，消耗 0 token）。
   - 严禁在 `plugin.json` 或 Hook stdout JSON 中输出规范外的未知顶层字段。
   - 严禁手改 `~/.gemini/config/config.json`；引导用户开关/卸载插件统一使用 `customization://<dir>` 链接。

3. **可选委派 CLI 与成本护栏**
   - 可选外部 CLI 委派技能（如 `mcode-delegator`）必须放在 `optional-skills/` 而非 `skills/`，由 `scripts/install.mjs` 按用户选择动态组装（非 `mcode` 场景下已安装目录不得包含 `skills/mcode-delegator`）。
   - `scripts/mcode-run.mjs` 的默认预设保持 `fast`（`minimax/DeepSeek-Flash`，`--effort low`），严禁默认开启 `1000000` 高消耗上下文档位。

4. **变更验证闸**
   - 修改 `scripts/` 或 `hooks.json` 后，必须运行 `node --test ./test/*.test.mjs` 全部通过，并使用 `./scripts/run-node.sh ./scripts/hook-entry.mjs` 完成一次冒烟校验。
