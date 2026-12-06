# Agent Note: 延后渲染视口外的 Native 会话正文

Status: implemented

[English](2026-12-06-native-long-transcript-rendering.md) | 中文

## Problem

打开长会话时，每轮的 Markdown 和工具卡都要解析并挂载。附着到空闲 Session 时，还要再读取一份完整历史，以拾取刚好在附着之前结束的轮次。

## Decision

Native 会话保留有序的轮次分组，为尚未查看的正文预留估算空间。最近轮次立即渲染。IntersectionObserver 在早期轮次的占位区域进入视口时挂载正文。正文挂载后会保留在当前 Session 的 DOM 中，以保持本地展开状态。侧边会话和只读子会话共用该组件。轨迹首次打开时才初始化，以免进入对话时计算隐藏的记录表。历史回合与正在变化的回复正文独立渲染，同一语言下复用格式化器。

控制器使用最后一个已确认的持久事件序号读取结算结果。Host 依据完整的已接纳历史校验该序号，仅返回之后的事件。没有新增事件时，控制器复用现有事件列表。上一个 Session 的弱引用可以供切回复用，浏览器仍可回收它。

## Alternatives considered

移除所有视口外的轮次需要单独保存展开状态，并在反复调整行高时维持滚动位置。仅设置浏览器的内容可见性仍会在 React 的首次渲染中创建全部 Markdown 和工具组件。

## Consequences

首次显示只构建视口附近的消息正文，用户向上翻阅时挂载更早的正文。冷打开会话时，历史 RPC 读取并编码完整日志。GB 级响应超过 Host 运行时的 JSON 字符串上限。按需运行的[浏览器压测](../../../../rsh/Tests/benchmarks/long-session-browser/README.zh.md)分别测量轮数和完整历史响应大小。
