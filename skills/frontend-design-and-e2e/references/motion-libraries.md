# 动效组件库按需选型表（L1 / L2）

> 仅在进入 **L1 轻动效档** 或 **L2 展示级档** 时查阅；**L0 默认档（后台、工具、常规业务页）直接跳过本文档**。

| 库 | 链接 | 档位 | 核心强项 | 适用场景 | 注意事项 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Motion Primitives** | https://motion-primitives.com | **L1 / L2** | 克制自然的物理微交互（弹性数字、手风琴、磁性按钮等） | 业务产品微反馈、通用交互升级（首选） | 与项目已有 Motion / Framer Motion 版本保持一致 |
| **Animate UI** | https://animate-ui.com | **L1** | 自带统一过渡动画的基础 UI 原语（Dialog、Tabs、Tooltip 等） | 需要统一动效语言的 Web App | 与已有 Radix / shadcn 组件并存时避免重复封装 |
| **React Bits** | https://reactbits.dev | **L2** | 文字动效、WebGL/Canvas 背景、趣味交互最全 | 官网 Hero 区、创意展示页、个人主页 | 重背景易耗 GPU，移动端/低配设备需降级 |
| **Aceternity UI** | https://ui.aceternity.com | **L2** | 3D 卡片、光束、视差、Bento Grid 等展示级组件 | SaaS 官网、产品发布页 | 辨识度高易撞脸，禁止多处叠加导致页面花哨 |
| **Cult UI** | https://cult-ui.com | **L2** | 精致偏设计感的创意交互小组件 | 品牌页、作品集、特色功能展示卡 | 复制使用前核查键盘焦点、ARIA 标签与对比度 |
| **Libraries.dev** | https://libraries.dev | **索引** | 动效与前端交互库聚合导航 | 临时找不到合适方案时检索新库 | 选定后回原仓库核实维护状态、依赖体积与协议 |

## 选型与落地清单

1. **一屏一焦点**：L2 页面每屏最多保留 1 个高辨识度动效焦点，其余模块保持安静和精准对齐。
2. **先查依赖再复制**：核对 `package.json` 的 React、Tailwind 与动画库版本，优先直接复用现有 `motion` / CSS 变量。
3. **默认降级与性能**：
   - 包裹 `MotionConfig reducedMotion="user"` 或响应 `@media (prefers-reduced-motion: reduce)`；
   - 仅在 `transform` / `opacity` 上做高频动画，控制大面积 `backdrop-filter: blur`；
   - 首屏标题与主 CTA 禁止使用长延迟入场动画拖慢首屏可见时间（LCP）。
4. **交付前验收**：仍须回到 `SKILL.md` 第 3 节，完成真实构建与浏览器 Console / 布局 / 响应式零报错检查。
