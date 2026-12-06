# 会话视图

[English](conversation.md) | 中文

[Native 应用](../../Programs/Web/client/native-application/README.zh.md)负责会话视图，包括选中的会话、输入框与对话记录。[Web Client 架构](web-client.zh.md)说明这些视图如何衔接 Host 的会话数据与 React。

## 历史与实时输出

[Native Session Client](../../Programs/Web/client/native-session/README.zh.md)分页读取持久事件。应用把已加载事件投影为对话记录，并跟随已受理的回合以显示助手的实时输出。持久助手记录到达后会替换临时显示。重新打开会话时，应用从历史事件重建对话记录。

## 展示职责

[会话视图共享类型](../../Programs/Web/client/ui-conversation/README.zh.md)定义展示记录、工具结果和请求检查。[轨迹视图](../../Programs/Web/client/ui-trajectory/README.zh.md)在已加载事件之上构建自己的展示。工具卡从已记录的调用、结果和结果元数据派生。Native 工具及其展示的开发流程见[添加工具](../cookbook/adding-a-tool.zh.md)。

[会话事件参考](session.zh.md)定义持久输入。草稿和选中的视图等应用状态由 Client 管理。
