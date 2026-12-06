# Client 资源

[English](client-resources.md) | 中文

[Native 资源注册表](../../Programs/Web/client/resources/README.zh.md)把 `dsh-resource://<protocol>/…` 地址解析为实时快照。地址的主机名选择协议，协议所属包定义路径。Native 插件提供 `clientNativeResources`，并为 slot 组件绑定 `useResource`。

## Provider 与读取方

在 `ResourceProtocolMap` 中声明值类型，并为该协议[注册一个 Provider](../../Programs/Web/client/resources/README.zh.md#provide-a-protocol)。Provider 的流发送初始值和更新。失败帧保留最后一次成功的值，并附上报告的错误。

[Slot 渲染器](slots.zh.md)提供 `useResource`。订阅或显式 pin 会保持 Provider 的流开启。最后一个持有方释放资源后，注册表取消流并丢弃当前值。快照、释放与 Provider 失败语义见[资源包 README](../../Programs/Web/client/resources/README.zh.md#lifecycle)。
