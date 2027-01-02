# FrameEase 的材质与交互

FrameEase 是一款本地批处理工具。队列需要同时呈现文件名、状态、编码参数和失败原因。按 [Apple 对 Liquid Glass 的说明](https://developer.apple.com/videos/play/wwdc2025/219/)，把光学反馈放在导航和操作层，任务、表格、预览保留稳定的阅读底色。

## 五个项目如何取舍

| 项目 | 可用能力 | 和当前项目的适配 |
| --- | --- | --- |
| [Glisse](https://github.com/0kzh/glisse) | React 控件自带样式、弹簧动画和局部折射 | 采用并锁定 1.0.4。只需现有 React 与 React DOM，复用 Button、Checkbox、Glass、Slider。 |
| [Liquid Glass UI](https://github.com/bilalgursen/liquid-glass) | React 19、WebGL2、UI SDK，按需复制组件 | 适合已有 Tailwind 4 与对应别名的工程。这里会增加样式集成和维护成本。 |
| [Android Liquid Glass](https://github.com/Kyant0/AndroidLiquidGlass) | Compose Multiplatform 的 Backdrop 材质 | 底层效果可借鉴，当前 Tauri 页面使用 DOM，无法直接复用 Compose 控件。 |
| [Liquid DOM](https://github.com/AndrewPrifer/liquid-dom) | React 绑定和 WebGPU 场景 | 项目说明中的 HTML 合成依赖实验性 Canvas Draw Element。桌面交付不能要求用户开启浏览器实验功能。 |
| [Liquid Glass Widgets](https://github.com/sdegenaar/liquid_glass_widgets) | Flutter 组件，按渲染能力选择不同着色方案 | 借鉴按能力降级的思路。引入 Flutter 会增加一套运行时。 |

## 平台分工

[Tauri 使用平台 WebView](https://v2.tauri.app/reference/webview-versions/)。平台来自启动信息的 `app.platform`，由 `App.tsx` 写到文档根元素，挂载到 body 的菜单和弹窗也能继承。两端共享页面、数据、原生文件选择和标题栏。以下效果绘制在 WebView 内，不需要开启透明窗口或安装额外运行时。

- **macOS** 使用贴边侧栏，选中行以小圆角和弹性过渡反馈切换。WKWebView 通过局部高光和背景模糊区分前景控件。按住滑块时，Glisse 直接在滑块下重绘并折射轨道。松开后移除可见绘制层。菜单保留高不透明度，避免底下的文字干扰阅读。
- **Windows** 参考 [Mica](https://learn.microsoft.com/en-us/windows/apps/design/style/mica) 的稳定基底和 [Acrylic](https://learn.microsoft.com/en-us/windows/apps/design/style/acrylic) 的临时表面。使用小圆角控件、侧边选中条、短过渡和原生范围输入。支持时，Chromium 在临时菜单和空状态导入按钮上应用 SVG 位移滤镜。详情见 [Glisse 的折射实现](https://github.com/0kzh/glisse/blob/main/src/internal/refraction.ts)。
- **两端共用**中性纯色背景、扁平胶片与音符图标，任务行以细线分隔。移动指针只更新当前控件的局部高光。触摸导入按钮时改变模糊与弹性形变，取消后复位。分段选择保留逐项禁用、说明和方向键。弹窗保留原生 dialog 焦点管理。工作中的工具栏与每条队列记录不创建独立折射层，不持续抓取整窗画面。

## 降级与复验

1. 在“设置 → 外观”打开“减少透明度”。仅本机 WebView 记住选择，存储不可用时只在本次会话生效。能读取系统减少透明度、增强对比度或强制颜色偏好时，系统优先。部分 WKWebView 读不到透明度偏好，可手动打开。
2. 无 WebGL 时验证范围输入仍能拖动和使用键盘。关闭背景滤镜后检查菜单、对话框底色。减少动态效果时检查导航直接切换。强制颜色下检查进度条、键盘焦点、勾选和状态文字。
3. 按 [页面开发流程](../SKILL.md) 运行 `npm run design:verify`，再在有动画的预览中检查滑块、菜单、触控取消和长队列滚动。静态截图启用减少动态效果，便于复现尺寸与文案。
4. WebView 真机验收分别覆盖 macOS 与 Windows，特别检查 920×620、系统缩放、键盘导航和图形加速关闭的情况。浏览器切换平台标志只验证相应前端分支。
