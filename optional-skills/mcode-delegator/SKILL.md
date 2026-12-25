---
name: mcode-delegator
description: 在 Antigravity Orchestrator 会话中，将边界清晰的确定性编码批次、单测补全或本地 git diff 审查安全委派给本机 MiniMax Code CLI（mcode），充分利用 MiniMax Token Plan 订阅额度并防止长挂死与上下文膨胀。
---

# MCode Delegator（MiniMax Code CLI 科学委派）

通过插件内置包装脚本调用本机 `mcode exec`（自动开启 `--prompt-mode coding`、`--ptc`、`--advisor off`、`--output-format json` 与硬超时保护），只回传 **≤20 行**精简摘要给 Antigravity，不污染主会话上下文。

## 1. 适用与不适用边界

- **优先委派给 `mcode`**：
  - 已有清晰 `/plan` 或明确规格的多文件功能实现、样板代码生成、批量机械重构
  - 单元测试补全、类型修复、脚本编写
  - 本地改动差异审查（使用 `--preset review`；也适合作为重大方案或高危 Diff 的异构模型独立“第二意见”盲审）
- **不要委派给 `mcode`**：
  - 需要交互式浏览器验收 / 截图检查的任务
  - 需求模糊、需要频繁向用户追问澄清的探索任务
  - 会启动常驻 dev server / watch / 长期后台进程的任务

## 2. 科学模型与思考档位矩阵

基于 MiniMax Code CLI `0.8.9` 与 `token_plan` 订阅配置，**默认严禁开启 1M 上下文档位**：

| 预设 (`--preset`) | 模型 | 思考档位 (`--effort`) | 步数上限 | 超时 | 适用场景 |
| :--- | :--- | :--- | ---: | ---: | :--- |
| `fast`（默认） | `minimax/DeepSeek-Flash` (`DeepSeek-Flash-1214`) | `low` | 10 | 90s | 样板代码、简单单文件修改、补测试、日常快速委派 |
| `standard` | `minimax/MiniMax-M3.1-Flash` | `medium` | 15 | 120s | 日常多文件功能实现与重构 |
| `heavy` | `minimax/MiniMax-M4` | `medium` | 18 | 180s | 复杂跨模块逻辑、疑难 Bug 定向修复 |
| `review` | `minimax/MiniMax-M3.1-Flash` | `medium` | - | 120s | `mcode exec review` 本地 git diff 审查 |

> 包装脚本已默认注入 `--ptc`（Programmatic Tool Calling，通过 QuickJS WASM 批量执行读写/搜索，显著降低上下文与额度消耗）与 `--advisor off`（避免双重调用烧额度）。

## 3. 调用方式

```bash
# 默认快速委派（fast = minimax/DeepSeek-Flash / DeepSeek-Flash-1214，可省略 --preset）
node ~/.gemini/config/plugins/antigravity-go/scripts/mcode-run.mjs \
  --cwd /path/to/repo \
  --file src/foo.ts \
  --prompt "为 foo.ts 中的工具函数补齐边界单测"

# 升级到标准多文件实现（standard = minimax/MiniMax-M3.1-Flash）
node ~/.gemini/config/plugins/antigravity-go/scripts/mcode-run.mjs \
  --preset standard \
  --cwd /path/to/repo \
  --prompt "按计划修改 src/foo.ts 并补齐对应单元测试，最后跑相关单测确认通过"

# 本地 git diff 审查
node ~/.gemini/config/plugins/antigravity-go/scripts/mcode-run.mjs \
  --preset review \
  --cwd /path/to/repo
```

## 4. 有界委派模板（省步数防空转）

派发 `--prompt` 时尽量压缩为五段式，避免 `mcode` 无止境翻文件或反复绕路：

```text
TASK: 要完成的具体改动
SOURCES: 只允许重点参考的 2~4 个文件/目录
OUTPUT: 期望的产物与验证命令
STOP WHEN: 满足哪些条件即立即结束（如相关单测通过）
IF STUCK: 卡壳或报错 2 次时直接停下返回原因，禁止自行反复绕路
```

## 5. 并发与熔断纪律

1. **并发上限**：同一批最多并行 **2~3 个** `mcode-run.mjs`（绝不超过 4 个），且各任务修改的文件归属必须严格互斥。
2. **2 次失败即熔断**：同一子任务连续失败或超时达到 **2 次**时，立即停止重试 `mcode`，改由 Antigravity 原生 Executor 接管或回报规划者。
3. **验证闭环**：委派完成后，主会话必须核对 `git status` / 关键测试结果，再向用户交付。
