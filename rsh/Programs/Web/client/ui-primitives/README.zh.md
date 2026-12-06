---
description: "dsh Web 客户端共享的零 Cordis React 组件：控件、Workspace 行、目录浏览、聊天转录与 composer 展示、图标、Markdown 与 agent 输出卡片。"
kind: "package-library"
---

# @redspark/rsh-client-ui-primitives

[English](README.md) | 中文

## 概述

使用 `dsh-client-ui-primitives` 为 Web 客户端构建共享控件、侧边栏、聊天视图、首次引导和 agent 输出卡片。它提供 Workspace 与 Session 行、目录浏览、`SidebarPathBar`、Session 文件树行和 Markdown、代码、HTML、图片预览、聊天与 composer 布局、图标、浮层、Settings 表单，以及安全的 Markdown、代码、终端、文件、差异、搜索、网页和 JSON 渲染。组件使用 React 与 `--dsw-*` token，接收本地化文案和数据回调，不 import Cordis。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

本包是 Web 壳的构建输入。静态 ESM 为 Vite 保留第三方导入和样式；独立消费方自行提供开发依赖（[依赖规则](../AGENTS.md#dependency-declaration)）。

只要 Web 客户端需要标准控件或 agent 输出渲染器，就用这些原子组件拼装功能 UI。它们只经 React 渲染，并从主题取得 `--dsw-*` 设计 token，因此无需导入主题或 slot 系统即可适配任意插件。

<a id="component-catalog"></a>
### 组件目录

在功能包里写控件之前，先查这张表。插件无法导入另一个插件的组件，因此本包是控件唯一可以共享的地方：合适的就复用，有意的视觉差异提升成 prop，而不是另起一份拷贝。

| 导出 | 是什么 |
|---|---|
| `Button` | 可点击操作；`variant` 选择 `primary`、`ghost`、`outline` 或 `toolbar`。 |
| `Switch` | 36×20 的双态开关。`label` 必填，控件不可能在没有名称的情况下发布。 |
| `Input` | 单行文本输入，用于搜索框与行内表单。 |
| `Menu` | 由条目、分隔线与分组标题构成的下拉菜单，支持嵌套子菜单。 |
| `ModelPicker` | Composer 模型与推理选择器；数据目录、当前选择、操作和本地化文案均由 owner 提供。模型与 effort 行遵循 `locked` 和选择中的状态；加载时保持已打开菜单可见。 |
| `Pill` | 可选中的胶囊按钮，用于视图切换与筛选器；接受 `active` 与 `onClick`。 |
| `Tag` | 只读胶囊徽章；`tone` 选择八种配色之一。 |
| `StateDot` | 状态标记：`done`、`warning`、`ongoing`、`error` 或 `idle`。它是 `aria-hidden` 的，名称由渲染点提供。 |
| `ProjectRowItem`、`SessionNodeItem`、`SearchResultItem` | 通过 props 提供数据的 Workspace 与 Session 行，由 legacy 和 native 侧边栏组合共享。Project 和 Session 树行接受 owner 提供的 `tabIndex`；Enter 和 Space 会触发行操作。`SessionNodeItem.allowRemove` 可在 owner 仅支持归档时隐藏 legacy 确认操作。 |
| `WorkspaceSectionHeader`、`WorkspaceSectionEmpty` | 通过 props 提供数据的 Workspace 分区标题和本地化空状态，由侧边栏组合共享。 |
| `DirectoryBrowser` | 由回调驱动的 Miller 分栏目录选择器，支持路径导航、创建文件夹、显示隐藏条目，并由 owner 提供本地化文案。 |
| `SidebarPathBar` | 文件面板与会话详情共用的自适应路径栏；调用方传入路径、可选的前导图标和尾部控件。 |
| `WorkspaceFileTreeRows` | 通过 props 提供数据的目录与文件行，由 legacy 文件树 tab 和 Native 会话详情共享。调用方提供列表状态、文案及打开或展开回调，也可以传入当前文件路径和已加载文件的筛选条件。 |
| `WorkspaceCodePreview`、`WorkspaceMarkdownPreview`、`WorkspaceHtmlPreview`、`WorkspaceImagePreview` | legacy 文档查看器与 Native 工作区预览共享的零 Cordis 展示组件；owner 提供文件内容、本地化文案和 HTML 关联文件读取器。 |
| `LoadingIndicator` | 文件与文档预览共用的本地化加载状态。 |
| `ConnectionIndicator` | 行内连接恢复控件，覆盖断线、重试与已恢复三种状态。 |
| `ChatTranscript`、`ChatTurnGroup`、`ChatUserMessage`、`ChatAssistantMessage`、`ChatReasoningDisclosure`、`ChatContextMessage`、`ChatTurnActivity` | legacy 与 Native 聊天视图共享的轮次分组、转录节奏、消息外框、折叠推理与上下文行，以及运行中轮次标签。 |
| `ChatMessageActionRow`、`ChatMessageCopyAction`、`ChatMessageActionMeta` | 共享消息复制操作与弱化的元信息行。 |
| `ChatComposerCard`、`ChatComposerToolbar`、`ChatComposerButton`、`ChatComposerSelect`、`ChatWelcome` | 共享 composer 表面及控件，以及品牌化的空对话主视觉。 |
| `ChatMascotHero` | 用于欢迎页和会话悬浮位置的零 Cordis 吉祥物精灵、气泡与动效展示。 |
| `DisclosureRow` | 24px 紧凑折叠行，标题与内容左右排列。 |
| `Modal` | 页面遮罩之上的居中对话框。 |
| `SettingsPanel` | 1080×700 居中 Settings 对话框，带本地化导航、关闭按钮和页面内容。Tab 与 Shift+Tab 会留在对话框内；关闭后焦点返回打开对话框的元素。 |
| `ProviderEditor`、`CustomProviderCard`、`ModelListEditor`、`DeepSeekModelsEditor`、`EditorFooter` | 通过 props 提供的 API 提供方表单和模型列表编辑器，供 Settings 页面共享。 |
| `RiskConfirmation` | 以显式复选框把关的敏感操作确认。 |
| `OnboardingSurface`、`OnboardingModal` | 首次引导舞台与阻塞式模态框外框；挂载期间都会保持应用根节点 inert。 |
| `WelcomeNoticeView`、`ModelOnboardingView` | 由 props 提供数据的欢迎与提供方配置内容，供 Legacy 与 Native 首次引导流程共享。 |
| `Tooltip` | 克隆锚点上的悬停文本，可置于右、下、上三个方向。 |
| `HoverCard` | 指针可停留、可选中的悬停预览；可选带复制按钮。 |
| `Toast` | 顶部居中的瞬时横幅，保持时长由所有者的 `holdMs` 决定。 |
| `JsonTree`、`JsonBlock` | 只读 JSON 查看。 |
| `MarkdownText`、`CodeBlock` | 不可信 GFM 与 TeX 数学，以及高亮代码。`CodeBlock` 可通过 `lineNumbers` 开启行号；复制的源码不含行号栏，`contentRef` 则向需要把稳定源码包装节点用作滚动区的 owner 提供该节点。 |
| `TerminalBlock`、`ReadBlock`、`DiffBlock`、`SearchBlock`、`WebBlock` | 与各类工具结果意图对应的 agent 输出卡片。 |
| `icons/*`、`FishLogo`、`BrandWordmark`、`ReferenceIcon`、`LinkIcon` | 字形与品牌标识。气泡图标 `IconChatOutline16` 标识对话。`LinkIcon` 用于 14px 的可点击链接分类。 |
| `FileTypeIcon`、`classifyFileType`、`fileExtension` | 按类别着色的 28px 文件或文件夹图形，以及它背后共享的不区分大小写文件名映射。代码与配置文件使用细分的全彩技术图形；链接前置图形使用 `LinkIcon`，图片内容使用图片预览。 |

有三组容易混淆：

- **`Tag` 与 `Pill`。** 11px 胶囊尺寸的只读徽章用 `Tag`；胶囊可选中（`active` 与 `onClick`，视图切换与筛选器就是这样用的），或者必须落在 24px 文本行上时用 `Pill`——`TerminalBlock` 把退出状态渲染成静态 `Pill` 正是后一种情况。这里尺寸和是否可交互同样是判据，两者不可互换。
- **`DisclosureRow` 与卡片。** 该行以固定 24px 把标题与内容左右排列。把名称叠在描述之上的卡片是另一种布局，属于功能包——`ui-settings-plugins` 的 `PluginCard` 是先例，并记录了原因。
- **`FoldToggle` 与对外导出面。** 它是包内组件，未导出；输出卡片用它做头尾折叠。

需求确实特殊时，在自己的包里写自己的组件没有问题。不可以的是复制这里已有的控件——而当第二个包需要同一个控件时，它就该住进本包（[决定](../../../../../.agents/notes/implemented/architecture/2026-09-05-shared-client-control-primitives.zh.md)）。

### 控件与图标

上面的目录说明每个导出的用途；本节讲 props 本身看不出来的行为。`ic_ds_*` 图标集与 `FishLogo`/`BrandWordmark` 标记填充品牌与行内图标 slot。`FileTypeIcon` 渲染传统的 28px Excel、folder、HTML、image、Markdown、generic、PDF、PPT、video 与 Word 图形，并为现有 48 个代码和配置类别使用导入的方形技术图形。该导入只替换图形：资源包中额外的类别不会扩展 `CodeFileType`。`classifyFileType` 按完整文件名、前缀、后缀、可选项目上下文、扩展名的顺序匹配；React 文件名优先于 TypeScript/JavaScript，Angular 后缀优先于基础扩展名，只有传入的项目文件包含带 `flutter:` 的 `pubspec.yaml` 时 Dart 文件才使用 Flutter。Markdown 与 SVG 仍分别使用传统 Markdown 与图片图形。办公文件映射包含 XLSM/Numbers 的表格图标、KEY 的幻灯片图标，以及 RTF/ODT/Pages 的文档图标。`fileExtension` 为相邻元数据 label 暴露同一套 basename 与最终点号解析。传统图形使用实色分类底板、白色标记和半透明白色折角；通用文件使用灰色底板与较深灰色折角。调用方可通过 `--dsh-file-type-icon-color` 覆盖底板颜色。全彩技术图形是明确例外，会保留其内嵌调色板。所有图形都是装饰性的，不自带 label。`LinkIcon` 仍是可点击产物链接较小的前置分类图形——地球、文件夹、代码、图片、文档或纸张——`classifyLinkPath` 把共享文件类型折叠进原有六类词汇。`ConnectionIndicator` 可渲染警告色的断联操作、以独立于 retry 时序的 500ms 节奏推进一至三个点的连接中状态，或成功色的恢复状态。悬停或键盘聚焦时只显示重连操作文案，连接中的圆点动画也保持隐藏。所有状态都为最长的输入 label 预留空间，并使用固定的图标列和文字列，因此文案变化不会移动控件或改变其宽度。它的持有方提供可见性、恢复驻留时间、本地化 label 与立即重连回调；该原语不使用原生 title tooltip。`SettingsPanel` 由调用方保存导航选择，页面与顶部操作通过 props 提供，并可通过关闭按钮、遮罩或 Escape 关闭。Tab 与 Shift+Tab 会在对话框控件间循环，关闭时焦点返回打开对话框的元素。`useAnchoredPosition` 与 `useAnchoredMaxHeight` 让浮动面板与底部锚定浮层始终钳制在视口内并跟随锚点。`HoverCard` 通过指针离开宽限期让采用 portal 的预览在跨过锚点间隙时仍可触及，并可通过 `copyText` prop 提供复制按钮。`Toast` 的停留时长由使用方通过 `holdMs` 指定，因为横幅该留多久取决于有多少内容要读；同一个值同时驱动它的卸载定时器与样式表的淡出延迟，两者不可能再错位。`slashTokenAt` 是 `/` 命令 token 唯一的边界判据：斜杠在草稿开头、空白之后（含换行）或标点之后开启 token，而紧跟在词字符之后时只是普通字符——这正是 `a/b`、`src/main` 与 `1/2 cup` 不会弹出菜单的原因——并为 URL 保留两条例外：`/` 紧跟另一个 `/`，或紧跟充当协议分隔符的 `:`。Web 触发流水线与 Native composer palette 都读它，因此两侧都不持有规则副本。`rankByName` 是 `/` 菜单命令源与 skill（技能）源共享的候选排序器：查询必须是名字的不区分大小写的有序子序列；前缀命中排最前，其次按对齐分数，再按来源顺序。 `Menu.autoFocus` 聚焦首个启用项，支持上下方向键与 Home/End 导航，并在 Escape 时聚焦 anchor 内的第一个按钮；操作菜单可显式启用。

Models 设置编辑器和首次引导视图通过 props 接收本地化文案、schema 操作和 Host 回调。Legacy 与 native 页面共享其标记和样式表，但不共享数据层。模型选择器标明候选模型是否附带 Token 报价，更新已有模型的报价时保留其他字段。

### 渲染 agent 输出

`MarkdownText` 渲染不可信的 GFM 与 TeX 公式、阻止不安全的链接与图片，并可把已解析的文件提及转换为显式控件。当 owner 传入 `pathImages` 词表时，本地媒体路径的图片目标只在落定渲染阶段重写为可展示 URL（与 file mentions 相同的流式门）；不传词表时本地目标保持惰性 alt 文本。加载或解码失败后，图片替换为作者的 alt 文本；alt 为空时显示原始目标路径。图片源变化后可重新加载。回复流式输出时，它冻结已完成的块、按已完成行推进顶层未闭合 fence，并从保存的 Shiki grammar state 为该 fence 增量高亮。已完成的 token 行进入固定大小的 React 分组，后续分片只 reconcile 正在增长的分组；最终全量解析解决跨文档语法时，未变化的 fence 会保留该 DOM。`TerminalBlock`、`ReadBlock`、`DiffBlock`、`SearchBlock` 与 `WebBlock` 把对应的工具结果意图渲染为带复制控件、溢出处理及适用时 ANSI 处理的卡片。`JsonTree` 与 `JsonBlock` 以只读方式检查 JSON 值；`projectUserText` 把已发送的用户文本投影为行内普通文本段与引用 chip，供消息气泡和排队行使用。 传入 `UserTextReferences` 时，文件和 skill 引用成为支持键盘操作的预览按钮，复用正文文件链接的悬停和聚焦样式；第一次指针点击可以打开预览，后续点击和已有选区保留原生选择行为。键盘激活在存在选区时仍可打开预览。


### 本地化文案

这些组件无法读取应用 locale，因此每段面向用户的文案都必须通过 label prop 或翻译回调提供。`DirectoryBrowser` 的翻译回调使用目录浏览器的键集合；`ModelOnboardingView` 使用模型编辑器和引导键集合；`WorkspaceFileTreeRows` 和工作区预览接收完整的本地化文案；`HoverCard`、`TerminalBlock`、`JsonTree`、`CodeBlock`、`MarkdownText`、`JsonBlock`、`ConnectionIndicator`、`Modal`、`SettingsPanel`、`DiffBlock`、`ReadBlock`、`SearchBlock` 与 `WebBlock` 接收完整的本地化 label。本包不拥有语言回退；遗漏会导致类型检查失败，各功能会把带类型的 `t` 席位映射到 primitive 的文案接口。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本包提供经 `--dsw-*` token 设置样式的零 Cordis React 组件。功能 owner 提供目录列表、变更操作、本地化文案与 Session 数据；目录浏览器只持有自己的导航与展示状态。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 原子组件公开导出 |
| [`src/markdown/`](src/markdown/) | Markdown 与数学公式流水线：micromark 解析、KaTeX 排版、增量流式渲染器、`CodeBlock`/`JsonBlock` |
| [`src/TerminalBlock.tsx`](src/TerminalBlock.tsx) | ANSI 转义解析（`anser`）与终端卡片渲染 |
| [`src/ReadBlock.tsx`](src/ReadBlock.tsx) / [`src/DiffBlock.tsx`](src/DiffBlock.tsx) | 读取与差异卡片 |
| [`src/SearchBlock.tsx`](src/SearchBlock.tsx) / [`src/WebBlock.tsx`](src/WebBlock.tsx) | 搜索与网页检索卡片 |
| [`src/icons/`](src/icons/) | `ic_ds_*` 字形组件与品牌标记 |
| [`src/DirectoryBrowser.tsx`](src/DirectoryBrowser.tsx) | 供 browse 与 Native Workspace 流程共享的目录导航对话框 |
| [`src/SidebarPathBar.tsx`](src/SidebarPathBar.tsx) | 文件面板与会话详情共用的 token 路径栏 |
| [`src/WorkspaceFileTreeRows.tsx`](src/WorkspaceFileTreeRows.tsx) | 通过 props 提供数据的树行与目录优先自然排序 |
| [`src/WorkspaceFilePreview.tsx`](src/WorkspaceFilePreview.tsx) | 共享的零 Cordis 代码、Markdown、HTML 与图片渲染 |
| [`src/workspace-html.ts`](src/workspace-html.ts) / [`src/workspace-code-languages.ts`](src/workspace-code-languages.ts) | 有界静态 HTML 资源与共用代码后缀映射 |
| [`src/SettingsPanel.tsx`](src/SettingsPanel.tsx) | Cordis-free Settings 导航与对话框 |
| [`src/OnboardingSurface.tsx`](src/OnboardingSurface.tsx)、[`src/OnboardingModal.tsx`](src/OnboardingModal.tsx) | 阻塞式首次引导舞台与模态框外框 |
| [`src/WelcomeNoticeView.tsx`](src/WelcomeNoticeView.tsx)、[`src/ModelOnboardingView.tsx`](src/ModelOnboardingView.tsx) | 共享首次运行欢迎文案与提供方配置表单 |
| [`src/chat/`](src/chat/) | 共享转录、composer、轮次活动、欢迎页与吉祥物展示 |
| [`src/models-settings/`](src/models-settings/) | 通过 props 提供的提供方表单、模型编辑器及其共享样式表 |
| [`src/code-file-icon-artwork.ts`](src/code-file-icon-artwork.ts) | 48 个细分代码文件类别的内嵌内层 SVG markup |
| [`src/code-file-icon-artwork.manifest.json`](src/code-file-icon-artwork.manifest.json) | 设计导出摘要、已纳入类别与有意排除的图稿 |
| [`src/useAnchoredPosition.ts`](src/useAnchoredPosition.ts) / [`src/useAnchoredMaxHeight.ts`](src/useAnchoredMaxHeight.ts) | 浮动面板与浮层几何钩子 |

### 流式 Markdown

回复流式输出期间，`MarkdownText` 增量解析：除末尾两个块外全部冻结为缓存的 React 元素，每个分片只重新解析其后的源文本尾部，因此每分片的工作量跟随尾部而非整个回复。末尾的顶层未闭合 fence 会保留已解析的 code node，只把最后一个已完成行与当前未完成行交给同一套 GFM grammar；闭合 fence 或有歧义的解析会回到普通尾部路径。高亮同样从保存的 Shiki grammar state 续接，并只发布新完成行与可变尾部。`CodeBlock` 把已完成行封入固定大小的 React 分组、复用更早的分组，并在代码与语言未变化时跨定稿保留整棵高亮树。定稿时的全量解析仍会解析跨过冻结边界的引用。

### 几何与溢出

输出卡片共享同一套几何模型：`white-space: pre` 并横向滚动，让按列对齐的内容保持对齐；超过 `maxLines`（默认 16）时折叠为头部切片加尾部切片，由展开按钮控制，长正文不会撑高卡片。`TerminalBlock` 把 ANSI 解析为 React span，并带逐行列缓冲处理光标移动，遵循行内擦除、制表位与字符宽度。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面说明这些原子组件在客户端技术栈与设计系统中的位置。

- [ui-renderer](../ui-renderer/README.zh.md)——挂载组装后应用并绑定 slot 数据的 React 渲染器。
- [ui-tool](../ui-tool/README.zh.md)——拼装这些输出卡片的工具调用展示层。
- [ui-conversation](../ui-conversation/README.zh.md)——渲染 Markdown 回复与工具卡片的聊天界面。
- [ui-theme](../ui-theme/README.zh.md)——这些原子组件样式所依赖的 `--dsw-*` token 体系。
- [Web 样式](../../../../Docs/web-styling.zh.md)——Web 客户端组件的权威样式规则。

-----

<a id="model-experience"></a>
## 模型体验

无。该包是浏览器端 UI 插件层，不注册任何面向模型的内容。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明原子组件在边缘情况下的行为；它们是当前包约束，不是组件路线图。

- **流式期间跨边界引用解析被推迟**：定义落在增量冻结边界另一侧的引用式链接或脚注，在回复流式输出期间渲染为字面文本；定稿时的全量解析会将其解析。
- **长高亮 fence 会保留完整 token DOM**：流式路径避免重新解析、重新 tokenize 和 reconcile 已完成前缀，但不会丢弃旧颜色或虚拟化 token span。因此最终 DOM 数量仍随 fence 的 token 数增长；嵌套／容器内 fence 与病态的单个超长行仍走通用尾部路径。
- **字形级图标是重新绘制的近似版本**：鱼形标志与闪光标记来自字体字形，而本地设计数据无法导出其矢量几何；在获得精确导出路径前，使用手工重建版本代替。
- **`Pill` 与 `Input` 没有设计来源**：两个原子组件均自行定义；与其相似的侧边栏搜索字段和视图标签条由消费方组合，不是这些原子组件。
- **`StateDot` 没有 `Active` 变体**：支持的状态为 done、warning、ongoing、error 和 idle。
- **面向用户的文案必须由渲染点提供**：这些原子组件是 zero-Cordis 的，拿不到 `ctx.locale`；各功能必须通过原子组件的带类型 prop 提供完整本地化 label（见[决策](../../../../../.agents/notes/implemented/architecture/2026-08-23-locale-owned-client-ui-copy.zh.md)）。
- **`TerminalBlock` 不是终端模拟器**：它渲染已结束或仍在运行的命令输出，而不是交互式会话：SGR 颜色、回车、退格、行内擦除、制表位与字符宽度会被遵循；绝对光标定位、清屏与备用屏幕序列会被剥离。

<a id="dev-note"></a>
### 开发备注

完整 Client 源码和公开声明纳入原生依赖策略。此包无需 Cordis peer；React 与 React DOM 保持共享 peer，产物的浏览器导入和样式均声明生产依赖。

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

**运行时不变式：** 不发布伴生入口。这些是纯 props-in React atom，没有 Cordis API、事件、service 或跨插件可变状态；渲染约定由组件测试覆盖。
