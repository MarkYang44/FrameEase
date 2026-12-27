---
name: frameease-ui
description: Use for every FrameEase page, component, layout, style, theme, UI copy or interaction change. Read the design contract before editing and verify the rendered desktop, tablet and phone previews after edits.
---

# FrameEase UI

在仓库根目录执行，全程使用本地模拟数据。不要连接真实转码桥或带入私人文件。

1. 开始每轮 UI 变更前必须运行 `npm run design:read`，阅读 DESIGN.md、本文件、design/tokens.json 和 design/responsive.css。明确主操作、内容优先级、状态及中英文最长文案。保留已有用户改动。
2. 运行 `npm run design:baseline` 留存改动前截图。首次使用先 `npm ci`，没有浏览器时 `npx playwright install chromium`。也可用 PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH 指定本机 Chrome。
3. 按规范实现。复用 src/components/ui.tsx，修改源变量和响应式规则后运行 `npm run design:sync`。新页面或关键状态必须补到 tests/ui/visual.audit.ts 的渲染场景。
4. 运行 `npm run design:fix` 同步生成物、检查设计约束、启动 Vite 和 Playwright、渲染并截图。打开 artifacts/design/current/index.html 及 report.json，对照 before 和 current。逐个查看桌面、平板、手机的实际 PNG，包括改动区域滚动后的状态。检查主次关系、对齐、密度、留白、对比、焦点、触控、长文本、裁切和操作可达性。
5. 有问题就主动定位到组件或变量，直接修复源文件并回到第 4 步。生成器只自动修复派生文件，布局和审美问题由执行此 Skill 的代理看图修复。不可只靠几何检测或更新基准图放行。阻塞时记录未验证项。
6. 运行 `npm run design:verify` 复验设计、类型、单测、生产构建、交互测试和截图，确认最终图与验收结果。交付时附上截图或报告路径、修复点、验证范围和仍存在的风险。浏览器模拟不代表真机或原生编码验证。
