# Client Slot

[English](slots.md) | 中文

[React 渲染器](../../Programs/Web/client/ui-renderer/README.zh.md)为 Native Client 插件提供 `clientSlots`。[Slot 库](../../Programs/Web/client/ui-slots/README.zh.md)定义 slot 名称、有作用域的所有者 props 及注册类型。

## 声明与注册

父项在注册时通过 `children` 字段声明子 slot。使用 `clientSlots.register(options, component)` 注册组件，并把返回的清理函数绑定到安装项的生命周期。如果 slot 可能在插件安装后才声明，使用 `clientSlots.inject(name, install)`。声明有效时运行时会安装该效果，声明撤销时会执行清理。

Slot 声明指定基数与作用域。Single slot 选择一个注册项，list slot 按顺序显示多个注册项，keyed slot 按键选择，chain slot 按选择器和顺序匹配。遵循所属包声明的名称、键、所有者 props 和作用域。

## 渲染与状态绑定

渲染器把所有者数据和回调、slot store、注入值及已注册的快照源绑定到组件 props。组件独有的状态留在组件内。共享展示状态用 slot store 保存，共享领域数据由服务提供。

[布局包](../../Programs/Web/client/ui-layout/README.zh.md)提供应用框架及顶层 slot。[Native 应用](../../Programs/Web/client/native-application/README.zh.md)与其他已安装功能填充这些 slot。展示层、Connection 和 Host 服务的关系见 [Web Client 架构](web-client.zh.md)。
