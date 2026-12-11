---
description: "面向显式文件系统与持久 Session profile 的原生一次性 headless agent。"
kind: "package-reference"
---

# @redspark/rsh-native-headless

[English](README.md) | 中文

## 概述

`dsh-native-headless` 为原生 `dsh --profile` 组合提供一个应用。它把用户提示词发送给选定模型，执行限定在工作目录内的 UTF-8 文件读写，可选地在 profile 选择的 worker runtime 中运行 TypeScript，将模型可见消息与工具结果写入 Session 日志，并在返回前完成 writer 的结算。原生 profile 须安装文件系统、观察策略、Session 持久化、模型、模型执行及 Agent Provider。新 Session 或已记录的 Rust Session 使用 `native/<platform>-<arch>/turn-control.node`，并记录读取时必需的 `native-turn/executor`。缺少载荷时，在接纳输入之前拒绝。已经跑过轮次且没有该事实的 Session 留在 TypeScript 循环。

## 目录

- [配置](#configuration)
- [开发备注](#dev-note)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

<a id="configuration"></a>

## 配置

一次性应用的 `app` 安装项接受可选布尔值 `allowWorkspaceFileMutations`，以及可选的 `additionalWritableRoots` 和 `requiredOutputPaths` 数组。可在 profile 中设置，或使用受信任的 JSON `--patch` 替换整个 `app` 配置。替换时保留工作区、模型、提示词和执行设置。

`additionalWritableRoots` 在 `workspace-write` 模式下将已存在的规范绝对目录授予该 CLI 调用的根 Session。授权目录不能与工作区、主机临时目录或其他授权目录重叠。此选项要求使用随产品提供的受限文件系统，并选用具备独立 PID 命名空间的 Linux bwrap，或具备信号范围控制的受监管 Landlock。其他运行器拒绝此授权。启用授权时会创建新的 Session。记录过此授权的 Session 无法冷恢复或派生。

在常规 `ask` 策略下，注册表中的 `write` 和 `edit` 可直接修改授权目录中的规范目标，仍须满足文件观察和版本检查。固定的 `write_file` 工具仍限于工作区。CLI 在采样前检查实际可见的 Bash 和 PowerShell 注册，包括程序绑定。启用授权时只能使用受限的前台 shell，不允许持久终端、受管理的后台 shell 作业或沙箱提权。即使 persona 省略常规运行时上下文，运行时上下文快照也会记录授权。

`allowWorkspaceFileMutations` 默认为 `false`。设为 `true` 后，在 `workspace-write` 和常规 `ask` 策略下，新的 CLI 回合会为注册表工具 `write`、`edit` 及内建工具 `write_file` 提供常设审批。Headless 检查后端解析出的规范目标是否严格位于可写工作区内。配置 `workspaceWriteRoot` 时，两者取交集。此选项要求支持按目录描述符发布的受限文件系统，由具备 procfs 的 Linux 后端提供。不支持的 Provider 会在采样前拒绝。此审批不涵盖 Git 元数据、受保护的系统目录、越界符号链接，以及工作区外因临时目录或其他沙箱例外而可写的位置。文件观察检查、显式拒绝、所有者审批、沙箱提权和委派权限沿用既有规则。Headless 将实际获准的目录记录到运行时上下文，并在恢复时用新快照取代。即使补丁仍启用此选项，恢复的 Session 也使用常规审批策略。

`requiredOutputPaths` 在回合结算后检查规范化绝对路径是否指向规范路径上的普通文件。路径缺失、符号链接、目录和元数据访问失败都记录在 stderr 的一行 JSON 中，错误码为 `HEADLESS_DELIVERY_INCOMPLETE`，`outputs` 数组中的每项包含 `{path, reason}`。数组非空时，原本成功的回合以状态 1 退出。应用无法确认进程已退出时，会在发布回答及检查输出前以 `HEADLESS_PROCESS_DRAIN_FAILED` 失败。模型回答仍写入 stdout。检查只确认文件存在，并接受预先存在的文件。

启用交付设置的调用若记录了审批不可用，会在 stderr 另写一行 JSON，包含 `HEADLESS_APPROVAL_UNAVAILABLE` 错误码及 `count`。常设审批范围外的常规受保护操作继续使用 profile 的审批服务和沙箱。带 `additionalWritableRoots` 的调用将 SIGTERM 视为中断，并以状态 143 退出。清理成功前若被迫退出，状态不会是 0。

省略 `intermediateReview` 即关闭审查。要启用，请在受信任的 `app` 配置中保留常规设置，并添加以下字段。指定使用正斜杠的规范工作区相对路径 `reportPath` 和非空有序数组 `checkpoints`。每个检查点的 `id` 必须唯一，以 ASCII 字母开头，且只包含 ASCII 字母、数字、下划线或连字符，同时提供非空的 `instruction`。对存在重要未决选择的检查点，可将 `requireComparison` 设为 `true`，要求报告使用 `compared`。省略该字段或设为 `false` 时允许 `not-applicable`。如果这些 ID 对应的最小有效紧凑报告超过 64 KiB，应用会在采样前拒绝配置。

```json
{
  "intermediateReview": {
    "reportPath": "review.json",
    "checkpoints": [
      { "id": "method", "instruction": "Compare plausible processing methods and record the evidence.", "requireComparison": true }
    ]
  }
}
```

使用新的 CLI Session 和尚未使用的报告路径。报告已存在或路径经过符号链接时，应用会在采样前拒绝并保留现有文件。恢复回合可沿用同一 profile，并跳过审查预检和最终验证。该回合的运行时上下文会使此前记录的审查指令失效。应用将有序检查点记录到运行时上下文快照，即使 persona 省略常规运行时上下文也会记录。应用要求模型收集证据，在完成每个检查点后、开始依赖其结果的工作前更新报告。报告沿用工作区现有的写入权限。

```json
{
  "checkpoints": {
    "method": {
      "method": "Stream records.",
      "evidence": "The trials kept the input order.",
      "comparison": {
        "status": "compared",
        "alternative": "Buffer all records.",
        "result": "Buffering used more memory with the same ordering."
      }
    }
  }
}
```

报告必须是规范路径上的 UTF-8 JSON 普通文件，且不得超过 64 KiB。唯一的顶层字段 `checkpoints` 必须恰好包含配置中的所有 ID。每一项都需要非空的 `method` 和 `evidence` 字符串，以及 `comparison` 对象。任务留下可能影响结果的选择时，使用 `status: "compared"`，并提供非空的 `alternative` 和 `result`；不适用比较时，使用 `status: "not-applicable"` 和非空的 `reason`。

CLI 在原本成功的回合结束后验证最终报告。检查涵盖报告结构，以及开始时路径尚未使用。预检或报告失败时，CLI 以状态 1 退出，并向 stderr 输出一行 JSON 诊断，包含 `code: "HEADLESS_INTERMEDIATE_REVIEW_FAILED"`、`phase`（`preflight` 或 `delivery`）、`path`、`reason`，以及适用时的 `checkpoint`。模型最终回答仍写入 stdout。配置了 `intermediateReview` 的 profile 将 SIGTERM 视为中断，并以状态 143 退出。

可为检查点设置可选的 `evidence` 数组来要求实际产物。使用下文的声明式 JSON 和 CSV 规则。同一检查点内的检查 ID 必须唯一，产物路径必须与报告路径不同。最终交付时，声明的产物都必须通过检查。可选的 `beforeTools` 将精确的可用工具名称映射到非空且无重复的检查点 ID 列表。这些检查点必须配置证据。工具名称来自配置中的内置工具、注册表工具或程序工具。

```json
{
  "intermediateReview": {
    "reportPath": "review.json",
    "checkpoints": [
      {
        "id": "schedule-review",
        "instruction": "Review the inputs and scheduling table before publication.",
        "evidence": [
          {"id": "jobs", "kind": "json", "path": "schedule.json", "requiredKeys": ["jobs"]},
          {"id": "slots", "kind": "csv", "path": "schedule.csv", "requiredColumns": ["job", "slot"]}
        ]
      }
    ],
    "beforeTools": {"publish_schedule": ["schedule-review"]}
  }
}
```

调用映射中的工具时，Headless 会在执行前检查选定的报告条目和产物。报告可以尚未包含后续检查点。检查失败时以 `HEADLESS_EVIDENCE_REQUIRED` 阻止调用。每次调用都重新读取当前产物的字节，因此先前通过的检查无法授权产物无效后的调用。Session 的 `headless/review-evidence` 事件记录状态、可用原因，以及字节可读时的字节数和 SHA-256。最终交付的观察结果也会写入终结记录的 `intermediateReview.evidence`。最终产物检查失败时，诊断会包含对应的 `checkpoint` 和 `checkId`。

请保留一种在调用依赖工具前写入报告和证据的途径。如果配置限制了所有模型可见工具，Headless 会拒绝启动。按精确名称执行的检查也覆盖程序调用的注册表工具。委派子任务不能调用映射中的工具。审查和执行必须使用预检时绑定的同一个规范工作区目录。检查不解析 shell 命令或工具内部的操作。观察结果仅表明 Host 在检查时读取的内容。它无法确认文件之后是否保持不变、配置调用之外的工作时序或科学正确性。

声明了证据的审查共享下文所述的一次修复回合及剩余模型步骤预算。即使未配置 `deliveryChecks`，报告条目缺失或无效、产物检查失败也可触发修复。持久化的修复输入记录问题类别、配置路径和适用的检查点及检查 ID。同一个保留的根 Session 必须完成修复回合，并重新通过报告、证据及已配置的交付检查。修复回合被阻止时，先前的检查结果不能用于交付。检查基础设施错误、报告读取错误、取消和无法确认进程清退的情况均不会触发修复。仅配置报告的审查仍只在交付时验证一次。启用 `reportRunResult` 后，`intermediateReview.attempts` 记录每次交付时的报告与证据检查，`repairCount`、`repairs` 和 `agentEnds` 描述共享的修复过程。

在受信任的 `app` 配置中设置 `deliveryChecks`，可在新的 CLI 回合成功后检查产物。省略该字段即关闭检查。使用非空有序数组，为每项指定以 ASCII 字母开头的唯一标识符。声明式检查的路径必须是规范的工作区相对路径。检查读取规范路径上的 UTF-8 普通文件，上限为 1 MiB。JSON 要求对象包含指定键。CSV 要求表头包含指定列、至少有一行数据，且各行宽度一致。

```json
{
  "deliveryChecks": [
    {"id": "summary", "kind": "json", "path": "summary.json", "requiredKeys": ["items"]},
    {"id": "rows", "kind": "csv", "path": "items.csv", "requiredColumns": ["name", "quantity"]},
    {"id": "contract", "kind": "command", "command": "python3 -B /opt/checks/validate.py", "timeoutMs": 30000}
  ]
}
```

命令检查在 Session 工作区中通过只读的前台 Bash 或 PowerShell Provider 运行，要求完整文件约束和精确进程所有权。随产品提供的命令检查要求 Linux 上的 bwrap 或受监督的 Landlock。指定正数 `timeoutMs`，并受 shell Provider 上限约束。检查器使用固定的可执行文件搜索路径、语言环境和 shell 默认值。启动器不传入环境变量。stdout 上限为 4 KiB，stderr 使用 Provider 上限，均不溢写到文件。退出 0 表示通过，退出 1 表示可修复的约束失败。其他状态、拒绝、超时以及无法完成的清理均为检查器错误。

检查失败且所有检查器均无基础设施错误时，Headless 可使用首次回合 `maxSteps` 预算的剩余步数接纳一次修复回合。回合沿用同一个活跃 Session、写入器和额外可写根目录。通过 `--preset` 选定的预设继续使用原有租约。Headless 在准入时固定规范工作区及可选的 `workspaceWriteRoot`；任一路径解析到不同目录时，会拒绝检查或修复。工作区中尚不存在的写入根目录可在同一规范路径首次创建为目录。Headless 在它出现时绑定其身份。修复输入记录声明式约束和退出 1 时的有界 stdout，并在适用时标记截断。受信任的检查器作者须确保 stdout 可提供给模型。检查器 stderr、异常详情和命令本身不进入修复输入。修复成功后 Headless 重新运行检查。取消、尚在运行的保留工作或步数预算耗尽时不修复。恢复时跳过检查。

最终检查失败时，CLI 将 `HEADLESS_DELIVERY_CHECKS_FAILED` 写入 stderr，并使原本成功的运行以状态 1 退出。启用 `reportRunResult` 后，`deliveryChecks` 记录有序的 `attempts`，包括 `attempt`（1 或 2）、`id`、`status`（`passed`、`failed` 或 `error`）、`elapsedMs`，以及已知的 `reason` 和 `exitCode`。还记录 `repairCount`、包含已知耗时的 `repairs`，以及已观察回合的 `agentEnds`。终结报告不含检查器输出。

在受信任的 `app` 配置中设置 `reportRunResult: true`，会为最终获准的调用在 stderr 输出一行终结记录 `HEADLESS_RUN_RESULT` JSON。该选项默认为 `false`。模型回答仍写入 stdout，已有交付诊断仍各自占一行。启用报告时，SIGTERM 的退出状态为 143，SIGINT 为 130。实时重载会丢弃被替换调用的报告。CLI 在先前的 stderr 诊断之后排入终结记录。强制退出时最多等待 250 毫秒刷新；若 stderr 持续阻塞，可能省略该行。调用准入前的失败不生成报告，包括替换完成后至下次调用获准之间的间隔。

版本 1 的记录包含下列字段。无法观察或不适用的字段会省略。

| 字段 | 含义 |
| --- | --- |
| `code`、`version` | `HEADLESS_RUN_RESULT` 和 `1`。 |
| `exitCode`、`outcome` | CLI 退出状态，以及 `success`、`failure` 或 `interrupted`。 |
| `sessionId`、`agentEnd`、`agentExitCode` | 已观察的 Session ID、该回合已接纳的结束事实 `{turn, reason}`，以及 Agent 结算后的退出码。 |
| `signal`、`exception` | 已观察的 `SIGINT` 或 `SIGTERM`，以及执行抛出异常时的 `true`。 |
| `cleanup` | `host` 为 `completed`、`failed` 或 `unconfirmed`。确认额外可写根目录的受管进程结算结果时，`additionalRootProcesses` 为 `completed` 或 `failed`。 |
| `timingMs` | 单调时钟计量的毫秒数。`total` 从 Native profile 启动开始。`run` 为已结算的应用调用耗时。`shutdown` 为 Host 开始关闭后的耗时。 |
| `requiredOutputs` | 配置的 `paths`、`passed`、`failed` 或 `skipped` 状态，以及存在失败时沿用的 `{path, reason}` 条目数组 `failures`。 |
| `intermediateReview` | 配置的 `path`，以及 `passed`、`failed` 或 `skipped` 状态。失败包含 `phase`、`reason` 和适用的 `checkpoint`。 |

终结记录包含观察到的状态和受信任的路径。记录不含模型文本、报告内容、环境变量值或异常详情。

委派调用保留选定沙箱策略，不能通过审批扩张权限。需要审批的请求记录 asked 与 decided 事实，其中策略为 never、结果为 rejected；根请求仍使用选定审批回答者。中断的临时子任务通过既有所有者修复 turn，使已接受事件观察者与持久日志收到相同取消关闭事件。

可持续观察在精确授权工作区内提供不可变部署默认值。模块提供者从持久事实重建子任务路由与组合，不继承激活预算；Program 保留驻留、待处理输入与唯一写入器。

可选的 `agentInstructions` Provider 在每个获准模型请求之前准备工作区指令。应用在分发前将返回的上下文记录为 `user/message`；持久化来源事实控制恢复协调，已接纳的文件系统结果控制嵌套目录发现。

可选的 `requestContexts` 服务为精确活动 Session owner 准备模型可见消息。 Headless 在准备首个请求的上下文前广播 `session/starting`，Provider 可以提供该 Session 的启动上下文。每个步骤先准备 agent 指令、时间/tmux 上下文与请求上下文，再执行同步准入检查；获准贡献通过同一 writer 追加为 `user/message`，位于 request header 和 context 之前。Headless 在提交 Provider 或启动模型前只持久化一次该步骤。Provider 可见性使用该 turn 的模型目录和 PTC 绑定实际捕获的工具注册。若 Provider 可见但没有精确活动 owner，执行会在 inbox 输入被消费前失败；拒绝或取消的准备不会消费输入，也不会提交上下文。

可选的 `tmuxContext` Provider 会在每轮第一个步骤准备 agent 的 tmux 位置。准备后，应用会先检查取消状态，再通过唯一 Session writer 追加任何返回消息，然后构造模型请求。已提交的 tmux 消息会从已加载 Session 前缀中播种 Provider，并在每个已提交事件后更新，因此冷恢复后也会抑制未变化的位置。

`./native` 入口要求 `cwd` 是已存在目录的绝对路径，`provider`、`model` 与 `systemPrompt` 是非空字符串，`maxSteps` 可选且为正整数（默认 `4`）。未知字段会使 profile 激活失败。应用接受提示词、新鲜提示词前的 `--preset <id>`，或 `--resume <session-id> [prompt]`；每次调用通过同一个 Agent execution owner 接纳一个根输入。`--preset` 只为这个新 Session 选择该常驻预设，不修改已保存的默认值。`--resume` 拒绝 `--preset`。续接时若工作目录或系统提示词已改变，应用会拒绝执行，避免悄悄发送来自另一 profile 的历史。已存储提示词与当前渲染一致，或与安装作用域化之后的旧根 `tools:sdk` 精确渲染一致时继续；任何其他差异仍然失败。固定工具 schema 提供 `read_file` 与 `write_file`；安装 `codeRuntime` 时会增加 `run_code`，它接受 `{ "program": string }` 并把 runtime 的有界 JSON 结果记录为工具 outcome。程序失败会变为名称为 `NativeCodeRuntimeError`、错误码为 `CODE_RUNTIME_*` 的工具结果。可选 `tools` 和 `promptSections` 服务会添加可撤销 schema 和系统文本；可选 `sandboxPolicy` 会向固定写入与 `run_code` 提供当前 Session 策略；可选 `approval` 会在 `write_file` 或受保护贡献执行前应用其策略。process-sandbox Provider 按该 Session 策略在 `read-only` 或 `workspace-write` 下约束代码，并拒绝 `danger-full-access`；策略限制 Session 时，builtin 和 PTC Consumer 会拒绝非 process Provider。Root 和 captured-external `read_file` 可以通过选定附件 Provider 读取当前 Session 中精确的不可变文件引用；`cwd` 外的其他路径和所有外部写入仍以 `FS_SANDBOX_DENIED` 失败。

每条 `execution/policy` 记录在读取时都必需；无法强制执行该记录的 consumer 不能运行此 Session。Headless 将其中的 `maxSteps` 作为每个已接纳 turn 的上限，并将可选 `maxTokens` 作为硬输出 token 上限。每次分发前都会检查最终选定且已准备的 generation，因此 model-selection 控件和 Provider 默认值都不能扩大该上限。`session-owner` 审批记录表示执行要求，本身不构成授权证明：恢复时，Program 必须为精确的实时 Agent 与 Session 签发新的进程内 capability，否则会在模型工作前拒绝执行。

可选的 allowedTools 列表会过滤每个请求中的内置工具和注册工具 schema，并拒绝不在该列表中的调用。提示词 section 收到的名称来自同一份已发送 schema 快照；既有 Session writer 会持久化组装后的系统提示词，并在恢复和分叉时校验。恢复和分叉会在已绑定的 `promptToolPreparation` 安装器应用该次接纳的工具可见性之后、写入 closers、创建分叉或 `session/root-origin` 之前做这次校验。校验被拒绝时，只移除该次尝试创建的注册。Headless 将该端口放在 `rootExecution` 上；安装其自身插件时也提供 `promptToolPreparation`。任务调度器绑定可见的端口。

应用在每次模型可见输入、助手响应及工具结果后刷新 Session JSONL 日志。安装 `timeContext` 时，它会在派生每个模型请求前追加返回的带来源时钟消息。安装 `approval` 时，它会在调用应答者前持久追加 `native-approval/asked`，并在执行获准操作前持久追加匹配的 `native-approval/decided`；未中止的非授权结果会变为 `APPROVAL_*` 工具结果错误。取消在决定审计刷新后保留借用 signal 的原始原因；审计或清理失败仍作为错误传播。每个 Session 使用一个由其标识派生的子作用域原生 Agent。Turn 在该 Agent 的显式 initiator boundary 内运行，Program 在已接纳工作排空后释放身份。中断时会记录部分助手输出，按调用顺序持久化已经完成的工具结果，并只为仍不能确定的调用补齐结果，然后关闭 turn。模型 Provider 必须提供原生 `model` 服务及 `dsh-llm` 流协议。

普通根审批可以通过既有审批服务记住精确操作范围。Headless 通过唯一续接写入者读取已接受的授权，匹配原 Session、工具、冻结参数、解析目标与 cwd，并在进入工具前 flush 每个决定。固定 `write_file` 在审批前解析一次，执行时使用同一目标。同一 Session 的冷恢复可以复用授权，fork 或复制历史不能复用。拒绝与精确所有者策略保持优先，委派执行和沙箱升级不能创建记住的授权。

每次 dispatch 前，既有 Session writer 将已准备模型代际声明的容量记录在 `request/context` 中。路由或容量变化会替换已记录上下文；缺少容量会清除旧值。不增加独立目录查询或 Session 格式代际。

[模型执行 Provider](../native-model-execution/README.zh.md)负责组装并记录每个助手流事件。应用继续拥有 turn 和工具执行。

应用使用 `dsh-session-persistence/native` 的 `NativeSessionPersistenceOperations`；JSONL 是一个可替换 Provider。每轮只拥有其选定 Session 句柄，并等待其持久化和关闭。应用不关闭或实例化持久化服务。改变 Provider 类型所有权不会改变模型输入或已记录事件。

writer 刷新后会通知已接纳事件观察者；若某个观察者抛出异常，系统会报告异常，但不会使持久化失败，也不会阻止后续观察者接收事件。

已注册工具使用注册表的模型传输选择和精确 Agent 作用域。工具拥有的事件通过同一 Session writer 追加；并发追加回调串行持久化。应用先接受包含呈现元数据的最终结果，再等待结果观察者完成，然后在下一次模型请求前追加带来源的额外消息。每个工具结果记录后（包括固定工具与失败结果），应用会向注册表的结算策略请求上下文，并把它们追加在工具自身的消息之前。成功的工具结束标记只在当前批次所有调用结算后结束回合。取消会阻止已移除贡献的迟到成功结果被接受。PTC 子调用开始后，即使取消已开始，Headless 仍会持久化其 `tool/ptc-dispatch` 结算；PTC 启动、新工作及其他事件写入仍要求 signal 处于活动状态。

已校验的 `builtinTools` 布尔值默认为 `true`。作用域允许列表会隐藏它没有点名的内置工具。设为 `false` 会移除固定文件 schema 和内置 `{program}` 代码工具，并且仅调度注册表贡献。可选 PTC profile 显式选择该值，使注册表拥有的 `run_code` 成为唯一传输工具。Prompt 段在呈现文本进入持久化 system message 前接收精确的请求 Agent scope。

委派子级分别保留直接调用、内置工具和程序工具名称授权。Headless 仅在某个内置工具名称仍属于子级内置授权且子级解析后的 `builtinTools` 已启用时，才公开并派发它；仅属于注册表的同名贡献仍走注册表路径。捕获的外部工具使用分离的 schema 与程序快照。broker 持久接受工具结果及 settlement 后，Headless 通过捕获的附件 Provider 读取结果引用的图片字节；dispose 会等待已接纳的工具主体和图片读取完成。

只读模式下，普通模型请求仍可使用符合条件的注册表工具，并受注册表及其执行策略约束。委派的直接工具名称仍仅限 `read_file`，程序绑定继续使用独立授权。

一次性执行清理会在活动 owner 观察者拒绝后仍尝试关闭 writer，同时保留执行与清理失败。Agent 接纳在发布生命周期通知前拥有借用的 preset lease，通知失败或取消会释放 lease。驻留子级将选定 preset 持久化到创建 header，并在模块准备前校验恢复事实。

`sessionExecution` 通过同一个执行器路由子任务 turn 和 continuation。`activeSessions` 发布精确的当前 Agent、Session 和 writer；消费者保留该所有者以维持常驻根，或在空闲维护中追加事实而不启动模型 turn。`executeSessionOperation` 的 `shared-read` 会排在其他空闲读取之后，而不以 `native-agent: Agent is busy` 拒绝；默认仍是独占维护。模型和指令准备等异步操作完成后，Program 执行 admission 提交检查，随后同步移除确切的已选 inbox 输入并追加 step 与模型可见输入事件；仅取消失效输入，其他待处理消息仍留在队列中。恢复和 fork 保留历史 preset 选择；移除 preset 会取消并排空其精确租约。仅当 `AbortError.cause` 与已中止信号的确切 reason 相同时，才将其识别为预期取消；执行及清理失败仍为错误。

Active owner 编辑待处理消息时，会将其全部 content 替换为文本块，同时保留 id、source 和位置。它通过一条持久化 `agent/inbox/moved` 事件 promotion queued 消息。若异步指令或上下文准备后发现 eligible 快照已变化，Headless 会让这些输入继续待处理，并在同步 claim 检查前重新执行依赖输入的准备。

Program 从选定的持久化集合列出 continuation 候选。它将路径限定在发起 Session 的工作区，保留每条物理父子关系，并要求遍历中的委派深度递增。每次检查都会返回直接物理父节点的深度；subagent consumer 在打开或发送给子任务前核验持久化的逻辑深度。中间节点无法读取时，该候选会返回诊断，不会隐藏健康的兄弟路径。现有 Agent 注册表提供驻留状态，不加载已关闭的子任务。

`rootExecution` 提供带品牌的不可变路由、维护、执行、[确切根取消](../native-session-execution/README.zh.md#execution-ownership)、结算、已关闭 turn 的 fork、暂存文件回执及可选可恢复删除。暂存上传使用选定的附件 Provider；Host 只为确切附着的 root owner 将其解析成持久化 FileBlock。模型请求使用 `projectFilesToText` 将已记录的文件块投影成文件句柄，并通过附件 Provider 路径和所选文件系统转换成执行环境路径；初始与重建请求复用同一投影。确切活动 root owner 还提供由 Program 绑定的 turn 中断操作，详见[Session 执行所有权](../native-session-execution/README.zh.md#execution-ownership)。动态 `workspaceRoutes` 必须显式配置正数 `maxRoutes` 和非空绝对路径 `allowedRoots`；选择过程会验证既有 Workspace 目录与同一文件系统。`trusted: true` 会绕过 `allowedRoots`，但仍禁止受保护的系统目录。所选 sandbox policy 会按各 Session 的 `cwd` 解析 workspace root，因此 Workspace 路由的写入仍限制在各自目录内。Workspace 记录和全局归档 id 使用共享 v2 存储域。撤销路由时会退休没有活动 Session owner 的空闲 Agent，并保留其持久日志；活跃工作和待处理准入仍会阻止撤销。路由退休期间，调用方不能解析或重新选择该路由；退休失败时会保留该路由，并允许再次选择。删除日志时不会取消任务。应用释放会尝试关闭每个 execution 和保留的 epoch，等待全部结束，再于身份和 preset 清理后聚合失败。根通知唤醒若以与该 execution 的释放 reason 相同的对象拒绝，则属于预期取消，不计入清理失败。任何其他拒绝，包括另一个 `{ kind: 'disposed' }` 对象，仍会使释放以 `native-headless: Agent cleanup failed` 失败。

选择 `modelSelection` 后，root step 在构造 header 前捕获持久意图。执行器一起解析实际 Provider 默认值与派发；这些参数同时用于持久化 header 和模型请求。路由变更添加已持久化的模型变更提示；委派调用保留显式配置。

显式传给 `createNativeHeadlessApplication` 的 authority 可为 root 路由提供实时 `defaultModelSelection` 回调。选择了 `modelSelection` 后，持久化的 `model/selection` 事件优先；否则最近的 Session request header 提供 Provider/模型路由，仅当历史中没有路由时才使用该回调。旧 header 的解析后请求参数不会变成显式 model-selection 控件；其他参数遵循当前请求与 prepared Provider 默认值。委派调用继续使用显式配置。详见[模型选择](../../llm/native-model-selection/README.zh.md)中的优先级。

Headless 为 external Responses capture 绑定当前已准入的模型步骤。请求的 provider 和 model 相同则复用该已预备的 Provider 代际；路由变更则只使用选定的 provider、model、reasoning effort 和父级 `maxTokens` 上限预备一次。嵌套捕获会收到外层外部操作选定的确切代际，不会读取之后活动的模型步骤。

根调用的 `prepareMessage` 优先于 `message`。准备过程在既有执行所有者内运行，位于有效下一模型选择之后、inbox 准入之前。它返回带身份的输入，不暴露 Session 写入者；拒绝或取消不会准入用户输入。

根任务取消时，即使初始轮次失败或等待结算的信号已被取消，也会关闭并等待已有驻留 epoch 清理完成。执行失败与 epoch 清理失败会一并报告，保留原执行错误。

<a id="durability-checkpoints"></a>

### 持久化检查点

Native Program 在请求模型前刷写完整请求，在调用顶层工具前刷写 `tool/call`，并在报告轮次结算前刷写最后的会话事件。写入失败会阻止相应的模型请求或工具调用。进程中断后，恢复会补齐未结束的步骤与轮次，并将没有结果的已分发工具记为结果未知。常驻会话复用独占写入器已确认的事件来决定下一轮准入。

<a id="dev-note"></a>
## 开发备注

不发布 invariant companion：应用没有能够独立核对其自身状态的进程内观测。Session 持久化与文件系统 Provider 保留各自的校验。

向忙碌接收者投递 continuation 输入时，实际 active owner 接入后即可通过其收件箱准入。排队的空闲备用操作和实时收件箱只认领一次消息；选中实时所有者会取消并排空尚未执行的备用操作。准入失败保留原始原因。

<a id="model-experience"></a>

对于仅允许会话所有者批准的工具，Program 为活跃的 Agent 和会话提供审批能力。Headless 会持久化审批请求和决定，能力缺失或会话策略拒绝时会拒绝执行。

## 模型体验

### 系统提示词

#### 模型看到什么

模型在用户消息前收到配置的 `systemPrompt` 及已注册提示词 section。可见的 complete section 会替换该基础提示词。可见的运行时上下文抑制器会省略常规运行时上下文。快照仍会记录 CLI 的常设审批及其在恢复时的失效。包含该快照时，审批句采用该 Session 最新的 `approval/policy` 事件；Session 没有该事件时，采用已安装的审批策略。

##### Profile 提示词

```markdown
<configured systemPrompt>
```

#### Token 影响

每个步骤都会发送系统文本，保留的消息会增加后续步骤及续接请求的 token 数。

#### KV Cache 影响

未变化的提示词前缀可复用 Provider 缓存；配置或提示词 section 变化会从首个不同 token 起改变它。

### 工具操作

#### 模型看到什么

模型收到固定 `read_file` 和 `write_file` schema，安装 `codeRuntime` 时还会收到 `run_code`，以及可选 `tools` 注册表按模式选定的 schema。下一次请求前，文件内容、有界代码结果、固定工具错误和已注册工具结果会进入一条工具结果消息。

#### Token 影响

每个步骤都会发送 schema，工具结果会保留在后续步骤和续接请求中。

#### KV Cache 影响

添加、移除或改变操作 schema 会从首个不同 token 起改变请求前缀。

### 时间上下文

#### 模型看到的内容

安装 `timeContext` 且刷新间隔到期时，应用会在发送请求前追加一条带来源的用户消息，包含当前时间、开放轮次的浏览器时区策略和经过时长。

#### Token 影响

该读数会保留在后续步骤及续接请求中，直到压缩将它遮蔽；正数刷新间隔会降低追加新读数的频率。

#### KV Cache 影响

读数追加在现有历史之后，不会改变其前可复用的前缀。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与后续工作

- 固定文件工具、`run_code` 与已注册工具串行执行。此包不实现 SDK 协议或 Web UI；这些接口由原生 SDK 与 Web 组合提供。
- 原生模型 Provider 与更广泛的能力适配器位于其他包。
- 此组合导入 Cordis-free 的 Session 与持久化 `./native` 入口，且不创建 Cordis Context。相关包为 Cordis 兼容入口保留适配器，并将 Cordis 设为可选 peer dependency。

其他原生 Program 可以复用 resolveNativeHeadlessConfig 与 createNativeHeadlessApplication，而不提供另一个应用启动器。要求 Session 所有权的 Program 显式传入选定的执行与活跃所有权服务；需要 Workspace 路由的 Program 也会传入其 Workspace 注册表。若调用方的 Context 将 `attachments` 声明为必需服务，就显式传入该服务；否则工厂从 Context 读取可选服务。
