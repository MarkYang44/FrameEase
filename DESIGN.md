# FrameEase 设计规范

## 以 Apple Human Interface Guidelines 为主

FrameEase 是面向 macOS、Windows 的本地批处理工具。偶尔压缩视频的人要一眼看到如何添加文件、选择质量和开始处理。熟悉 FFmpeg 的用户还要快速核对长文件名、音轨、编码参数、进度及失败原因。界面由 Tauri WebView、React、CSS Grid 和自定义控件渲染，保留现有键盘操作和中英文切换。

| 依据 | 采用的原则 | 在 FrameEase 的决策 |
| --- | --- | --- |
| [Apple HIG · Layout](https://developer.apple.com/design/human-interface-guidelines/layout) | 阅读顺序、留白、对齐、安全区、可变窗口与本地化 | 主体系。按 macOS 文稿工具组织窗口，先显示输入与任务列表，输出检查器放在右侧。首要动作突出，高级参数折叠。使用系统字体、原生标题栏、键盘操作和文件选择器。缩放窗口时保持任务与设置。 |
| [Material 3 · Canonical layouts](https://m3.material.io/foundations/layout/canonical-examples/overview) | 主区和 supporting pane 的关系 | 只参考窄屏下主辅区的切换。参数作用于即将入队的文件，历史任务保存独立快照。选择一行不能改变输出设置。 |
| [Fluent 2 · Layout](https://fluent2.microsoft.design/layout) | 按距离分组，固定与弹性区域混排 | 辅助校验 Windows 的文案长度、密集行间距和触控面积。断点按本项目内容定。 |

### macOS 风格的落地边界

- [分栏视图](https://developer.apple.com/design/human-interface-guidelines/split-views)和[侧边栏](https://developer.apple.com/design/human-interface-guidelines/sidebars)采用浅色差分层。常规宽度用单层图标加短标题，选中行用圆角底与强调色，参数与队列各自纵向滚动。窗口变窄时收起侧栏文字或改用底栏。
- [工具栏](https://developer.apple.com/design/human-interface-guidelines/toolbars)把同类操作放在一起。只突出下一步操作，次要命令收入菜单。[分段控件](https://developer.apple.com/design/human-interface-guidelines/segmented-controls)只放同类互斥选项，等宽、短标签、选中面略微浮起。
- [材质](https://developer.apple.com/design/human-interface-guidelines/materials)只用于导航或悬浮控件，正文和视频区域保持中性实底，降低透明度时使用实色。WebView 通过 CSS 表达层次，避免仿造系统窗口按钮或要求原生 Liquid Glass API。
- [字体](https://developer.apple.com/design/human-interface-guidelines/typography)随系统变化，以字重和间距组织层级。大标题只用于独立页面，压缩参数用小标题，文件名优先于技术细节。

## 设计变量

以 [design/tokens.json](design/tokens.json) 为唯一数值源。[design/responsive.css](design/responsive.css) 用命名断点编排布局。运行 `npm run design:sync` 生成 `src/tokens.css`，基础样式直接引用变量。不要手改生成文件。下列数值均为项目采用的 CSS px。

| 维度 | 变量及用法 |
| --- | --- |
| 字体 | `--font` 优先系统 UI 字体，中文回落苹方、微软雅黑。数字等宽。辅助 / 小号 / 正文 / 分组 / 标题用 `--fs-xs/sm`、`--fs`、`--fs-lg/xl`，依次 12、13、14、16、22。正文行高 1.45，标题 600。 |
| 色彩 | 中性背景 `--bg/panel/surface/sunken`，文字 `--text/2/3`，系统风格蓝色 `--accent` 标识主操作和焦点。运行、成功、失败、待确认用 `--run/ok/bad/ask` 搭配 soft 底色和文字或图标。亮、暗及跟随系统共用语义名。普通文本与实际底色对比目标至少 4.5∶1。 |
| 间距 | `--space-*` 以 4 为基准。2、6、10 用于图标与密集行微调。组内 8，分组 16–24，页面边距 12–28。 |
| 栅格 | `--nav-w` 176，`--ins-w` 344，中间 minmax(0,1fr)。工具页 `--page-max` 860，表单标签和值分列。内容用可伸缩网格，长路径允许换行，单行文件名截断时保留完整 title。 |
| 圆角和阴影 | 标签、控件、弹窗用 `--r-sm/r/r-lg` 6、10、16。常规区块平铺，选中项用 `--shadow-select`，菜单、对话框用 `--shadow-pop`。 |
| 组件 | `--control-sm/control/control-lg` 高 28、32、36，图标按钮 `--icon-btn` 28。紧凑布局主操作及导航目标至少 44，工具栏按钮使用胶囊轮廓。焦点描边可见，禁用状态明确，支持减少动态效果。 |

## 窗口与阅读顺序

| 宽度 | 规则 |
| --- | --- |
| ≥1120 | 导航、队列和输出设置并排，设置入口固定在左下。 |
| 920–1119 | 收紧边距和辅助栏，优先保留队列空间。原生最小窗口 920×620，默认 1280×820。 |
| 640–919 | 左导航保留，队列与输出设置切换显示。 |
| <640 | 底部六项导航，单栏表单，操作换行。窄屏摘要随正文滚动，表格按字段重排。最低验收宽度 320。 |

只对当前可用空间做判断。平板和手机是浏览器响应式验收尺寸。队列、参数区、工具页可独立纵向滚动，不允许页面级横向滚动或遮挡操作。检查错误提示、超长路径、中英文、明暗主题、对话框和空状态。画面预览保持源比例。

## 交付标准

按 [SKILL.md](SKILL.md) 执行。每次修改前读规范并确认目标和状态，修改后生成实际 PNG，检查报告并逐档看图。优先修复错误约束、换行、间距及层级，修复后复测。禁止通过整体缩放、全局裁切或跳过失败样例消除告警。
