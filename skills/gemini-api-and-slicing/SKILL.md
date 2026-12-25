---
name: gemini-api-and-slicing
description: 编写或调试 Gemini API（@google/genai、google-genai、Vertex AI、AI Studio）、批量分类/打分粗筛（Decisions API）及向模型传递大文件/PDF/Office/音视频时按需激活。优先查实时文档 MCP 避免过时 SDK 幻觉，并强制按需切片控制 Token 与上下文噪声。
---

# Gemini API 实时文档与文件切片规范

仅在涉及 Gemini API/SDK 开发或多模态大文件输入时生效（平时 0 token）。

## 1. 先查实时文档，再写代码

训练数据存在截止日期，写 `@google/genai`、`google-genai`、Vertex AI 或模型 ID/参数前：

1. **优先查询实时文档 MCP**：若环境已安装 `context7` 或 Gemini Docs MCP（`https://aistudio.google.com/docs/coding-agents`），先检索当前 SDK 用法、模型名与参数签名。
2. **禁止凭记忆猜旧接口**：发现旧版包名（如废弃的 SDK 入口）或不确定流式/结构化输出字段时，先查文档确认。

> 官方评测（2026-04）：**Docs MCP + Agent Skills** 可将通过率提升至 **96.3%**，每个正确答案减少 **63% token**。

## 2. File Slicing 按需切片

向 Gemini API 传递大文件（PDF、Office/OpenDocument、音视频）时，优先只请求当前任务需要的部分，避免整包塞入上下文和浪费计费：

- **PDF / 文档**：只切所需页码范围或内容层。
- **电子表格**：只选目标 Sheet 标签与单元格范围。
- **音视频**：只传相关时间段片段。

Agent 自身读取本地大文件或长日志时同理：优先使用 `StartLine`/`EndLine` 切片或 `rg` 精准过滤，禁止无范围整文件吞入上下文。

## 3. 批量筛选/打分优先评估 Decisions API

当任务涉及大批量分类、打分、合规筛选或线索初筛（数十至数百条以上）时：

1. **先评估 Gemini Decisions API 做粗筛**：生成式模型（即使 Flash）对大批量数据逐条输出长文本既慢又贵；Decisions API 近乎零输出 Token（只返回 yes/no 或分值），适合先低成本过滤掉大部分低价值条目，再把少数赢家交给主模型（Neon / Flash）精加工。
2. **先查实时文档确认参数**：调用前通过 `gemini-api-docs` / `context7` MCP 确认当前 Decisions API 的 endpoint、请求体与响应结构，避免凭记忆猜旧字段。

## 4. 最小验证

- 代码改完后至少运行一次相关单测、类型检查或最小请求冒烟，确认参数与返回结构符合当前 SDK。
