# 工作区与会话详情

[English](sidebar-right.md) | 中文

[Native 右侧栏](../../Programs/Web/client/ui-sidebar-right/README.zh.md)展示所选会话的详情，包括会话元数据和从已加载历史派生的活动情况。安装对应 Client 服务后还可访问工作区文件。

## 职责

[布局包](../../Programs/Web/client/ui-layout/README.zh.md)管理右栏的可见性与展示方式。侧栏通过 Native [Slot](slots.zh.md)系统注册内容，并通过 [Native Session Client](../../Programs/Web/client/native-session/README.zh.md)读取所选会话。

[工作区文件服务](../../Programs/Web/api/workspace-files/README.zh.md)提供目录列表和文件读取。Host 返回文件数据之前，先按照会话和工作区校验请求路径。
