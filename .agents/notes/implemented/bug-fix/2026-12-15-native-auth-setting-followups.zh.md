# Agent Note: Native 授权保活、延迟模型刷新与缺失 Models 页回退

Status: implemented

[English](2026-12-15-native-auth-setting-followups.md) | 中文

## Problem

移除 Accounts 设置界面后，Native Client 与 Host 仍有三处缺口。授权帧流可能在既无数据也不关闭的情况下保持半开，让消费者无限等待；共享授权传输仍需要保活，同时不能假设每个 Host 都支持心跳。模型目录失效事件会立即调用显式刷新路径，因此忙碌轮次或选择交接会抛错并丢弃刷新，导致登录后模型选择器陈旧。未安装模型设置包时请求 Models 页，只会静默打开 General，没有任何说明。

Issue #141 描述的 SIWC registration 记录已在 PR #231 中移出 api-key 记录。复核其隔离迁移、重启、冲突、并发与幂等行为不需要新增生产路径。

## Decision

授权帧流按读取需求驱动。Host 只在有读者等待时发送 `: heartbeat` SSE 注释，通过 `X-RSH-Authorization-Heartbeat-Ms` 声明间隔，并在帧交付、结算、取消和断开时清理计时器。Host 从经过校验的 `authorizationHeartbeatMs` Config 字段读取间隔，默认 15,000 毫秒。Client 读取响应头，仅在响应头存在且其间隔小于经过校验的 `authorizationIdleTimeoutMs` Config 字段（默认 60,000 毫秒）时启用原始字节静默检测。SSE 注释只在有待处理读取时重置该计时器。静默超时会拒绝本次读取但不调用授权取消，Host 尝试保持可用，后续调用可重新连接并重放；重放只服务于当前尝试，已结算的尝试标识会以 HTTP 409 拒绝。调用方取消只结束本次读取。未提供该响应头的 Host 不启用空闲超时，长等待保持开放。

模型目录失效使用独立的 `requestModelControlsRefresh()` 路径。轮次、导航锁或 Session 交接活动期间到达的请求会合并，并在交接后 controller 回到就绪状态时执行一次。显式 `refreshModelControls()` 仍立即执行、进入 loading 状态并报告自身失败。读取代次会丢弃被显式刷新或 Session 切换取代的响应；读取期间到达的失效事件会合并为一次后续读取；后台失败保留先前目录；关闭 controller 时丢弃待处理工作。

未安装任何包注册 Models 页时，请求会打开 General，并渲染本地化的内联 `role="status"` 提示，使用 `aria-live="polite"`。空的状态容器会先挂载再插入内容；重复请求会清空并重新填充同一容器，让辅助技术收到新的播报。动态注册该页面会清除提示；当前 Models 页注册被撤销时，会回到 General、显示同一提示，并将焦点移到通用设置导航项；通过普通设置按钮进入时会清除提示。

Issue #141 的复核使用隔离的临时凭据目录以及合成的 registration 与 grant 数据。它确认迁移会移除旧 api-key 记录，重启后保留相同的 host 与 client id，冲突的 metadata 或已授权 grant 会保留双方，并发迁移会收敛到第一个持久身份且不改动其他记录。

## Alternatives considered

**恢复已移除的 Accounts 设置界面。** 否决：issue #146 明确不恢复该界面，而且共享授权客户端仍需要为现有和未来消费者处理半开连接。

**对所有 Host 应用空闲超时。** 否决：旧 Host 既不发送心跳注释也不发送声明响应头，客户端超时会中断健康的长时间等待。

**在轮次运行期间执行显式模型刷新，或同时排队多次刷新。** 否决：对话 controller 在轮次期间拒绝并发操作，多次刷新还会争用 `loading` 状态，并可能用迟到响应覆盖更新的目录。

**Models 缺失时继续静默打开 General。** 否决：面板看起来忽略了用户操作，这正是 issue #325 记录的缺陷。

## Consequences

- 心跳只在读者等待时增加静态注释字节；声明的间隔让客户端能够检测半开连接，同时不取消底层授权尝试。
- 旧 Host 保持兼容，但在它们声明心跳之前不会有半开检测。
- 后台模型刷新不会打断轮次，并保留已打开选择器的焦点；失败会静默保留到下一次失效事件或显式重载。
- 缺页提示会在每次请求时播报，并随包注册或撤销而消失，使动态组合变化可见且不残留过期文案。
