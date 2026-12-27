# FrameEase 页面开发

修改页面、组件、样式、布局、主题、界面文案或交互前，必须使用 `$frameease-ui` 并运行 `npm run design:read`，先读 DESIGN.md、SKILL.md 和设计变量。即使没有自动加载 Skill，也必须按根目录 SKILL.md 执行。

每次改动后必须实际渲染桌面、平板、手机尺寸并查看截图。发现错位、溢出、不合理留白或层级问题时主动修复并重新渲染，直至通过。提交前运行 `npm run design:verify`。不得将真实用户文件写入视觉测试或 CI 产物。
