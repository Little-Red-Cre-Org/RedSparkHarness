# 从 GitHub webhook 创建评审 Session

[English](github-review.md) | 中文

Native Web 可以接纳经签名验证的 GitHub webhook，并将消息写入根 Session。选择现有的 Native Web 监听器，配置动态 Workspace 路由，然后注册筛选仓库和事件的受信规则。

[Native 入口配置](../../../Modules/Official/webhook/webhook-github/README.zh.md#native-ingress)说明了所需的 Provider 和路由选项。反向代理可以只公开配置的 webhook 路径。GitHub 投递通过 HMAC 验证，应用路由使用监听器自己的授权机制。

要在草稿进入待评审状态时触发规则，请匹配配置的仓库、`pull_request` 事件和 `ready_for_review` 操作。返回的 Session 请求应包含仓库在本机的 Workspace 路径、标题、`standard` Agent 预设、`read-only` 权限预设，并在提示中将投递载荷视为不可信输入。将 PR 编号和 head SHA 写入提示，以便评审者核对当前提交。

对每个匹配并返回 Session 请求的规则，`202` 响应确认请求已持久化到收件箱。重复投递可能创建另一个 Session。
