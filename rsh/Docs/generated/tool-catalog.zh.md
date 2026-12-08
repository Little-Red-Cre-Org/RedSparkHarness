<!-- 英文源文件由 rsh/Scripts/gen/gen-tool-catalog.ts 生成；本中文文件是通过双语配对维护的经评审对侧。
     更新时先运行 `pnpm run gen-tool-catalog` 更新英文，再更新本文件并运行 `pnpm run verify-translation-pairing --write rsh/Docs/generated/tool-catalog.md` 重新记录配对。 -->

# 工具 Schema 目录

[English](tool-catalog.md) | 中文

已发布插件向选定工具注册表提供的所有面向模型的工具：模型通过系统提示词组装获得的 `name`、`description` 和 JSON Schema `parameters`。本目录是[子系统页面](../subsystems/core.zh.md)（类型及每页生成的 `cordis-surface` 接线区域）的补充；本页列出的是向 agent（智能体）提供的*工具*。

英文源文件由系统**生成**，并通过 `pnpm run verify-tool-catalog`（`doc-sync`（文档同步门禁）的一部分）验证新鲜度；本中文文件作为经评审对侧通过双语配对维护。与 Cordis 目录（纯源码 AST 处理）不同，英文生成器会在对应的Native Host 中**启动**每个工具插件并读取选定注册表的 schema，因为工具 schema 无法通过静态分析完全确定，例如运行时展开的枚举、拼接的描述、由配置决定的名称以及使用原始 JSON Schema 的 MCP 工具。完整性检查覆盖 `tool-*` 与 `native-tool-*` 包；如果生成器的启动 manifest（元数据清单）遗漏任何包，检查就会失败，因此新工具不会在无人察觉的情况下缺少文档。

范围：`rsh/*/tool-*` 下已发布的产品工具，每个工具均使用其**默认**配置启动；但如果某个 Config 字段是**必填项**且没有默认值，生成器就必须作出选择，对应包的说明会记录本页展示的是哪个分支。注册的工具**名称**可以是加载时配置，例如 `tool-subagent` 的 `toolName`，因此部署可能以不同名称或额外名称提供某个包；如果存在随产品发布的别名，对应包的说明会予以记录。`examples/` 中的演示工具（例如 `echo`）不在范围内，这与 Cordis 目录仅涵盖包的范围一致。

<a id="tool-package-map"></a>

## 工具包映射

下表将模型可见的工具名称与其背后的插件包和服务 seam 对应起来。各包章节随后给出确切的 JSON Schema。

| 工具包 | 模型可见名称 | 依赖 | 写入／影响 | 随产品发布的别名 | 部署说明 |
| --- | --- | --- | --- | --- | --- |
| `@redspark/rsh-computer-use` | `computer_use_act`, `computer_use_discover`, `computer_use_observe` | `tools`, `activeSessions`, `approval`, `交互式会话所有者` | `tool/call`, `native-approval/asked`, `native-approval/decided`, `tool/result` | - | - |
| `@redspark/rsh-tool-ask-user` | `ask_user_question` | `tools`、`userQuestions` | `tool/call`、`tool/result after a UI/provider answers the question` | - | ask_user_question 会暂停工具调用，直到当前 UI 提供方返回人类答案。 |
| `@redspark/rsh-plan-mode` | `exit_plan_mode` | `tools`、`activeSessions`、`userQuestions (when reviewing a plan)` | `tool/call`、`plan/mode inactive on an approved review`、`tool/result` | - | 规划未激活时，exit_plan_mode 仍保留在面向模型的 schema 中，这样状态转换不会在规划策略变更之外额外造成工具目录变动。其执行路径会拒绝规划模式之外的调用；在规划模式下，它通过用户交互 seam 提交计划（批准／根据反馈继续规划），批准后会在步骤边界记录规划模式已停用。 |
| `@redspark/rsh-tool-bash` | `bash` | `tools`, `shell`, `shellEnv`, `jobs and jobControls for run_in_background` | `tool/call`, `tool/result` | - | Bash 工具通过选定的 shell Provider 执行新命令。后台执行需要匹配的 Native Jobs 注册表和控制工具。设置 `enableRunInBackground: false` 可移除后台参数。 |
| `@redspark/rsh-tool-present` | `present` | `tools`, `fs` | `tool/call`, `deliverables/presented after a successful final result`, `tool/result` | - | 交付归调用方 Session 所有；Web ui-deliverables 提供源文件打开与卡片。 |
| `@redspark/rsh-tool-pwsh` | `pwsh` | `tools`, `shell`, `shellEnv`, `jobs and jobControls for run_in_background` | `tool/call`, `tool/result` | - | PowerShell 工具在新的 shell 中运行每条命令，使用 PowerShell 语法和选定的 shell Provider。后台执行需要匹配的 Native Jobs 注册表和控制工具。 |
| `@redspark/rsh-tool-code-runtime` | `run_code` | `tools`, `codeRuntime`, `fs` | `tool/call`, `tool/ptc-dispatch-start`, `tool/ptc-dispatch`, `tool/result` | - | 原生 run_code 由选定的代码工具 Consumer 注册。本目录通过 TypeScript worker-thread Provider 采集；选用 Python Provider 时，code 参数描述和 SDK 语言会相应变化。 |
| `@redspark/rsh-tool-bash-persistent` | `bash` | `agents`, `tools`, `terminals` | `tool/call`, `PTY shell state`, `tool/result` | - | 每个 Agent 使用独立的持久 bash。部署选择提供终端的 PTY 后端。 |
| `@redspark/rsh-tool-pwsh-persistent` | `pwsh` | `agents`, `tools`, `terminals` | `tool/call`, `PTY shell state`, `tool/result` | - | 每个 Agent 使用独立的持久 pwsh。部署选择提供终端的 PTY 后端。 |
| `@redspark/rsh-tool-str-replace-editor` | `str_replace_editor` | `tools`, `fs`, `fsObservationPolicy` | `tool/call`, `fs/observed after view presence/absence, edit absence, or successful mutation`, `tool/result` | - | 基于文件系统 seam 的独立查看／创建／唯一字面量替换／按行插入工具；可与任何 shell 或终端接口组合。 |
| `@redspark/rsh-tool-fs` | `edit`、`read`、`read_image`、`write` | `tools`、`fs`、`fsObservationPolicy`、`read_image` 需要 `attachments` 和支持图片输入的模型 | `tool/call`、文件观测与带守卫的修改、`read_image` 的持久附件、`tool/result` | - | 读取后才能编辑或覆盖现有文件。`read_image` 需要持久附件 Provider。 |
| `@redspark/rsh-tool-fs-search` | `glob`、`grep` | `tools`、`subprocess` | `tool/call`、`tool/result` | - | glob 和 grep 通过所选的 subprocess Provider 启动随包提供的 ripgrep。结果超过上限时，可通过 spill 存储保存完整格式化列表。目录使用 `sampleOverCapGlobResults: true`。 |
| `@redspark/rsh-tool-terminal` | `terminal_close`、`terminal_list`、`terminal_open`、`terminal_read`、`terminal_send`、`terminal_signal` | `tools`、`terminals`、启用后台发送时需要 `jobs` | `tool/call`、`tool/result` | - | 六个工具操作调用 Agent 所有的 PTY 会话。后台发送通过 Jobs Provider 发布输出和完成状态。 |
| `@redspark/rsh-tool-goal` | `create_goal`、`get_goal`、`update_goal` | `tools`、`agents`、`activeSessions`、`goals`、`promptSections`、`a calling Agent in an authorized open turn` | `tool/call`、`goal/change for mutations`、`tool/result` | - | create、edit、pause 和 resume 要求直接来自人类的根权限；complete 和 blocked 也接受确切的当前 Goal Round。blocked 的默认下限是 3 个获准的 Round。 |
| `@redspark/rsh-task-scheduler` | `task_schedule` | `ctx.tools`, `owning root Agent`, `task database`, `Agent presets and permission presets` | `tool/call`, `tool/result`, `task plans and run receipts in SQLite`, `independent execution session events` | - | 按需启用的持久化单次与固定周期 Agent 任务。管理限于创建会话，执行使用独立会话。完成表示 Agent 轮次结束，不代表代码验证通过。 |
| `@redspark/rsh-schedule` | `schedule_create`、`schedule_delete`、`schedule_list` | `ctx.tools`、`ctx.sessions`（Cordis）或 `activeSessions`（Native）、Session 持久化、确切的 live 根 Session owner | `tool/call`、`schedule/change create or delete`、`tool/result` | - | Cordis 会在 overlay 加载后创建的根 Agent scope 中注册工具；Native Host 入口会在首个模型请求捕获工具快照前，附加到现有及未来的确切根 Session owner。若 tool allowlist 允许，Native 首轮会包含这些 schema。版本 1 接受 after_seconds、显式绝对 at 和有界固定速率 every_seconds，并披露 session-local 交付；管理读取与变更必须通过共享的 Session 持久化 barrier。 |
| `@redspark/rsh-tool-lsp` | `lsp` | `tools`, `lsp`, `promptSections` | `tool/call`, `tool/result` | - | 四种导航操作共用一个 schema。没有提供方匹配时，查询返回 LSP_UNAVAILABLE。 |
| `@redspark/rsh-tool-ralph` | `ralph` | `ctx.tools`、`ctx.workflowEngine`、`ctx.subagents`、`ctx.systemPrompt`、`a calling Agent (exec.agent parents every fresh round)` | `tool/call`、`tool/result`、`workflow and child session events during execution` | - | 固定的前台工作流会在每个 Round 启动一个全新的结构化子级；模型只能选择不可变目标和可选的 Round 上限。 |
| `@redspark/rsh-tool-skill` | `skill` | `tools`, `skills`, `requestContexts` | `tool/call`, `tool/result`, `user/message replacement catalogs` | - | - |
| `@redspark/rsh-tool-session-query` | `session_event_read`、`session_event_search`、`session_event_trace`、`session_search`、`session_trace` | `tools`、`promptSections`、`sessionQuery`、`sessionProjections`、`a calling Agent for workspace authority` | `tool/call`、`tool/result` | - | 这 5 个只读工具会隐藏提供方游标，并根据不可变的调用 agent 会话为每个结果授权。该包需要选择启用；需要强制截止时间或限制行内输出的组合还会挂载通用超时或 spill 策略。 |
| `@redspark/rsh-tool-subagent` | `subagent`, `subagent_fork` | `tools`, `subagents`, `subagentControls for continuable runs` | `tool/call`, `tool/result`, `child Session events through the selected Provider` | - | Set toolName for each delegation instance. The subagent_fork instance uses completed-turn inheritance and executes once. Only explicit allowedModels enables model-selected routes. | | 按部署选择委派名称。`subagent_fork` 用已完成轮次作为种子并执行一次。`allowedModels` 启用模型选择子任务路由。 |
| `@redspark/rsh-tool-subagent-control` | `interrupt_agent`, `send_message` | `tools`, `subagents` | `tool/call`, `tool/result`, `child Session events through the selected Provider` | - | - | | - |
| `@redspark/rsh-native-tool-subagent-list-agents` | `list_agents` | `tools`, `subagents` | `tool/call`, `tool/result` | - | - | | - |
| `@redspark/rsh-native-tool-jobs` | `job_kill`、`job_list`、`job_output` | `tools`、`jobs` | `tool/call`、`tool/result` | - | 读取、列出并请求取消当前 Agent 所拥有的后台任务。控制工具与 Shell、终端和 Subagent 生产方使用同一 Native 任务注册表。 |
| `@redspark/rsh-experimental-tool-agent-team` | `interrupt_agent`、`list_agents`、`send_message`、`spawn_teammate`、`team_task_create`、`team_task_get`、`team_task_list`、`team_task_update`、`wait_agent` | `tools`、`agentTeams`、`agents`、`activeSessions`、`promptSections`、`an exact live Team member Agent` | `tool/call`、`team/member`、`team/message/queued`、`team/message/delivered`、`team/task`、`tool/result` | - | 这 9 个工具限定于隐式 Team Lead 与持久 teammate 作用域。Native 安装器把它们挂到每个活跃成员作用域，因此只有选择 Agent Teams 作为协作面的 profile 才会选用该包。 |
| `@redspark/rsh-tool-todo` | `todo_write` | `tools`, `activeSessions` | `tool/call`, `todo/write`, `tool/result` | - | todo_write 是会话所有的状态；UI 将最新的 todo/write 事件渲染为检查清单。`allowParallelInProgress` 是没有默认值的必填项，因此本目录明确选择 `true`，对应描述允许同时存在多个 `in_progress` 项。选择 `false` 的部署会获得同一工具，但描述会要求只能有 1 个活动任务。 |
| `@redspark/rsh-tool-workflow` | `workflow` | `ctx.tools`、`ctx.workflowEngine`、`ctx.systemPrompt`、`a calling Agent (exec.agent parents the script children)` | `tool/call`、`tool/result` | - | - |
| `@redspark/rsh-tool-web` | `web_fetch`、`web_search` | `tools`、`web` | `tool/call`、`tool/result` | - | Web 服务选择搜索和抓取提供方。切换后端时，模型看到的工具 schema 一致。 |

<a id="redsparkrsh-computer-use"></a>

## `@redspark/rsh-computer-use`

### `computer_use_act`

请求用户批准对实时控件进行一次后台点击或输入。下一次操作前请重新观察。效果无法验证时，应先查看窗口，再决定是否重复操作。

```json
{
  "type": "object",
  "properties": {
    "window": {
      "type": "string",
      "description": "Observed window reference."
    },
    "element": {
      "type": "string",
      "description": "Element reference from the most recent observation of this window."
    },
    "action": {
      "type": "string",
      "enum": [
        "click",
        "type_text"
      ]
    },
    "text": {
      "type": "string",
      "description": "Plain text to enter, required only for type_text."
    }
  },
  "required": [
    "window",
    "element",
    "action"
  ],
  "additionalProperties": false
}
```

Source: [`rsh/Modules/Official/computer-use/computer-use/src/tools.ts`](../../Modules/Official/computer-use/computer-use/src/tools.ts)

### `computer_use_discover`

请求用户批准按应用的准确名称列出一个运行中桌面应用的可见窗口。将返回的窗口引用传给 computer_use_observe。

```json
{
  "type": "object",
  "properties": {
    "app": {
      "type": "string",
      "description": "Exact name of the running app."
    }
  },
  "required": [
    "app"
  ],
  "additionalProperties": false
}
```

Source: [`rsh/Modules/Official/computer-use/computer-use/src/tools.ts`](../../Modules/Official/computer-use/computer-use/src/tools.ts)

### `computer_use_observe`

请求用户批准读取一个已发现的桌面窗口。返回无障碍控件，并可在当前模型接受图像时返回截图。

```json
{
  "type": "object",
  "properties": {
    "window": {
      "type": "string",
      "description": "Window reference from computer_use_discover."
    },
    "screenshot": {
      "type": "boolean",
      "description": "Request a screenshot in addition to accessibility elements. Defaults to false."
    }
  },
  "required": [
    "window"
  ],
  "additionalProperties": false
}
```

Source: [`rsh/Modules/Official/computer-use/computer-use/src/tools.ts`](../../Modules/Official/computer-use/computer-use/src/tools.ts)

<a id="redsparkrsh-tool-ask-user"></a>

## `@redspark/rsh-tool-ask-user`

### `ask_user_question`

继续操作前，如果需要确认、选择或缺失的信息，请向用户提出简明问题。发送一个或多个问题，每个问题都带一个稳定 id，该 id 会在答案中原样返回。

```json
{
  "type": "object",
  "required": [
    "questions"
  ],
  "additionalProperties": false,
  "properties": {
    "questions": {
      "type": "array",
      "description": "Questions to ask the user before continuing.",
      "items": {
        "type": "object",
        "required": [
          "id",
          "question"
        ],
        "additionalProperties": true,
        "properties": {
          "id": {
            "type": "string",
            "description": "Stable id for this question; echoed in the answer."
          },
          "question": {
            "type": "string",
            "description": "The specific question to ask the user."
          },
          "header": {
            "type": "string",
            "description": "Optional short heading for the question, such as \"Confirm\" or \"Choose Mode\"."
          },
          "options": {
            "type": "array",
            "description": "Optional choices to show the user. If you recommend one, put it first and append \"(Recommended)\" to that label.",
            "items": {
              "type": "object",
              "required": [
                "label"
              ],
              "additionalProperties": true,
              "properties": {
                "label": {
                  "type": "string",
                  "description": "Short user-facing option label."
                },
                "description": {
                  "type": "string",
                  "description": "One sentence explaining the tradeoff or impact."
                }
              }
            }
          },
          "multi_select": {
            "type": "boolean",
            "description": "Whether the user may select more than one option. Defaults to false."
          }
        }
      }
    }
  }
}
```

来源：[`rsh/Modules/Official/interaction/tool-ask-user/src/native.ts`](../../Modules/Official/interaction/tool-ask-user/src/native.ts)

ask_user_question 会暂停工具调用，直到当前 UI 提供方返回人类答案。

<a id="redsparkrsh-plan-mode"></a>

## `@redspark/rsh-plan-mode`

### `exit_plan_mode`

仅在规划模式下使用。提交计划供用户评审，并在获批后退出规划模式。发送**完整的** Markdown 计划，以一个为计划命名的 # 标题开头。用户可以批准（从你的下一步骤起执行计划），也可以要求继续规划；其反馈会通过工具结果返回，请修改后再次提交。

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "plan": {
      "type": "string",
      "description": "The complete plan, as markdown, starting with a # heading that names it."
    }
  },
  "required": [
    "plan"
  ]
}
```

来源：[`rsh/Modules/Official/plan/plan-mode/src/native.ts`](../../Modules/Official/plan/plan-mode/src/native.ts)

规划未激活时，exit_plan_mode 仍保留在面向模型的 schema 中，这样状态转换不会在规划策略变更之外额外造成工具目录变动。其执行路径会拒绝规划模式之外的调用；在规划模式下，它通过用户交互 seam 提交计划（批准／根据反馈继续规划），批准后会在步骤边界记录规划模式已停用。

<a id="redsparkrsh-tool-bash"></a>

## `@redspark/rsh-tool-bash`

### `bash`

执行 bash 命令（`bash -c`）并返回 stdout/stderr。每次调用都在新 shell 中运行：调用之间不保留任何状态（cwd、变量、函数），请传入 `workdir`，不要使用 `cd`。非零退出会报告为 `[exit code: N]`。当前 harness 环境信息通过托管的 `$RSH_*` 变量公开，需要时请检查这些变量。命令可能在文件沙箱中运行；被阻止的文件操作报告为 `[sandbox: file access denied under <mode> mode]`，这是策略拒绝，而不是命令缺陷，请勿换一种方式重试。较长的输出会截断，只保留尾部；如可用，完整输出会保存到文件并报告其路径。对于长时间运行的命令，请设置 `run_in_background: true`：调用会立即返回 job id；使用 `job_output` 读取输出，使用 `job_kill` 停止任务。

```json
{
  "type": "object",
  "properties": {
    "command": {
      "type": "string",
      "description": "Bash source to run in a fresh shell."
    },
    "description": {
      "type": "string",
      "description": "Brief description of the command for the user."
    },
    "timeoutMs": {
      "type": "number",
      "description": "Foreground timeout in milliseconds, capped by the executor."
    },
    "workdir": {
      "type": "string",
      "description": "Working directory; relative paths use the Session workspace."
    },
    "run_in_background": {
      "type": "boolean",
      "description": "Start a managed job without a command timeout."
    }
  },
  "required": [
    "command",
    "description"
  ],
  "additionalProperties": false
}
```

来源：[`rsh/Modules/Official/shell/tool-bash/src/native.ts`](../../Modules/Official/shell/tool-bash/src/native.ts)

Bash 工具通过选定的 shell Provider 执行新命令。后台执行需要匹配的 Native Jobs 注册表和控制工具。设置 `enableRunInBackground: false` 可移除后台参数。

<a id="redsparkrsh-tool-present"></a>

## `@redspark/rsh-tool-present`

### `present`

声明交付 Session 文件系统可访问的已有文件。如果你创建或更新的文件是用户要求接收的成果，则必须在写入完成后、最终回复前调用 present，包括通过 Bash 或代码执行创建的文件。在回复中提到文件路径不能替代这次调用。文件必须已存在。用户打开当前源文件；不复制或保存其内容。

```json
{
  "type": "object",
  "properties": {
    "files": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "path": {
            "type": "string",
            "description": "Path of an existing regular file. Relative paths use the Session working directory."
          },
          "description": {
            "type": "string",
            "description": "Brief description for the user."
          }
        },
        "required": [
          "path"
        ],
        "additionalProperties": false
      }
    }
  },
  "required": [
    "files"
  ],
  "additionalProperties": false
}
```

来源： [`rsh/Modules/Official/fs/tool-present/src/native.ts`](../../Modules/Official/fs/tool-present/src/native.ts)

交付归调用方 Session 所有；Web ui-deliverables 提供源文件打开与卡片。

<a id="redsparkrsh-tool-pwsh"></a>

## `@redspark/rsh-tool-pwsh`

### `pwsh`

执行 PowerShell 命令（`pwsh -Command`）并返回 stdout/stderr。每次调用都在新的 pwsh 进程中运行：调用之间不保留任何状态（cwd、变量、函数），请传入 `workdir`，不要使用 `cd`。路径采用 Windows 原生形式（`C:\...`）；使用 `$env:NAME` 读取环境变量。非零退出会报告为 `[exit code: N]`。当前 harness 环境信息通过托管的 `$env:RSH_*` 变量公开，需要时请检查这些变量。命令可能在文件沙箱中运行；被阻止的文件操作报告为 `[sandbox: file access denied under <mode> mode]`，这是策略拒绝，而不是命令缺陷，请勿换一种方式重试。较长的输出会截断，只保留尾部；如可用，完整输出会保存到文件并报告其路径。在 Windows 上，被强制终止的命令会以 `[exit code: 1]` 结算且不带信号标记，请将其视为中断，而不是命令失败。对于长时间运行的命令，请设置 `run_in_background: true`：调用会立即返回 job id；使用 `job_output` 读取输出，使用 `job_kill` 停止任务。

```json
{
  "type": "object",
  "properties": {
    "command": {
      "type": "string",
      "description": "PowerShell source to run in a fresh shell."
    },
    "description": {
      "type": "string",
      "description": "Brief description of the command for the user."
    },
    "timeoutMs": {
      "type": "number",
      "description": "Foreground timeout in milliseconds, capped by the executor."
    },
    "workdir": {
      "type": "string",
      "description": "Working directory; relative paths use the Session workspace."
    },
    "run_in_background": {
      "type": "boolean",
      "description": "Start a managed job without a command timeout."
    }
  },
  "required": [
    "command",
    "description"
  ],
  "additionalProperties": false
}
```

来源：[`rsh/Modules/Official/shell/tool-pwsh/src/native.ts`](../../Modules/Official/shell/tool-pwsh/src/native.ts)

PowerShell 工具在新的 shell 中运行每条命令，使用 PowerShell 语法和选定的 shell Provider。后台执行需要匹配的 Native Jobs 注册表和控制工具。

<a id="redsparkrsh-tool-code-runtime"></a>

## `@redspark/rsh-tool-code-runtime`

### `run_code`

使用可用工具执行 TypeScript 程序。提供异步函数体代码，以及对其行为的简短描述。支持顶层 await 和 return；调用已声明的 tools binding 获取标准 JSON 结果。

```json
{
  "type": "object",
  "properties": {
    "code": {
      "type": "string",
      "description": "The body of an async TypeScript function; erasable syntax only."
    },
    "description": {
      "type": "string",
      "description": "A concise active-voice summary of what this program does."
    }
  },
  "required": [
    "code",
    "description"
  ],
  "additionalProperties": false
}
```

来源：[`rsh/Modules/Official/code-runtime/tool-code-runtime/src/native.ts`](../../Modules/Official/code-runtime/tool-code-runtime/src/native.ts)

原生 run_code 由选定的代码工具 Consumer 注册。本目录通过 TypeScript worker-thread Provider 采集；选用 Python Provider 时，code 参数描述和 SDK 语言会相应变化。

<a id="redsparkrsh-tool-bash-persistent"></a>

## `@redspark/rsh-tool-bash-persistent`

### `bash`

在持久 bash shell 中运行命令。包括当前目录和已导出环境变量在内的状态会在此 agent 的多次调用之间保留。

```json
{
  "type": "object",
  "required": [
    "command"
  ],
  "additionalProperties": false,
  "properties": {
    "command": {
      "type": "string",
      "description": "The bash command to run. Relative path is preferred in the command."
    }
  }
}
```

来源：[`rsh/Modules/Official/shell/tool-bash-persistent/src/native.ts`](../../Modules/Official/shell/tool-bash-persistent/src/native.ts)

一个按所有者隔离的持久 bash 工具；部署组合提供 PTY 后端，并可覆盖面向模型的环境描述。

<a id="redsparkrsh-tool-pwsh-persistent"></a>

## `@redspark/rsh-tool-pwsh-persistent`

### `pwsh`

在持久 PowerShell shell 中运行命令。包括当前目录和已导出环境变量在内的状态会在此 agent 的多次调用之间保留。

```json
{
  "type": "object",
  "required": [
    "command"
  ],
  "additionalProperties": false,
  "properties": {
    "command": {
      "type": "string",
      "description": "The PowerShell command to run. Relative path is preferred in the command."
    }
  }
}
```

来源：[`rsh/Modules/Official/shell/tool-pwsh-persistent/src/native.ts`](../../Modules/Official/shell/tool-pwsh-persistent/src/native.ts)

一个按所有者隔离的持久 pwsh 工具，持久 bash 工具的 Windows 对应物；部署组合提供 pwsh 方言的 PTY 后端，并可覆盖面向模型的环境描述。

<a id="redsparkrsh-tool-str-replace-editor"></a>

## `@redspark/rsh-tool-str-replace-editor`

### `str_replace_editor`

用于查看、创建和编辑文件的自定义编辑工具：

* 状态会在命令调用以及与用户的讨论之间持久保留
* 如果 `path` 是文件，`view` 会显示应用 `cat -n` 后的结果。如果 `path` 是目录，`view` 会列出最多向下 2 层的非隐藏文件和目录
* 如果指定的 `create` 命令目标 `path` 已作为文件存在，则不能使用该命令
* 如果 `command` 产生较长输出，输出会被截断并标记为 `<response clipped>`
* 当前命令不使用某个参数时，值为 `null` 的占位参数视为未提供。必填参数仍须提供值；删除匹配内容时应省略 `str_replace.new_str`，而不是将其设为 `null`

使用 `str_replace` 命令时请注意：

* `old_str` 参数应与原文件中一行或多行连续内容**完全**匹配。请留意空白字符！
* 如果 `old_str` 参数在文件中不唯一，则不会执行替换。请确保在 `old_str` 中包含足够的上下文，使其唯一
* `new_str` 参数应包含用于替换 `old_str` 的已编辑行

```json
{
  "type": "object",
  "properties": {
    "command": {
      "type": "string",
      "enum": [
        "view",
        "create",
        "str_replace",
        "insert"
      ],
      "description": "The commands to run. Allowed options are: `view`, `create`, `str_replace`, `insert`."
    },
    "path": {
      "type": "string",
      "description": "Absolute path to file or directory, e.g. `/repo/file.py` or `/repo`."
    },
    "file_text": {
      "oneOf": [
        {
          "type": "string"
        },
        {
          "type": "null"
        }
      ],
      "description": "Required string parameter of `create` command, with the content of the file to be created. A null placeholder is treated as omitted by commands that do not use this parameter."
    },
    "insert_line": {
      "oneOf": [
        {
          "type": "integer"
        },
        {
          "type": "null"
        }
      ],
      "description": "Required integer parameter of `insert` command. The `new_str` will be inserted AFTER the line `insert_line` of `path`. A null placeholder is treated as omitted by commands that do not use this parameter."
    },
    "new_str": {
      "oneOf": [
        {
          "type": "string"
        },
        {
          "type": "null"
        }
      ],
      "description": "Optional string parameter of `str_replace` command containing the new string (if omitted, no string will be added). Required string parameter of `insert` command containing the string to insert. A null placeholder is accepted only by commands that do not use this parameter."
    },
    "old_str": {
      "oneOf": [
        {
          "type": "string"
        },
        {
          "type": "null"
        }
      ],
      "description": "Required string parameter of `str_replace` command containing the string in `path` to replace. A null placeholder is treated as omitted by commands that do not use this parameter."
    },
    "view_range": {
      "oneOf": [
        {
          "type": "array",
          "items": {
            "type": "integer"
          }
        },
        {
          "type": "null"
        }
      ],
      "description": "Optional parameter of `view` command when `path` points to a file. If omitted or null, the full file is shown. If provided, the file will be shown in the indicated line number range, e.g. [11, 12] will show lines 11 and 12. Indexing at 1 to start. Setting `[start_line, -1]` shows all lines from `start_line` to the end of the file."
    }
  },
  "required": [
    "command",
    "path"
  ]
}
```

来源：[`rsh/Modules/Official/fs/tool-str-replace-editor/src/native.ts`](../../Modules/Official/fs/tool-str-replace-editor/src/native.ts)

基于文件系统 seam 的独立查看／创建／唯一字面量替换／按行插入工具；可与任何 shell 或终端接口组合。

<a id="redsparkrsh-tool-fs"></a>

## `@redspark/rsh-tool-fs`

### `edit`

将现有 UTF-8 文本文件中的文字按字面匹配替换。

```json
{
  "type": "object",
  "properties": {
    "file_path": {
      "type": "string",
      "description": "Path to edit, resolved by the filesystem backend."
    },
    "old_string": {
      "type": "string",
      "description": "Literal text to replace. Must match exactly."
    },
    "new_string": {
      "type": "string",
      "description": "Literal replacement text. Use an empty string to delete the match."
    },
    "replace_all": {
      "type": "boolean",
      "description": "Replace all matches. Defaults to false; when false, old_string must appear exactly once."
    }
  },
  "required": [
    "file_path",
    "old_string",
    "new_string"
  ],
  "additionalProperties": false
}
```

来源： [`rsh/Modules/Official/fs/tool-fs/src/native.ts`](../../Modules/Official/fs/tool-fs/src/native.ts)

### `read`

读取 UTF-8 文本文件并返回带行号的内容。

```json
{
  "type": "object",
  "properties": {
    "file_path": {
      "type": "string",
      "description": "Path to read, resolved by the filesystem backend."
    },
    "offset": {
      "type": "number",
      "description": "1-based first line to return. Defaults to 1."
    },
    "limit": {
      "type": "number",
      "description": "Maximum number of lines to return. Defaults to 2000."
    }
  },
  "required": [
    "file_path"
  ],
  "additionalProperties": false
}
```

来源： [`rsh/Modules/Official/fs/tool-fs/src/native.ts`](../../Modules/Official/fs/tool-fs/src/native.ts)

### `read_image`

读取 PNG、JPEG、WebP 或 GIF 文件并返回图片。当前模型必须声明支持图片输入。

```json
{
  "type": "object",
  "properties": {
    "file_path": {
      "type": "string",
      "description": "Path to the image file, resolved by the filesystem backend."
    }
  },
  "required": [
    "file_path"
  ],
  "additionalProperties": false
}
```

来源： [`rsh/Modules/Official/fs/tool-fs/src/native.ts`](../../Modules/Official/fs/tool-fs/src/native.ts)

### `write`

创建 UTF-8 文本文件或替换其全部内容。

```json
{
  "type": "object",
  "properties": {
    "file_path": {
      "type": "string",
      "description": "Path to write, resolved by the filesystem backend."
    },
    "content": {
      "type": "string",
      "description": "Full UTF-8 text content to write."
    }
  },
  "required": [
    "file_path",
    "content"
  ],
  "additionalProperties": false
}
```

来源： [`rsh/Modules/Official/fs/tool-fs/src/native.ts`](../../Modules/Official/fs/tool-fs/src/native.ts)

观测策略要求先成功读取文件，再编辑或覆盖。修改时会核对已观测的版本。Host 安装持久附件 Provider 后注册 `read_image`，调用时还会检查当前模型是否声明支持图片输入。

<a id="redsparkrsh-tool-fs-search"></a>

## `@redspark/rsh-tool-fs-search`

### `glob`

查找路径匹配 glob 模式的文件。只返回匹配的文件路径，绝不返回目录；包括隐藏文件和被忽略的文件，但排除 VCS 元数据目录。最多按修改时间顺序返回 100 条路径；如果结果更多，则改为返回从顶层条目中抽样的 100 条路径，说明已抽样，并报告完整排序列表的保存位置。该工具不枚举目录条目。

```json
{
  "type": "object",
  "properties": {
    "pattern": {
      "type": "string",
      "description": "Glob pattern to match file paths against (e.g. \"**/*.ts\", \"src/**/*.test.js\"). A pattern with no \"/\" matches the basename at any depth, so \"*\" and \"*.ts\" both search the whole tree; include a separator to anchor the depth."
    },
    "path": {
      "type": "string",
      "description": "Directory to search in. Defaults to the session workspace; a relative path resolves against it."
    }
  },
  "required": [
    "pattern"
  ],
  "additionalProperties": false
}
```

来源：[`rsh/Modules/Official/fs/tool-fs-search/src/native.ts`](../../Modules/Official/fs/tool-fs-search/src/native.ts)

### `grep`

使用 ripgrep 正则表达式搜索文件内容。返回带行号的匹配行，并按文件分组。前 250 条匹配会直接返回；结果达到上限时会报告完整匹配列表的保存位置。如需周边上下文，请对匹配的文件使用 read。

```json
{
  "type": "object",
  "properties": {
    "pattern": {
      "type": "string",
      "description": "Regular expression to search for (ripgrep syntax)."
    },
    "path": {
      "type": "string",
      "description": "File or directory to search. Defaults to the session workspace; a relative path resolves against it."
    },
    "include": {
      "type": "string",
      "description": "One glob filter for which files to search (e.g. \"*.ts\", \"*.{js,jsx}\"). Not a list; negation is not supported."
    }
  },
  "required": [
    "pattern"
  ],
  "additionalProperties": false
}
```

来源：[`rsh/Modules/Official/fs/tool-fs-search/src/native.ts`](../../Modules/Official/fs/tool-fs-search/src/native.ts)

glob 和 grep 通过所选的 subprocess Provider 启动随包提供的 ripgrep。结果超过上限时，可通过 spill 存储保存完整格式化列表。目录使用 `sampleOverCapGlobResults: true`。

<a id="redsparkrsh-tool-terminal"></a>

## `@redspark/rsh-tool-terminal`

### `terminal_close`

关闭一个持久终端，并等待其捕获且所有的进程树完全退出。

```json
{
  "type": "object",
  "required": [
    "sessionId"
  ],
  "additionalProperties": false,
  "properties": {
    "sessionId": {
      "type": "string"
    }
  }
}
```

来源：[`rsh/Modules/Official/terminal/tool-terminal/src/native.ts`](../../Modules/Official/terminal/tool-terminal/src/native.ts)

### `terminal_list`

列出当前 agent 所有的持久终端会话。

```json
{
  "type": "object",
  "properties": {},
  "additionalProperties": false
}
```

来源：[`rsh/Modules/Official/terminal/tool-terminal/src/native.ts`](../../Modules/Official/terminal/tool-terminal/src/native.ts)

### `terminal_open`

通过已注册的后端类型创建按所有者隔离的持久终端会话。需要在多次工具调用之间保留 shell 或 REPL 状态时，请使用此工具。

```json
{
  "type": "object",
  "required": [
    "type"
  ],
  "additionalProperties": false,
  "properties": {
    "type": {
      "type": "string",
      "enum": [
        "shell"
      ],
      "description": "Configured terminal backend type."
    },
    "cwd": {
      "type": "string",
      "description": "Absolute initial working directory."
    },
    "name": {
      "type": "string",
      "description": "Optional owner-local unique name."
    }
  }
}
```

来源：[`rsh/Modules/Official/terminal/tool-terminal/src/native.ts`](../../Modules/Official/terminal/tool-terminal/src/native.ts)

### `terminal_read`

从持久终端读取一页有界的保留输出，不发送输入。

```json
{
  "type": "object",
  "required": [
    "sessionId"
  ],
  "additionalProperties": false,
  "properties": {
    "sessionId": {
      "type": "string"
    },
    "offset": {
      "type": "integer"
    },
    "count": {
      "type": "integer"
    }
  }
}
```

来源：[`rsh/Modules/Official/terminal/tool-terminal/src/native.ts`](../../Modules/Official/terminal/tool-terminal/src/native.ts)

### `terminal_send`

向持久终端发送文本。默认会提交 Enter，并等待提示符、stdin 等待、输出静默、超时或会话退出。后台模式会返回供 job_output／job_kill 使用的 job id。

```json
{
  "type": "object",
  "required": [
    "sessionId",
    "text"
  ],
  "additionalProperties": false,
  "properties": {
    "sessionId": {
      "type": "string"
    },
    "text": {
      "type": "string"
    },
    "submit": {
      "type": "boolean"
    },
    "run_in_background": {
      "type": "boolean"
    }
  }
}
```

来源：[`rsh/Modules/Official/terminal/tool-terminal/src/native.ts`](../../Modules/Official/terminal/tool-terminal/src/native.ts)

### `terminal_signal`

向持久终端当前的前台进程组发送允许的信号。

```json
{
  "type": "object",
  "required": [
    "sessionId",
    "signal"
  ],
  "additionalProperties": false,
  "properties": {
    "sessionId": {
      "type": "string"
    },
    "signal": {
      "type": "string",
      "enum": [
        "SIGINT",
        "SIGTERM",
        "SIGKILL",
        "SIGTSTP",
        "SIGHUP"
      ]
    }
  }
}
```

来源：[`rsh/Modules/Official/terminal/tool-terminal/src/native.ts`](../../Modules/Official/terminal/tool-terminal/src/native.ts)

这 6 个终端工具需要选择启用，用于补充一次性 bash／文件系统工具。`terminal_send(run_in_background: true)` 会注册到 `ctx.jobs`；schema 不包含 TUI、具名按键序列、BEL、调整尺寸、自动启动和跨 agent 共享。

<a id="redsparkrsh-tool-goal"></a>

## `@redspark/rsh-tool-goal`

### `create_goal`

当当前直接人类请求是需要跨自主 Goal Round 持续推进的长期目标时，创建一个持久化的同会话完成目标。即使用户没有明确说「创建目标」，你也可以推断其意图。不要用于简单的单轮工作。执行时会拒绝非人类权限和 subagent 权限。

```json
{
  "type": "object",
  "properties": {
    "objective": {
      "type": "string",
      "description": "The direct human completion objective."
    },
    "max_goal_rounds": {
      "type": "number",
      "description": "Optional positive safe-integer automatic round cap."
    }
  },
  "required": [
    "objective"
  ],
  "additionalProperties": false
}
```

来源：[`rsh/Engine/goal/tool-goal/src/native.ts`](../../Engine/goal/tool-goal/src/native.ts)

### `get_goal`

读取当前的同会话目标，包括确切的 id／revision、目标、阶段、已完成的延续 Round 数、Round 上限、存在时的阻塞原因，以及是否已准备下一次延续。更新目标前请先调用此工具。

```json
{
  "type": "object",
  "properties": {},
  "additionalProperties": false
}
```

来源：[`rsh/Engine/goal/tool-goal/src/native.ts`](../../Engine/goal/tool-goal/src/native.ts)

### `update_goal`

更新精确的 Goal 版本。编辑、暂停和恢复要求人类直接发起的顶层轮次。完成和阻塞也接受当前的精确自主 Goal 轮次。阻塞要求先达到配置的最少轮数。

```json
{
  "type": "object",
  "properties": {
    "goal_id": {
      "type": "string"
    },
    "revision": {
      "type": "number"
    },
    "action": {
      "type": "string",
      "enum": [
        "edit",
        "pause",
        "resume",
        "complete",
        "blocked"
      ]
    },
    "objective": {
      "type": "string"
    },
    "max_goal_rounds": {
      "type": "number"
    },
    "blocked_reason": {
      "type": "string"
    }
  },
  "required": [
    "goal_id",
    "revision",
    "action"
  ],
  "additionalProperties": false
}
```

来源：[`rsh/Engine/goal/tool-goal/src/native.ts`](../../Engine/goal/tool-goal/src/native.ts)

create、edit、pause 和 resume 要求直接来自人类的根权限；complete 和 blocked 也接受确切的当前 Goal Round。blocked 的默认下限是 3 个获准的 Round。

<a id="redsparkrsh-task-scheduler"></a>

## `@redspark/rsh-task-scheduler`

### `task_schedule`

管理用户明确要求的持久定时工作。可创建 Agent 工作或持久 Goal，也可列出、暂停、恢复、删除或查看历史。Agent 与 Goal 使用独立的根 Session，沿用当前 Program 路由和权限。个人提醒直接追加到创建它的 Session，不调用模型。计划在重启后保留，错过的周期合并。暂停 Goal 会暂停续跑。暂停或删除 Agent 工作只阻止后续启动。中断的执行记录不会重放。Goal 只有在持久阶段完成且根 Session 结算后才算完成。恢复已停止的 Goal 需要直接的人类轮次。定时运行不能创建定时任务。

```json
{
  "type": "object",
  "properties": {
    "action": {
      "type": "string",
      "enum": [
        "create",
        "list",
        "pause",
        "resume",
        "delete",
        "history"
      ]
    },
    "kind": {
      "type": "string",
      "enum": [
        "goal",
        "scheduled"
      ]
    },
    "completion_criteria": {
      "type": "string"
    },
    "max_goal_rounds": {
      "type": "integer"
    },
    "id": {
      "type": "string"
    },
    "title": {
      "type": "string"
    },
    "prompt": {
      "type": "string"
    },
    "at": {
      "type": "string"
    },
    "after_seconds": {
      "type": "integer"
    },
    "end_at": {
      "type": "string"
    },
    "every_seconds": {
      "type": "integer"
    }
  },
  "required": [
    "action"
  ],
  "additionalProperties": false
}
```

来源：[`rsh/Modules/Official/automation/task-scheduler/src/native.ts`](../../Modules/Official/automation/task-scheduler/src/native.ts)

按需启用单次或固定周期任务。创建任务的 Session 拥有管理权限。

<a id="redsparkrsh-schedule"></a>

## `@redspark/rsh-schedule`

### `schedule_create`

在当前会话创建一条提醒。提供非空 `prompt`，并在以下选项中只选一个：正安全整数 `after_seconds`、带偏移量的严格日期时间或本地日期时间对象 `at`、至少为 300 的安全整数 `every_seconds`。固定间隔提醒始终与创建时点对齐，每条逾期规则只提交最新的一次。提醒只在当前会话交付。会话未运行时，逾期提醒等待会话恢复。

```json
{
  "type": "object",
  "properties": {
    "prompt": {
      "type": "string"
    },
    "after_seconds": {
      "type": "integer"
    },
    "at": {
      "oneOf": [
        {
          "type": "string"
        },
        {
          "type": "object",
          "properties": {
            "date": {
              "type": "string"
            },
            "time": {
              "type": "string"
            },
            "time_zone": {
              "type": "string"
            }
          },
          "required": [
            "date",
            "time",
            "time_zone"
          ],
          "additionalProperties": false
        }
      ]
    },
    "every_seconds": {
      "type": "integer"
    }
  },
  "required": [
    "prompt"
  ],
  "additionalProperties": false
}
```

来源： [`rsh/Engine/schedule/schedule/src/native.ts`](../../Engine/schedule/schedule/src/native.ts)

### `schedule_delete`

使用 `schedule_create` 或 `schedule_list` 返回的完整 ID 删除当前会话中的一条活动提醒。未知或已结束的 ID 返回 `deleted: false`。

```json
{
  "type": "object",
  "properties": {
    "id": {
      "type": "string"
    }
  },
  "required": [
    "id"
  ],
  "additionalProperties": false
}
```

来源： [`rsh/Engine/schedule/schedule/src/native.ts`](../../Engine/schedule/schedule/src/native.ts)

### `schedule_list`

按创建顺序列出当前会话中的全部活动提醒，包括完整 ID、UTC 目标时间、等待中或逾期状态，以及会话内交付方式。

```json
{
  "type": "object",
  "properties": {},
  "additionalProperties": false
}
```

来源： [`rsh/Engine/schedule/schedule/src/native.ts`](../../Engine/schedule/schedule/src/native.ts)

Native Host 将三个提醒工具附加到每个实际运行的根会话。管理操作通过会话写入器确认持久化。会话内交付支持相对延迟、显式绝对时间和有下限的固定间隔。

<a id="redsparkrsh-tool-lsp"></a>

## `@redspark/rsh-tool-lsp`

### `lsp`

查询语言服务器，以精确导航代码。operation 可取 goToDefinition、findReferences、goToImplementation 或 hover。line 和 character 是从 1 开始的 UTF-16 光标坐标。findReferences 包含声明。

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "operation": {
      "type": "string",
      "enum": [
        "goToDefinition",
        "findReferences",
        "goToImplementation",
        "hover"
      ],
      "description": "goToDefinition, findReferences, goToImplementation, or hover."
    },
    "file_path": {
      "type": "string",
      "description": "The source file to query, relative to the workspace or absolute."
    },
    "line": {
      "type": "integer",
      "description": "One-based line of the cursor."
    },
    "character": {
      "type": "integer",
      "description": "One-based UTF-16 column of the cursor."
    }
  },
  "required": [
    "operation",
    "file_path",
    "line",
    "character"
  ]
}
```

来源：[`rsh/Modules/Official/lsp/tool-lsp/src/native.ts`](../../Modules/Official/lsp/tool-lsp/src/native.ts)

四种导航操作共用同一套 schema。没有 Provider 匹配文件时，查询会报告 LSP_UNAVAILABLE。

<a id="redsparkrsh-tool-ralph"></a>

## `@redspark/rsh-tool-ralph`

### `ralph`

围绕一个不可变目标运行使用全新 agent 的前台 Ralph 循环。仅当直接人类明确要求 Ralph 或使用全新 agent 迭代时使用。每个 Round 都会启动一个全新子级，该子级看不到父级对话或先前子会话；共享工作区充当长期记忆，Round 之间只传递有界的结构化报告。当工作进程报告完成、报告具体阻塞项或达到 Round 上限时，调用返回。普通的长期同会话工作应使用 goal 工具。

```json
{
  "type": "object",
  "properties": {
    "objective": {
      "type": "string",
      "description": "The immutable completion objective for every fresh Ralph round."
    },
    "maxRounds": {
      "type": "integer",
      "description": "Optional positive safe-integer round cap, bounded by the deployment ceiling."
    }
  },
  "required": [
    "objective"
  ],
  "additionalProperties": false
}
```

来源：[`rsh/Engine/workflow/tool-ralph/src/native.ts`](../../Engine/workflow/tool-ralph/src/native.ts)

固定的前台工作流会在每个 Round 启动一个全新的结构化子级；模型只能选择不可变目标和可选的 Round 上限。

<a id="redsparkrsh-tool-skill"></a>

## `@redspark/rsh-tool-skill`

### `skill`

加载可用 skill（技能）的完整说明。在执行点名某项 skill 或与其明确匹配的任务前，请使用会话 skill 目录中的确切名称调用此工具。

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "name"
  ],
  "properties": {
    "name": {
      "type": "string",
      "description": "The exact skill name from the available skills list."
    }
  }
}
```

来源：[`rsh/Modules/Official/skill/tool-skill/src/native.ts`](../../Modules/Official/skill/tool-skill/src/native.ts)

<a id="redsparkrsh-tool-session-query"></a>

## `@redspark/rsh-tool-session-query`

### `session_event_read`

从一个已获授权的会话中读取一个完整且未删节的事件，以及可选的相邻原始事件概述。

```json
{
  "type": "object",
  "properties": {
    "session_id": {
      "type": "string",
      "description": "Target session id. Omit for the current session."
    },
    "seq": {
      "type": "integer",
      "description": "Target event sequence number."
    },
    "before": {
      "type": "integer",
      "description": "Number of preceding raw events to summarize. Omit for none."
    },
    "after": {
      "type": "integer",
      "description": "Number of following raw events to summarize. Omit for none."
    }
  },
  "required": [
    "seq"
  ],
  "additionalProperties": false
}
```

来源：[`rsh/Engine/session-query/tool-session-query/src/native.ts`](../../Engine/session-query/tool-session-query/src/native.ts)

### `session_event_search`

在一个已获授权的会话中搜索先前事件；如果搜索当前会话，则排除执行此次调用的步骤。

```json
{
  "type": "object",
  "properties": {
    "session_id": {
      "type": "string",
      "description": "Target session id. Omit for the current session."
    },
    "query": {
      "type": "string",
      "description": "Literal full-text query over the target session."
    },
    "seq_from": {
      "type": "integer",
      "description": "Inclusive event sequence lower bound."
    },
    "seq_to": {
      "type": "integer",
      "description": "Inclusive event sequence upper bound."
    },
    "time_from": {
      "type": "string",
      "description": "Inclusive timezone-qualified ISO 8601 event-time lower bound."
    },
    "time_to": {
      "type": "string",
      "description": "Inclusive timezone-qualified ISO 8601 event-time upper bound."
    },
    "event_types": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "Event types to include."
    },
    "surfaces": {
      "type": "array",
      "items": {
        "type": "string",
        "enum": [
          "current",
          "shadowed",
          "log-only"
        ]
      },
      "description": "Event surfaces to include."
    }
  },
  "required": [
    "query"
  ],
  "additionalProperties": false
}
```

来源：[`rsh/Engine/session-query/tool-session-query/src/native.ts`](../../Engine/session-query/tool-session-query/src/native.ts)

### `session_event_trace`

读取已获授权会话中某个事件的所有直接替换关系，以及该事件与其引用的来源事件之间的关系。

```json
{
  "type": "object",
  "properties": {
    "session_id": {
      "type": "string",
      "description": "Target session id. Omit for the current session."
    },
    "seq": {
      "type": "integer",
      "description": "Target event sequence number."
    }
  },
  "required": [
    "seq"
  ],
  "additionalProperties": false
}
```

来源：[`rsh/Engine/session-query/tool-session-query/src/native.ts`](../../Engine/session-query/tool-session-query/src/native.ts)

### `session_search`

搜索调用方工作区中的先前会话，并从每个会话返回匹配度最高的事件。

```json
{
  "type": "object",
  "properties": {
    "query": {
      "type": "string",
      "description": "Literal full-text query over prior session history."
    },
    "session_ids": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "Optional session ids to include."
    },
    "created_at_from": {
      "type": "string",
      "description": "Inclusive timezone-qualified ISO 8601 creation-time lower bound."
    },
    "created_at_to": {
      "type": "string",
      "description": "Inclusive timezone-qualified ISO 8601 creation-time upper bound."
    },
    "parent_session_ids": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "Optional direct parent session ids."
    },
    "include_root_sessions": {
      "type": "boolean",
      "description": "Include sessions with no parent in the parent filter."
    },
    "availability": {
      "type": "array",
      "items": {
        "type": "string",
        "enum": [
          "live",
          "persisted"
        ]
      },
      "description": "Require at least one selected source availability."
    },
    "event_seq_from": {
      "type": "integer",
      "description": "Inclusive event sequence lower bound."
    },
    "event_seq_to": {
      "type": "integer",
      "description": "Inclusive event sequence upper bound."
    },
    "event_time_from": {
      "type": "string",
      "description": "Inclusive timezone-qualified ISO 8601 event-time lower bound."
    },
    "event_time_to": {
      "type": "string",
      "description": "Inclusive timezone-qualified ISO 8601 event-time upper bound."
    },
    "event_types": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "Event types to include."
    },
    "event_surfaces": {
      "type": "array",
      "items": {
        "type": "string",
        "enum": [
          "current",
          "shadowed",
          "log-only"
        ]
      },
      "description": "Event surfaces to include."
    }
  },
  "required": [
    "query"
  ],
  "additionalProperties": false
}
```

来源：[`rsh/Engine/session-query/tool-session-query/src/native.ts`](../../Engine/session-query/tool-session-query/src/native.ts)

### `session_trace`

读取围绕一个会话的已授权会话谱系，包括完整可见的祖先和后代关系。

```json
{
  "type": "object",
  "properties": {
    "session_id": {
      "type": "string",
      "description": "Target session id. Omit for the current session."
    }
  },
  "additionalProperties": false
}
```

来源：[`rsh/Engine/session-query/tool-session-query/src/native.ts`](../../Engine/session-query/tool-session-query/src/native.ts)

这 5 个只读工具会隐藏提供方游标，并根据不可变的调用 agent 会话为每个结果授权。该包需要选择启用；需要强制截止时间或限制行内输出的组合还会挂载通用超时或 spill 策略。

<a id="redsparkrsh-tool-subagent"></a>

## `@redspark/rsh-tool-subagent`

### `subagent`

把一项任务委派给不继承当前对话的全新子 agent。默认启动可继续对话的子 agent，初始输入接受后返回。通过 `send_message` 跟进，或通过 `interrupt_agent` 中断当前工作。设置 `run_in_background: false` 时等待一次性结果。

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "description",
    "prompt"
  ],
  "properties": {
    "description": {
      "type": "string"
    },
    "prompt": {
      "type": "string"
    },
    "run_in_background": {
      "type": "boolean"
    }
  }
}
```

来源：[`rsh/Engine/subagent/tool-subagent/src/native.ts`](../../Engine/subagent/tool-subagent/src/native.ts)

### `subagent_fork`

将任务委派给继承本对话已完成轮次的子 agent。该调用等待最终结果与清理完成。

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "description",
    "prompt"
  ],
  "properties": {
    "description": {
      "type": "string"
    },
    "prompt": {
      "type": "string",
      "description": "The task for the subagent. It already sees this conversation's completed turns, so build on them freely and state only what is new."
    }
  }
}
```

来源：[`rsh/Engine/subagent/tool-subagent/src/native.ts`](../../Engine/subagent/tool-subagent/src/native.ts)

按部署选择委派名称。`subagent_fork` 用已完成轮次作为种子并执行一次。`allowedModels` 启用模型选择子任务路由。

<a id="redsparkrsh-tool-subagent-control"></a>

## `@redspark/rsh-tool-subagent-control`

### `interrupt_agent`

中断可控制子 agent 当前的工作。

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "agent_id"
  ],
  "properties": {
    "agent_id": {
      "type": "string"
    }
  }
}
```

来源：[`rsh/Engine/subagent/tool-subagent-control/src/native.ts`](../../Engine/subagent/tool-subagent-control/src/native.ts)

### `send_message`

向获准控制的直接子 agent 发送一条后续消息。

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "agent_id",
    "message"
  ],
  "properties": {
    "agent_id": {
      "type": "string"
    },
    "message": {
      "type": "string"
    }
  }
}
```

来源：[`rsh/Engine/subagent/tool-subagent-control/src/native.ts`](../../Engine/subagent/tool-subagent-control/src/native.ts)

<a id="redsparkrsh-native-tool-subagent-list-agents"></a>

## `@redspark/rsh-native-tool-subagent-list-agents`

### `list_agents`

列出可继续对话的子 agent，包括持久 ID、标签和状态。可以只读查看直接子级或后代树。读取失败的条目附带诊断。

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "scope": {
      "type": "string",
      "enum": [
        "children",
        "descendants"
      ],
      "description": "children (default) or the complete descendant tree."
    }
  }
}
```

来源：[`rsh/Engine/subagent/native-tool-subagent-list-agents/src/index.ts`](../../Engine/subagent/native-tool-subagent-list-agents/src/index.ts)

<a id="redsparkrsh-native-tool-jobs"></a>

## `@redspark/rsh-native-tool-jobs`

### `job_kill`

请求取消当前 Agent 拥有的一项后台任务。

```json
{
  "type": "object",
  "properties": {
    "job_id": {
      "type": "string"
    },
    "reason": {
      "type": "string"
    }
  },
  "required": [
    "job_id"
  ],
  "additionalProperties": false
}
```

来源：[`rsh/Engine/jobs/native-tool-jobs/src/index.ts`](../../Engine/jobs/native-tool-jobs/src/index.ts)

### `job_list`

列出当前 Agent 拥有的后台任务。

```json
{
  "type": "object",
  "properties": {},
  "additionalProperties": false
}
```

来源：[`rsh/Engine/jobs/native-tool-jobs/src/index.ts`](../../Engine/jobs/native-tool-jobs/src/index.ts)

### `job_output`

读取保留的实时或最终后台任务输出与状态，并可等待完成。

```json
{
  "type": "object",
  "properties": {
    "job_id": {
      "type": "string"
    },
    "wait": {
      "type": "boolean"
    },
    "timeout_ms": {
      "type": "number"
    }
  },
  "required": [
    "job_id"
  ],
  "additionalProperties": false
}
```

来源：[`rsh/Engine/jobs/native-tool-jobs/src/index.ts`](../../Engine/jobs/native-tool-jobs/src/index.ts)

读取、列出并请求取消当前 Agent 所拥有的后台任务。控制工具与 Shell、终端和 Subagent 生产方使用同一 Native 任务注册表。

<a id="redsparkrsh-experimental-tool-agent-team"></a>

## `@redspark/rsh-experimental-tool-agent-team`

### `interrupt_agent`

中断一名 teammate 的当前 turn，同时保留其待处理 inbox。仅 Team Lead 可用。

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "target"
  ],
  "properties": {
    "target": {
      "type": "string",
      "description": "Teammate name."
    }
  }
}
```

来源：[`rsh/Modules/Community/experimental/tool-agent-team/src/index.ts`](../../Modules/Community/experimental/tool-agent-team/src/index.ts)

### `list_agents`

列出 Lead 与所有持久 teammate，以及各自当前的运行时状态。

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {}
}
```

来源：[`rsh/Modules/Community/experimental/tool-agent-team/src/index.ts`](../../Modules/Community/experimental/tool-agent-team/src/index.ts)

### `send_message`

向另一名 Team member 发送一条持久消息。running target 会在最近的步骤边界收到消息；idle target 会启动一个 turn；inactive teammate 会冷恢复。

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "target",
    "message"
  ],
  "properties": {
    "target": {
      "type": "string",
      "description": "Team member name, or lead."
    },
    "message": {
      "type": "string",
      "description": "Self-contained message for the target."
    }
  }
}
```

来源：[`rsh/Modules/Community/experimental/tool-agent-team/src/index.ts`](../../Modules/Community/experimental/tool-agent-team/src/index.ts)

### `spawn_teammate`

创建一名具名、持久的 teammate。只有 Team Lead 可以调用此工具。

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "name",
    "description",
    "prompt"
  ],
  "properties": {
    "name": {
      "type": "string",
      "description": "Unique lower-kebab-case teammate name."
    },
    "description": {
      "type": "string",
      "description": "Short description of the delegated responsibility."
    },
    "prompt": {
      "type": "string",
      "description": "Complete initial task for the teammate."
    },
    "context": {
      "type": "string",
      "enum": [
        "fresh",
        "fork"
      ],
      "description": "fresh starts without Lead history; fork inherits completed Lead turns. Defaults to fresh."
    }
  }
}
```

来源：[`rsh/Modules/Community/experimental/tool-agent-team/src/index.ts`](../../Modules/Community/experimental/tool-agent-team/src/index.ts)

### `team_task_create`

在共享 Team 任务板上创建一个无 owner 的 pending task。

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "subject",
    "description"
  ],
  "properties": {
    "subject": {
      "type": "string",
      "description": "Concise task title."
    },
    "description": {
      "type": "string",
      "description": "Complete task details and acceptance criteria."
    },
    "blocked_by": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "Task ids that must complete first."
    },
    "write_scopes": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "Advisory workspace-relative file or directory prefixes this task expects to modify."
    }
  }
}
```

来源：[`rsh/Modules/Community/experimental/tool-agent-team/src/index.ts`](../../Modules/Community/experimental/tool-agent-team/src/index.ts)

### `team_task_get`

在修改或执行共享任务前，读取其完整的最新值。

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "task_id"
  ],
  "properties": {
    "task_id": {
      "type": "string",
      "description": "Shared task id."
    }
  }
}
```

来源：[`rsh/Modules/Community/experimental/tool-agent-team/src/index.ts`](../../Modules/Community/experimental/tool-agent-team/src/index.ts)

### `team_task_list`

列出共享任务，包括 readiness、owner、revision、blocker 与 write-scope warning。

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "status": {
      "type": "string",
      "enum": [
        "pending",
        "in_progress",
        "completed"
      ],
      "description": "Optional exact status filter."
    },
    "owner": {
      "type": "string",
      "description": "Optional member-name filter; use unowned for tasks without an owner."
    },
    "ready": {
      "type": "boolean",
      "description": "Optional readiness filter."
    },
    "cursor": {
      "type": "integer",
      "description": "Zero-based result offset. Defaults to 0."
    },
    "limit": {
      "type": "integer",
      "description": "Number of rows, 1 through 100. Defaults to 50."
    }
  }
}
```

来源：[`rsh/Modules/Community/experimental/tool-agent-team/src/index.ts`](../../Modules/Community/experimental/tool-agent-team/src/index.ts)

### `team_task_update`

使用 team_task_get 或 team_task_list 返回的最新 revision，对共享任务操作执行 compare-and-set。

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "task_id",
    "expected_revision",
    "action"
  ],
  "properties": {
    "task_id": {
      "type": "string",
      "description": "Shared task id."
    },
    "expected_revision": {
      "type": "integer",
      "description": "Current task revision used as the CAS precondition."
    },
    "action": {
      "type": "string",
      "enum": [
        "claim",
        "release",
        "edit",
        "set_dependencies",
        "complete",
        "reopen",
        "reassign",
        "delete"
      ],
      "description": "Task transition to apply."
    },
    "subject": {
      "type": "string",
      "description": "Replacement title for edit."
    },
    "description": {
      "type": "string",
      "description": "Replacement details for edit."
    },
    "blocked_by": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "Complete blocker list for set_dependencies."
    },
    "write_scopes": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "Replacement advisory write scopes for edit."
    },
    "owner": {
      "type": "string",
      "description": "Member name for Lead-only reassign; omit to unassign."
    }
  }
}
```

来源：[`rsh/Modules/Community/experimental/tool-agent-team/src/index.ts`](../../Modules/Community/experimental/tool-agent-team/src/index.ts)

### `wait_agent`

等待本次调用开始后下一次 teammate 状态、mailbox 或共享任务变更。它绝不会唤醒 inactive member；若没有其他 member 正在 running 或 provisioning，则立即返回 noProgress。唤醒或超时后应重新列出状态，而不是轮询。

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "timeout_ms": {
      "type": "integer",
      "description": "Wait duration in milliseconds, from 10000 through 3600000. Defaults to 30000."
    }
  }
}
```

来源：[`rsh/Modules/Community/experimental/tool-agent-team/src/index.ts`](../../Modules/Community/experimental/tool-agent-team/src/index.ts)

这 10 个工具限定于隐式 Team Lead 与持久 teammate 作用域。随产品发布的 dsh-base bundle 默认禁用该包；文档中的 Agent Teams profile patch 会启用它，并禁用旧 continuable child 的同名控制工具。


<a id="redsparkrsh-tool-todo"></a>

## `@redspark/rsh-tool-todo`

### `todo_write`

记录并更新当前工作的结构化任务列表。每次调用都要发送**完整列表**，它会**替换**之前的列表，不支持局部更新或逐项编辑。请用它规划多步骤工作并展示进度：开始前为每个具体步骤添加一项 todo。将当前正在处理的每项 todo 标记为 `in_progress`；确实并行运行时（例如并发 subagent 或后台命令）可同时标记多项，顺序工作则标记 1 项。只要工作尚未完成，就应至少有一项任务为 `in_progress`。某项 todo 完成后立即标记为 `completed`，不要批量标记完成；只有全部工作完成后，才可以没有 `in_progress` 项。简单的单步骤任务无需使用列表。状态：`pending`（未开始）、`in_progress`（正在处理）、`completed`（已完成）。

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "todos"
  ],
  "properties": {
    "todos": {
      "type": "array",
      "description": "The COMPLETE task list, replacing any previous list.",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "content",
          "status"
        ],
        "properties": {
          "content": {
            "type": "string",
            "description": "What the task is — a short imperative line."
          },
          "status": {
            "type": "string",
            "enum": [
              "pending",
              "in_progress",
              "completed"
            ],
            "description": "pending (not started) | in_progress (now) | completed (done)."
          }
        }
      }
    }
  }
}
```

来源：[`rsh/Modules/Official/todo/tool-todo/src/native.ts`](../../Modules/Official/todo/tool-todo/src/native.ts)

todo_write 是会话所有的状态；UI 将最新的 todo/write 事件渲染为检查清单。`allowParallelInProgress` 是没有默认值的必填项，因此本目录明确选择 `true`，对应描述允许同时存在多个 `in_progress` 项。选择 `false` 的部署会获得同一工具，但描述会要求只能有 1 个活动任务。

<a id="redsparkrsh-tool-workflow"></a>

## `@redspark/rsh-tool-workflow`

### `workflow`

运行支持顶层 `await` 的前台 JavaScript 工作流并返回 JSON。脚本可以调用 `agent(prompt, {schema?, label?, phase?, provider?, model?})`、`parallel(thunks)`、`pipeline(items, ...stages)`、`phase(title)` 和 `log(message)`，并可读取 `args`。子任务失败时返回 `null`。无效参数、未知选项、不受支持的 schema 或超出限制会终止运行。脚本环境不提供文件系统、网络、计时器或 Node API。worker 隔离用于控制执行，不能充当安全沙箱。

```json
{
  "type": "object",
  "properties": {
    "script": {
      "type": "string"
    },
    "meta": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string"
        },
        "description": {
          "type": "string"
        },
        "whenToUse": {
          "type": "string"
        },
        "phases": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "title": {
                "type": "string"
              },
              "detail": {
                "type": "string"
              },
              "provider": {
                "type": "string"
              },
              "model": {
                "type": "string"
              }
            },
            "required": [
              "title"
            ],
            "additionalProperties": false
          }
        }
      },
      "required": [
        "name",
        "description"
      ],
      "additionalProperties": false
    },
    "args": {
      "type": "object",
      "additionalProperties": true
    }
  },
  "required": [
    "script",
    "meta"
  ],
  "additionalProperties": false
}
```

来源：[`rsh/Engine/workflow/tool-workflow/src/native.ts`](../../Engine/workflow/tool-workflow/src/native.ts)

<a id="redsparkrsh-tool-web"></a>

## `@redspark/rsh-tool-web`

### `web_fetch`

获取指定 HTTP(S) URL 的内容，并将其解码为文本后返回。

```json
{
  "type": "object",
  "properties": {
    "url": {
      "type": "string",
      "description": "The HTTP(S) URL to fetch."
    }
  },
  "required": [
    "url"
  ]
}
```

来源：[`rsh/Modules/Official/web/tool-web/src/native.ts`](../../Modules/Official/web/tool-web/src/native.ts)

### `web_search`

在 Web 上搜索最新信息。在必填的 `queries` 数组中提供 1–4 个查询。返回可选的摘要答案和来源 URL 列表。

```json
{
  "type": "object",
  "properties": {
    "queries": {
      "type": "array",
      "description": "Required search queries; accepts 1–4 items and merges their results.",
      "items": {
        "type": "string"
      }
    }
  },
  "required": [
    "queries"
  ]
}
```

来源：[`rsh/Modules/Official/web/tool-web/src/native.ts`](../../Modules/Official/web/tool-web/src/native.ts)

Web 服务选择搜索和抓取提供方。切换后端时，模型看到的工具 schema 一致。
