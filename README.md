# Antigravity Go

面向 **Antigravity 原生 `Orchestrator` 工作流**的零冲突工程技能包、生产安全硬闸与**零 Token 任务结项诊断台**。

- **零常驻 `rules/AGENTS.md`**：不抢 `/grill-me`、`/plan`、`/swarm` 主流程，平时零额外上下文开销。
- **装完即用 9 个核心技能 + 1 个可选委派技能**：按需触发，覆盖编码纪律、跨端契约、隔离安全、前端验收、Rust 硬件、根因熔断、安全审计、Gemini API 实时文档/切片与三视角项目复盘；安装时可按需启用 MiniMax `mcode` 委派技能（默认 `fast` = `DeepSeek-Flash-1214`）。
- **零 Token 结项诊断卡片**：任务结束自动解析 `transcript.jsonl`，通过 `metadata.user_markdown` 直接渲染给用户看（模型不可见、消耗 0 token）。

## 内置技能（9 个核心 + 1 个可选委派）

| 技能 | 定位 |
| :--- | :--- |
| `minimal-change-discipline` | 吸收 `ponytail` 精髓：先复用再新建、最小必要改动、拒绝过度设计 |
| `contract-first-architect` | 跨端/跨模块单一真源契约与会红的契约测试 |
| `backend-data-isolation` | 后端安全基线、可回滚迁移与测试环境物理隔离 |
| `frontend-design-and-e2e` | Design Tokens、四态完备、构建闸与真实浏览器 E2E（未装外部设计技能也可独立运行） |
| `rust-hardware-protocol` | Rust 串口/USB/BLE 协议、`no_std`、`unsafe`/FFI 与 Mock 隔离 |
| `root-cause-and-escalation` | 证据与假设隔离、先红后绿最小复现、连续报错熔断 |
| `security-diff-review` | 高危 Diff/PR 差异化安全审计与强制误报剔除 |
| `gemini-api-and-slicing` | Gemini API 优先查实时文档 MCP（防过时 SDK）、Decisions API 批量粗筛与大文件/媒体按需 File Slicing |
| `review-and-reflection` | 技术经理 / 项目经理 / CEO 三视角项目复盘与 Notion 复盘库沉淀 |
| `mcode-delegator`（可选） | 安装时选择启用 `--delegate mcode` 才加入；默认 `fast`（`minimax/DeepSeek-Flash` / `DeepSeek-Flash-1214`） |

## 伴生插件生态（可选增强，缺失不影响内置能力）

| 类别 | 插件 / 工具 | 说明 |
| :--- | :--- | :--- |
| 内置核心 | `antigravity-go` | 9 个核心工程技能 + 安全硬闸 + 子代理降档 + 零 Token 结项诊断卡（可选启用 `mcode-delegator`） |
| 推荐伴生 | `context7` | 最新库/框架文档查询 |
| 推荐伴生 | `modern-web-guidance-plugin` | 现代 HTML/CSS/JS 与 CWV 规范 |
| 推荐伴生 | `demolab` | 视觉设计增强（`gemini-frontend-design` / `nano-banana-parallax` / `deep-research`）；安装：`agy plugin install https://github.com/google-gemini/demolab` |
| 可选执行 | `mcode` (MiniMax Code CLI) | 搭配 MiniMax Token Plan 执行有界编码批次 |

运行 `node scripts/install.mjs --check` 可随时自检上述伴生插件与 `mcode` 的就绪状态。

## 自动化 Hook 能力

1. **`PreToolUse` 安全隔离硬闸**（`run_command`）：拦截根目录 `rm -rf`、生产库/Redis 清空、测试直连生产 DSN、`kubectl delete -n prod`。
2. **`PreToolUse` 子代理自动降档**（`invoke_subagent`）：高阶模型 / `Orchestrator` 下未显式指定模型的 `research` / `fast-worker` 自动降档为 `flash`。
3. **`SessionStart` 条件提示**：原生 `Orchestrator` 与子代理**完全静默（0 token）**；仅在独立单模型（BYOK）会话注入极简兜底提示（已包含 `helium` 识别）。
4. **`PostInvocation` 零 Token 任务结项诊断卡片**：每轮执行彻底完成后自动弹出一次（按 `finalStepIndex` 去重）：
   - **IDE 式单行遥测条**：本轮耗时（含输出均速 `~tok/s`）· 累计耗时 ｜ 累计 Token · 缓存命中率
   - **上下文窗口进度条**：16 格可视化进度条 + 当前/上限/峰值 Token（`standard`/`detailed` 含消息/工具/系统内容构成估算）
   - **并发与后台状态**：Subagent 数、疑似仍在运行的后台守护任务数、命令异常退出次数
   - **分模型统计表**：多模型（Planner vs Executor）自动展示；`detailed` 模式单模型也展示
   - **自动异常诊断与结项提醒**：重复命令报错、未清理后台进程、上下文峰值偏高（建议 `/compact`）、低缓存命中率、工具输出占比过高（建议切片）、涉及 Gemini API 未查文档 MCP、单会话多文件大改未并发（建议 `/swarm` 与轻量 worker）、项目 `AGENTS.md`/`GEMINI.md` 膨胀提醒、`/learn` 沉淀与 `/review-and-reflection` 复盘提示

## 安装与卸载

```bash
# 默认交互安装：自动询问是否启用额外的委派 CLI（当前仅支持 mcode，默认 fast = DeepSeek-Flash-1214）
node scripts/install.mjs

# 非交互安装：显式启用 / 不启用 mcode 委派技能
node scripts/install.mjs --delegate mcode
node scripts/install.mjs --delegate none

# 仅执行伴生插件与 mcode 环境自检
node scripts/install.mjs --check

# 复制安装（适合分发场景）
node scripts/install.mjs --copy --delegate mcode

# 预览 / 卸载
node scripts/install.mjs --dry-run
node scripts/install.mjs --uninstall

# 查看可选伴生工具（chrome-devtools-mcp / codegraph）
node scripts/install.mjs --companions
```

## 环境变量开关

| 变量 | 默认值 | 作用 |
| :--- | :--- | :--- |
| `ANTIGRAVITY_GO_GATE` | `on` | 设 `off` 临时跳过全部 Hook |
| `ANTIGRAVITY_GO_TOKEN_SAVER` | `on` | 设 `off` 仅关闭 `SessionStart` 提示与子代理自动降档 |
| `ANTIGRAVITY_GO_SUMMARY` | `on` | 设 `off` 仅关闭 `PostInvocation` 结项诊断卡片 |
| `ANTIGRAVITY_GO_SUMMARY_MODE` | `standard` | 结项卡片显示模式：`compact` / `standard` / `detailed` |
| `ANTIGRAVITY_GO_CONTEXT_LIMIT` | `1000000` | 上下文窗口进度条分母（单位 Token） |
| `MCODE_BIN` | 自动探测 | 显式指定 `mcode` 可执行文件路径 |

## 运行测试

```bash
node --test ./test/*.test.mjs
```
