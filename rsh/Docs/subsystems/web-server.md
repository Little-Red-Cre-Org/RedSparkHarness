# HTTP Server

English | [中文](web-server.zh.md)

The [Native Web Host](../../Programs/Web/host/native-web-host/README.md) binds the browser HTTP listener. Its [route table](http-routes.md) resolves exact routes before matching the longest prefix. The listener owns the Client page and authenticates Connection routes before it passes requests to their handlers. Each Native installation owns the lifetime of its registered routes.
