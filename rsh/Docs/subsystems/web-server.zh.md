# HTTP Server

[English](web-server.md) | 中文

[Native Web Host](../../Programs/Web/host/native-web-host/README.zh.md) 绑定浏览器 HTTP listener。[路由表](http-routes.zh.md) 优先匹配精确路由，其次匹配最长前缀。listener 拥有 Client 页面，并在调用处理器前验证 Connection 路由请求。每个 Native 安装拥有自身注册路由的生命周期。
