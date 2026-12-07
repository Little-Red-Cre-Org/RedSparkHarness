<!-- 英文源文件由 rsh/Scripts/gen/gen-doc-graphs.ts 生成；本中文文件是通过双语配对维护的经评审对侧。
     更新时先运行 `pnpm run gen-doc-graphs` 更新英文，再更新本文件并运行 `pnpm run verify-translation-pairing --write rsh/Docs/capability-seams.md` 重新记录配对。 -->

# 能力 Seams 与核心服务

[English](capability-seams.md) | 中文

服务可以是核心主干服务、可替换的能力 seam，也可以是组合包／组合点。下图展示了拥有服务声明的包、已知实现包，以及直接消费该服务的包。

```mermaid
flowchart LR
  pkg_task_scheduler["task-scheduler"]
  svc_taskScheduler["taskScheduler<br/>Persistent task management service"]
  pkg_attachment["attachment"]
  svc_attachments["attachments<br/>Durable binary attachment storage"]
  pkg_attachment_local["attachment-local"]
  pkg_tool_fs["tool-fs"]
  pkg_llm_pi_ai["llm-pi-ai"]
  pkg_llm_deepseek["llm-deepseek"]
  pkg_native_model_execution["native-model-execution"]
  svc_model["model<br/>Selected model stream"]
  pkg_native_headless["native-headless"]
  pkg_native_web_host["native-web-host"]
  pkg_native_subagent["native-subagent"]
  pkg_deepseek_llm_api_extensions["deepseek-llm-api-extensions"]
  svc_deepseekLlmApiExtensions["deepseekLlmApiExtensions<br/>Official DeepSeek request extensions"]
  pkg_session_log_deepseek["session-log-deepseek"]
  pkg_plugin_package_inventory_deepseek["plugin-package-inventory-deepseek"]
  pkg_token_meter["token-meter"]
  svc_tokenMeter["tokenMeter<br/>Replay token measurement"]
  pkg_compaction_basic["compaction-basic"]
  pkg_compaction_tool_result_pruner["compaction-tool-result-pruner"]
  svc_toolResultPruner["toolResultPruner<br/>Model-free tool-result pruning"]
  pkg_settings["settings"]
  svc_settings["settings<br/>User-settings seam"]
  pkg_settings_file["settings-file"]
  pkg_native_web_session_controller["native-web-session-controller"]
  pkg_credentials["credentials"]
  svc_credentials["credentials<br/>Credential seam"]
  pkg_credentials_local["credentials-local"]
  pkg_authorization["authorization"]
  svc_authorization["authorization<br/>Authorization flow registry"]
  pkg_session_telemetry["session-telemetry"]
  svc_sessionTelemetry["sessionTelemetry<br/>Session telemetry seam"]
  pkg_session_telemetry_otel["session-telemetry-otel"]
  pkg_storage["storage"]
  svc_storage["storage<br/>Non-session storage hub"]
  pkg_storage_json["storage-json"]
  pkg_storage_domain["storage-domain"]
  svc_storageDomain["storageDomain<br/>Domain data facility"]
  pkg_workspace["workspace"]
  pkg_message_feedback["message-feedback"]
  svc_messageFeedback["messageFeedback<br/>Lifecycle-bound message feedback"]
  pkg_command_feedback["command-feedback"]
  svc_sessionFeedback["sessionFeedback<br/>Session-level feedback recorder"]
  svc_workspaceRegistry["workspaceRegistry<br/>Workspace entity registry"]
  pkg_session_query["session-query"]
  svc_sessionQuery["sessionQuery<br/>Session reads, traces, filters, and search"]
  pkg_session_query_sqlite["session-query-sqlite"]
  pkg_session_reference["session-reference"]
  pkg_tool_session_query["tool-session-query"]
  pkg_file_reference["file-reference"]
  svc_fileReferences["fileReferences<br/>File reference discovery"]
  pkg_native_file_reference_local["native-file-reference-local"]
  svc_sessionReference["sessionReference<br/>Cross-session snapshot preparation"]
  pkg_session_title["session-title"]
  svc_sessionTitles["sessionTitles<br/>Log-backed session titles"]
  pkg_session_title_first_prompt_llm["session-title-first-prompt-llm"]
  pkg_user_questions["user-questions"]
  svc_userQuestions["userQuestions<br/>Human question/answer seam"]
  pkg_tool_ask_user["tool-ask-user"]
  pkg_plan_mode["plan-mode"]
  svc_planMode["planMode<br/>Plan collaboration state"]
  pkg_agent_presets["agent-presets"]
  svc_agentPresets["agentPresets<br/>Per-session agent composition"]
  pkg_commands["commands"]
  svc_commands["commands<br/>Human command registry"]
  pkg_session_projection_cache["session-projection-cache"]
  svc_sessionProjectionCache["sessionProjectionCache<br/>Persisted projection cache"]
  pkg_subagent["subagent"]
  pkg_skill["skill"]
  svc_skills["skills<br/>Skill provider registry"]
  pkg_skill_badge["skill-badge"]
  pkg_skill_filesystem["skill-filesystem"]
  pkg_tool_skill["tool-skill"]
  pkg_goal["goal"]
  svc_goals["goals<br/>Same-session goal domain"]
  pkg_subprocess["subprocess"]
  svc_subprocess["subprocess<br/>Subprocess seam"]
  pkg_subprocess_local["subprocess-local"]
  pkg_subprocess_e2b["subprocess-e2b"]
  pkg_bash_local["bash-local"]
  pkg_bash_sandbox["bash-sandbox"]
  pkg_terminal_bash["terminal-bash"]
  pkg_lsp_stdio["lsp-stdio"]
  pkg_acp_child["acp-child"]
  pkg_codex_app_server["codex-app-server"]
  pkg_subagent_claude_code["subagent-claude-code"]
  pkg_shell["shell"]
  svc_shell["shell<br/>Bash executor seam"]
  pkg_pwsh_local["pwsh-local"]
  pkg_pwsh_sandbox["pwsh-sandbox"]
  pkg_tool_bash["tool-bash"]
  pkg_tool_pwsh["tool-pwsh"]
  pkg_shell_env["shell-env"]
  svc_shellEnv["shellEnv<br/>Managed bash environment registry"]
  pkg_terminal["terminal"]
  svc_terminals["terminals<br/>Persistent PTY session registry"]
  pkg_tool_terminal["tool-terminal"]
  pkg_tool_bash_persistent["tool-bash-persistent"]
  pkg_tool_pwsh_persistent["tool-pwsh-persistent"]
  pkg_sandbox["sandbox"]
  svc_sandbox["sandbox<br/>Process-sandbox seam"]
  pkg_sandbox_local["sandbox-local"]
  pkg_native_sandbox_policy["native-sandbox-policy"]
  svc_sandboxPolicy["sandboxPolicy<br/>Sandbox policy home"]
  pkg_fs_sandbox["fs-sandbox"]
  pkg_approval_definition["approval-definition"]
  svc_approval["approval<br/>Approval seam"]
  pkg_native_approval["native-approval"]
  pkg_native_tools["native-tools"]
  pkg_permission_presets["permission-presets"]
  svc_permissionPresets["permissionPresets<br/>Permission presets"]
  pkg_code_runtime_definition["code-runtime-definition"]
  svc_codeRuntime["codeRuntime<br/>Code-execution seam"]
  pkg_native_code_runtime["native-code-runtime"]
  pkg_experimental_code_runtime_python["experimental-code-runtime-python"]
  pkg_tools["tools"]
  pkg_fs["fs"]
  svc_fs["fs<br/>Filesystem provider seam"]
  pkg_fs_local["fs-local"]
  pkg_fs_e2b["fs-e2b"]
  pkg_fs_observation_policy["fs-observation-policy"]
  pkg_compaction["compaction"]
  svc_compaction["compaction<br/>Compaction seam"]
  pkg_command_compact["command-compact"]
  svc_subagents["subagents<br/>Subagent provider and continuation service"]
  pkg_sdk_child["sdk-child"]
  pkg_tool_subagent["tool-subagent"]
  pkg_tool_subagent_control["tool-subagent-control"]
  pkg_tool_ralph["tool-ralph"]
  pkg_native_jobs["native-jobs"]
  svc_jobs["jobs<br/>Background job registry"]
  pkg_native_tool_jobs["native-tool-jobs"]
  pkg_web["web"]
  svc_web["web<br/>Web access provider registry"]
  pkg_web_search_exa["web-search-exa"]
  pkg_web_search_perplexity["web-search-perplexity"]
  pkg_web_search_deepseek["web-search-deepseek"]
  pkg_web_fetch_http["web-fetch-http"]
  pkg_tool_web["tool-web"]
  pkg_spill["spill"]
  svc_spillStore["spillStore<br/>Spill storage seam"]
  pkg_spill_local["spill-local"]
  pkg_spill_policy["spill-policy"]
  pkg_workflow["workflow"]
  svc_workflow["workflow<br/>Workflow script engine"]
  pkg_workflow_worker_thread["workflow-worker-thread"]
  pkg_tool_workflow["tool-workflow"]
  pkg_webhook["webhook"]
  svc_webhookRules["webhookRules<br/>Webhook rule runtime"]
  pkg_webhook_github["webhook-github"]
  pkg_lsp["lsp"]
  svc_lsp["lsp<br/>Language-server navigation seam"]
  pkg_tool_lsp["tool-lsp"]
  pkg_invariants["invariants"]
  svc_invariants["invariants<br/>Package invariant registry"]
  pkg_session_persistence_jsonl["session-persistence-jsonl"]
  svc_sessionPersistence["sessionPersistence<br/>Durable Session persistence"]
  pkg_session_projection["session-projection"]
  svc_sessionProjections["sessionProjections<br/>Session projections"]
  pkg_native_prompt["native-prompt"]
  svc_promptSections["promptSections<br/>Prompt contributions"]
  svc_tools["tools<br/>Tool contributions"]
  pkg_native_agent["native-agent"]
  svc_agents["agents<br/>Active Agent registry"]
  pkg_native_session_execution["native-session-execution"]
  svc_activeSessions["activeSessions<br/>Exact Session ownership"]
  svc_rootExecution["rootExecution<br/>Root Session executor"]
  pkg_acp_child --> svc_subagents
  pkg_agent_presets --> svc_agentPresets
  pkg_approval_definition --> svc_approval
  pkg_attachment --> svc_attachments
  pkg_attachment_local --> svc_attachments
  pkg_authorization --> svc_authorization
  pkg_bash_local --> svc_shell
  pkg_bash_sandbox --> svc_shell
  pkg_code_runtime_definition --> svc_codeRuntime
  pkg_codex_app_server --> svc_subagents
  pkg_command_feedback --> svc_sessionFeedback
  pkg_commands --> svc_commands
  pkg_compaction --> svc_compaction
  pkg_compaction_basic --> svc_compaction
  pkg_compaction_tool_result_pruner --> svc_toolResultPruner
  pkg_credentials --> svc_credentials
  pkg_credentials_local --> svc_credentials
  pkg_deepseek_llm_api_extensions --> svc_deepseekLlmApiExtensions
  pkg_experimental_code_runtime_python --> svc_codeRuntime
  pkg_file_reference --> svc_fileReferences
  pkg_fs --> svc_fs
  pkg_fs_e2b --> svc_fs
  pkg_fs_local --> svc_fs
  pkg_fs_sandbox --> svc_fs
  pkg_goal --> svc_goals
  pkg_invariants --> svc_invariants
  pkg_llm_deepseek --> svc_model
  pkg_llm_pi_ai --> svc_model
  pkg_lsp --> svc_lsp
  pkg_lsp_stdio --> svc_lsp
  pkg_message_feedback --> svc_messageFeedback
  pkg_native_agent --> svc_agents
  pkg_native_approval --> svc_approval
  pkg_native_code_runtime --> svc_codeRuntime
  pkg_native_file_reference_local --> svc_fileReferences
  pkg_native_headless --> svc_rootExecution
  pkg_native_jobs --> svc_jobs
  pkg_native_model_execution --> svc_model
  pkg_native_prompt --> svc_promptSections
  pkg_native_sandbox_policy --> svc_sandboxPolicy
  pkg_native_session_execution --> svc_activeSessions
  pkg_native_subagent --> svc_subagents
  pkg_native_tools --> svc_tools
  pkg_permission_presets --> svc_permissionPresets
  pkg_plan_mode --> svc_planMode
  pkg_plugin_package_inventory_deepseek --> svc_deepseekLlmApiExtensions
  pkg_pwsh_local --> svc_shell
  pkg_pwsh_sandbox --> svc_shell
  pkg_sandbox --> svc_sandbox
  pkg_sandbox_local --> svc_sandbox
  pkg_sdk_child --> svc_subagents
  pkg_session_log_deepseek --> svc_deepseekLlmApiExtensions
  pkg_session_persistence_jsonl --> svc_sessionPersistence
  pkg_session_projection --> svc_sessionProjections
  pkg_session_projection_cache --> svc_sessionProjectionCache
  pkg_session_query --> svc_sessionQuery
  pkg_session_query_sqlite --> svc_sessionQuery
  pkg_session_reference --> svc_sessionReference
  pkg_session_telemetry --> svc_sessionTelemetry
  pkg_session_telemetry_otel --> svc_sessionTelemetry
  pkg_session_title --> svc_sessionTitles
  pkg_session_title_first_prompt_llm --> svc_sessionTitles
  pkg_settings --> svc_settings
  pkg_settings_file --> svc_settings
  pkg_shell --> svc_shell
  pkg_shell_env --> svc_shellEnv
  pkg_skill --> svc_skills
  pkg_skill_badge --> svc_skills
  pkg_skill_filesystem --> svc_skills
  pkg_spill --> svc_spillStore
  pkg_spill_local --> svc_spillStore
  pkg_storage --> svc_storage
  pkg_storage_domain --> svc_storageDomain
  pkg_storage_json --> svc_storage
  pkg_subagent_claude_code --> svc_subagents
  pkg_subprocess --> svc_subprocess
  pkg_subprocess_e2b --> svc_subprocess
  pkg_subprocess_local --> svc_subprocess
  pkg_task_scheduler --> svc_taskScheduler
  pkg_terminal --> svc_terminals
  pkg_terminal_bash --> svc_terminals
  pkg_token_meter --> svc_tokenMeter
  pkg_user_questions --> svc_userQuestions
  pkg_web --> svc_web
  pkg_web_fetch_http --> svc_web
  pkg_web_search_deepseek --> svc_web
  pkg_web_search_exa --> svc_web
  pkg_web_search_perplexity --> svc_web
  pkg_webhook --> svc_webhookRules
  pkg_workflow --> svc_workflow
  pkg_workflow_worker_thread --> svc_workflow
  pkg_workspace --> svc_workspaceRegistry
  svc_approval --> pkg_native_headless
  svc_approval --> pkg_native_tools
  svc_attachments --> pkg_llm_deepseek
  svc_attachments --> pkg_llm_pi_ai
  svc_attachments --> pkg_tool_fs
  svc_authorization --> pkg_llm_pi_ai
  svc_codeRuntime --> pkg_tools
  svc_compaction --> pkg_command_compact
  svc_credentials --> pkg_llm_deepseek
  svc_credentials --> pkg_llm_pi_ai
  svc_credentials --> pkg_native_web_session_controller
  svc_deepseekLlmApiExtensions --> pkg_llm_deepseek
  svc_fs --> pkg_tool_fs
  svc_jobs --> pkg_native_subagent
  svc_jobs --> pkg_native_tool_jobs
  svc_jobs --> pkg_native_web_host
  svc_jobs --> pkg_tool_bash
  svc_jobs --> pkg_tool_pwsh
  svc_jobs --> pkg_tool_terminal
  svc_lsp --> pkg_tool_lsp
  svc_model --> pkg_native_headless
  svc_model --> pkg_native_subagent
  svc_model --> pkg_native_web_host
  svc_sandbox --> pkg_bash_sandbox
  svc_sandbox --> pkg_terminal_bash
  svc_sandboxPolicy --> pkg_bash_sandbox
  svc_sandboxPolicy --> pkg_fs_sandbox
  svc_sandboxPolicy --> pkg_terminal_bash
  svc_sessionProjectionCache --> pkg_session_query
  svc_sessionProjectionCache --> pkg_session_reference
  svc_sessionProjectionCache --> pkg_subagent
  svc_sessionQuery --> pkg_session_reference
  svc_sessionQuery --> pkg_tool_session_query
  svc_settings --> pkg_llm_deepseek
  svc_settings --> pkg_llm_pi_ai
  svc_settings --> pkg_native_web_session_controller
  svc_shell --> pkg_tool_bash
  svc_shell --> pkg_tool_pwsh
  svc_shellEnv --> pkg_tool_bash
  svc_shellEnv --> pkg_tool_pwsh
  svc_skills --> pkg_tool_skill
  svc_spillStore --> pkg_spill_policy
  svc_storage --> pkg_storage_domain
  svc_storageDomain --> pkg_workspace
  svc_subagents --> pkg_tool_ralph
  svc_subagents --> pkg_tool_subagent
  svc_subagents --> pkg_tool_subagent_control
  svc_subprocess --> pkg_acp_child
  svc_subprocess --> pkg_bash_local
  svc_subprocess --> pkg_bash_sandbox
  svc_subprocess --> pkg_codex_app_server
  svc_subprocess --> pkg_lsp_stdio
  svc_subprocess --> pkg_subagent_claude_code
  svc_subprocess --> pkg_terminal_bash
  svc_terminals --> pkg_tool_bash_persistent
  svc_terminals --> pkg_tool_pwsh_persistent
  svc_terminals --> pkg_tool_terminal
  svc_tokenMeter --> pkg_compaction_basic
  svc_toolResultPruner --> pkg_compaction_basic
  svc_userQuestions --> pkg_tool_ask_user
  svc_web --> pkg_tool_web
  svc_webhookRules --> pkg_webhook_github
  svc_workflow --> pkg_tool_ralph
  svc_workflow --> pkg_tool_workflow
  svc_fs -. event gate .-> pkg_fs_observation_policy
```

| 服务键 | 角色 | 所有者 | 实现 | 直接消费者 | 伴随插件 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| `taskScheduler` | `core` | [`task-scheduler`](../Modules/Official/automation/task-scheduler) | - | - | - | - |
| `attachments` | `seam` | [`attachment`](../Modules/Official/attachment/attachment) | [`attachment-local`](../Modules/Official/attachment/attachment-local) | [`tool-fs`](../Modules/Official/fs/tool-fs), [`llm-pi-ai`](../Modules/Official/llm/llm-pi-ai), [`llm-deepseek`](../Modules/Official/llm/llm-deepseek) | - | - |
| `model` | `seam` | [`native-model-execution`](../Engine/core/native-model-execution) | [`llm-deepseek`](../Modules/Official/llm/llm-deepseek), [`llm-pi-ai`](../Modules/Official/llm/llm-pi-ai) | [`native-headless`](../Engine/core/native-headless), [`native-web-host`](../Programs/Web/host/native-web-host), [`native-subagent`](../Engine/subagent/native-subagent) | - | Native profile 选定流式 Provider。Native 执行器在同一安装项获取路由元数据与请求派发。 |
| `deepseekLlmApiExtensions` | `seam` | [`deepseek-llm-api-extensions`](../Modules/Official/llm/deepseek-llm-api-extensions) | [`session-log-deepseek`](../Modules/Official/llm/session-log-deepseek), [`plugin-package-inventory-deepseek`](../Modules/Official/llm/plugin-package-inventory-deepseek) | [`llm-deepseek`](../Modules/Official/llm/llm-deepseek) | - | - |
| `tokenMeter` | `core` | [`token-meter`](../Engine/llm/token-meter) | - | [`compaction-basic`](../Engine/compaction/compaction-basic) | - | - |
| `toolResultPruner` | `core` | [`compaction-tool-result-pruner`](../Engine/compaction/compaction-tool-result-pruner) | - | [`compaction-basic`](../Engine/compaction/compaction-basic) | - | - |
| `settings` | `seam` | [`settings`](../Modules/Official/settings/settings) | [`settings-file`](../Modules/Official/settings/settings-file) | [`native-web-session-controller`](../Programs/Web/api/native-web-session-controller), [`llm-deepseek`](../Modules/Official/llm/llm-deepseek), [`llm-pi-ai`](../Modules/Official/llm/llm-pi-ai) | - | - |
| `credentials` | `seam` | [`credentials`](../Modules/Official/credentials/credentials) | [`credentials-local`](../Modules/Official/credentials/credentials-local) | [`native-web-session-controller`](../Programs/Web/api/native-web-session-controller), [`llm-deepseek`](../Modules/Official/llm/llm-deepseek), [`llm-pi-ai`](../Modules/Official/llm/llm-pi-ai) | - | - |
| `authorization` | `seam` | [`authorization`](../Modules/Official/credentials/authorization) | - | [`llm-pi-ai`](../Modules/Official/llm/llm-pi-ai) | - | Provider 管理按凭据键注册的登录流程，以及每个键同一时间只允许一个尝试的生命周期。 |
| `sessionTelemetry` | `seam` | [`session-telemetry`](../Engine/session/session-telemetry) | [`session-telemetry-otel`](../Engine/session/session-telemetry-otel) | - | - | - |
| `storage` | `seam` | [`storage`](../Core/storage/storage) | [`storage-json`](../Core/storage/storage-json) | [`storage-domain`](../Core/storage/storage-domain) | - | - |
| `storageDomain` | `core` | [`storage-domain`](../Core/storage/storage-domain) | - | [`workspace`](../Modules/Official/workspace/workspace) | - | - |
| `messageFeedback` | `core` | [`message-feedback`](../Modules/Official/feedback/message-feedback) | - | - | - | - |
| `sessionFeedback` | `core` | [`command-feedback`](../Modules/Official/feedback/command-feedback) | - | - | - | - |
| `workspaceRegistry` | `core` | [`workspace`](../Modules/Official/workspace/workspace) | - | - | - | - |
| `sessionQuery` | `seam` | [`session-query`](../Engine/session-query/session-query) | [`session-query-sqlite`](../Engine/session-query/session-query-sqlite) | [`session-reference`](../Engine/context/session-reference), [`tool-session-query`](../Engine/session-query/tool-session-query) | - | - |
| `fileReferences` | `seam` | [`file-reference`](../Engine/context/file-reference) | [`native-file-reference-local`](../Modules/Official/fs/native-file-reference-local) | - | - | 按 Agent 工作目录返回仅含路径的补全候选。提供方负责命名空间访问与排序。 |
| `sessionReference` | `core` | [`session-reference`](../Engine/context/session-reference) | - | - | - | - |
| `sessionTitles` | `seam` | [`session-title`](../Engine/session/session-title) | [`session-title-first-prompt-llm`](../Engine/session/session-title-first-prompt-llm) | - | - | - |
| `userQuestions` | `seam` | [`user-questions`](../Modules/Official/interaction/user-questions) | - | [`tool-ask-user`](../Modules/Official/interaction/tool-ask-user) | - | - |
| `planMode` | `core` | [`plan-mode`](../Modules/Official/plan/plan-mode) | - | - | - | - |
| `agentPresets` | `core` | [`agent-presets`](../Engine/preset/agent-presets) | - | - | - | - |
| `commands` | `core` | [`commands`](../Modules/Official/interaction/commands) | - | - | - | - |
| `sessionProjectionCache` | `core` | [`session-projection-cache`](../Engine/session/session-projection-cache) | - | [`session-query`](../Engine/session-query/session-query), [`session-reference`](../Engine/context/session-reference), `subagent` | - | - |
| `skills` | `seam` | [`skill`](../Modules/Official/skill/skill) | [`skill-badge`](../Modules/Official/skill/skill-badge), [`skill-filesystem`](../Modules/Official/skill/skill-filesystem) | [`tool-skill`](../Modules/Official/skill/tool-skill) | - | - |
| `goals` | `core` | [`goal`](../Engine/goal/goal) | - | - | - | - |
| `subprocess` | `seam` | [`subprocess`](../Core/subprocess/subprocess) | [`subprocess-local`](../Core/subprocess/subprocess-local), [`subprocess-e2b`](../Modules/Official/e2b/subprocess-e2b) | [`bash-local`](../Modules/Official/shell/bash-local), [`bash-sandbox`](../Modules/Official/shell/bash-sandbox), [`terminal-bash`](../Modules/Official/terminal/terminal-bash), [`lsp-stdio`](../Modules/Official/lsp/lsp-stdio), [`acp-child`](../Modules/Official/subagent/acp-child), [`codex-app-server`](../Modules/Official/subagent/codex-app-server), [`subagent-claude-code`](../Modules/Official/subagent/subagent-claude-code) | - | - |
| `shell` | `seam` | [`shell`](../Modules/Official/shell/shell) | [`bash-local`](../Modules/Official/shell/bash-local), [`bash-sandbox`](../Modules/Official/shell/bash-sandbox), [`pwsh-local`](../Modules/Official/shell/pwsh-local), [`pwsh-sandbox`](../Modules/Official/shell/pwsh-sandbox) | [`tool-bash`](../Modules/Official/shell/tool-bash), [`tool-pwsh`](../Modules/Official/shell/tool-pwsh) | - | - |
| `shellEnv` | `core` | [`shell-env`](../Modules/Official/shell/shell-env) | - | [`tool-bash`](../Modules/Official/shell/tool-bash), [`tool-pwsh`](../Modules/Official/shell/tool-pwsh) | - | - |
| `terminals` | `seam` | [`terminal`](../Modules/Official/terminal/terminal) | [`terminal-bash`](../Modules/Official/terminal/terminal-bash) | [`tool-terminal`](../Modules/Official/terminal/tool-terminal), [`tool-bash-persistent`](../Modules/Official/shell/tool-bash-persistent), [`tool-pwsh-persistent`](../Modules/Official/shell/tool-pwsh-persistent) | - | 注册表管理由 Agent 所有的会话与清理。终端工具和持久 shell 通过该注册表操作 PTY。 |
| `sandbox` | `seam` | [`sandbox`](../Modules/Official/sandbox/sandbox) | [`sandbox-local`](../Modules/Official/sandbox/sandbox-local) | [`bash-sandbox`](../Modules/Official/shell/bash-sandbox), [`terminal-bash`](../Modules/Official/terminal/terminal-bash) | - | - |
| `sandboxPolicy` | `core` | [`native-sandbox-policy`](../Modules/Official/sandbox/native-sandbox-policy) | - | [`bash-sandbox`](../Modules/Official/shell/bash-sandbox), [`fs-sandbox`](../Modules/Official/fs/fs-sandbox), [`terminal-bash`](../Modules/Official/terminal/terminal-bash) | - | - |
| `approval` | `seam` | [`approval-definition`](../Engine/core/approval-definition) | [`native-approval`](../Modules/Official/interaction/native-approval) | [`native-tools`](../Engine/core/native-tools), [`native-headless`](../Engine/core/native-headless) | - | - |
| `permissionPresets` | `core` | [`permission-presets`](../Modules/Official/interaction/permission-presets) | - | - | - | - |
| `codeRuntime` | `seam` | [`code-runtime-definition`](../Engine/core/code-runtime-definition) | [`native-code-runtime`](../Modules/Official/code-runtime/native-code-runtime), `experimental-code-runtime-python` | `tools` | - | - |
| `fs` | `seam` | [`fs`](../Modules/Official/fs/fs) | [`fs-local`](../Modules/Official/fs/fs-local), [`fs-sandbox`](../Modules/Official/fs/fs-sandbox), [`fs-e2b`](../Modules/Official/e2b/fs-e2b) | [`tool-fs`](../Modules/Official/fs/tool-fs) | [`fs-observation-policy`](../Modules/Official/fs/fs-observation-policy) | 文件工具经由文件系统进行作用域读取和受控写入。文件系统沙箱应用 Session 策略，观察策略提供版本检查和创建保护。 |
| `compaction` | `seam` | [`compaction`](../Engine/compaction/compaction) | [`compaction-basic`](../Engine/compaction/compaction-basic) | [`command-compact`](../Engine/compaction/command-compact) | - | - |
| `subagents` | `seam` | [`native-subagent`](../Engine/subagent/native-subagent) | [`acp-child`](../Modules/Official/subagent/acp-child), [`codex-app-server`](../Modules/Official/subagent/codex-app-server), [`subagent-claude-code`](../Modules/Official/subagent/subagent-claude-code), [`sdk-child`](../Modules/Official/subagent/sdk-child) | [`tool-subagent`](../Engine/subagent/tool-subagent), [`tool-subagent-control`](../Engine/subagent/tool-subagent-control), [`tool-ralph`](../Engine/workflow/tool-ralph) | - | - |
| `jobs` | `seam` | [`native-jobs`](../Engine/core/native-jobs) | - | [`tool-bash`](../Modules/Official/shell/tool-bash), [`tool-pwsh`](../Modules/Official/shell/tool-pwsh), [`tool-terminal`](../Modules/Official/terminal/tool-terminal), [`native-subagent`](../Engine/subagent/native-subagent), [`native-tool-jobs`](../Engine/jobs/native-tool-jobs), [`native-web-host`](../Programs/Web/host/native-web-host) | - | Native 注册表接收归 Agent 所有的任务并保留输出。工具和 Web 可读取、列出、等待或取消同一份任务记录。 |
| `web` | `seam` | [`web`](../Modules/Official/web/web) | [`web-search-exa`](../Modules/Official/web/web-search-exa), [`web-search-perplexity`](../Modules/Official/web/web-search-perplexity), [`web-search-deepseek`](../Modules/Official/web/web-search-deepseek), [`web-fetch-http`](../Modules/Official/web/web-fetch-http) | [`tool-web`](../Modules/Official/web/tool-web) | - | Native Web 注册表选择搜索与抓取提供方。tool-web 包定义面向模型的工具 schema。 |
| `spillStore` | `seam` | [`spill`](../Modules/Official/spill/spill) | [`spill-local`](../Modules/Official/spill/spill-local) | [`spill-policy`](../Modules/Official/spill/spill-policy) | - | - |
| `workflow` | `seam` | [`workflow`](../Engine/workflow/workflow) | [`workflow-worker-thread`](../Engine/workflow/workflow-worker-thread) | [`tool-workflow`](../Engine/workflow/tool-workflow), [`tool-ralph`](../Engine/workflow/tool-ralph) | - | - |
| `webhookRules` | `core` | [`webhook`](../Modules/Official/webhook/webhook) | - | [`webhook-github`](../Modules/Official/webhook/webhook-github) | - | - |
| `lsp` | `seam` | [`lsp`](../Modules/Official/lsp/lsp) | [`lsp-stdio`](../Modules/Official/lsp/lsp-stdio) | [`tool-lsp`](../Modules/Official/lsp/tool-lsp) | - | - |
| `invariants` | `core` | [`invariants`](../Core/runtime-diagnostics/invariants) | - | - | - | - |
| `sessionPersistence` | `seam` | [`session-persistence-jsonl`](../Engine/session/session-persistence-jsonl) | - | - | - | - |
| `sessionProjections` | `core` | [`session-projection`](../Engine/session/session-projection) | - | - | - | - |
| `promptSections` | `core` | [`native-prompt`](../Engine/core/native-prompt) | - | - | - | 由包清单所选的 Native Provider 提供。 |
| `tools` | `core` | [`native-tools`](../Engine/core/native-tools) | - | - | - | - |
| `agents` | `core` | [`native-agent`](../Engine/core/native-agent) | - | - | - | - |
| `activeSessions` | `core` | [`native-session-execution`](../Engine/core/native-session-execution) | - | - | - | 由包清单所选的 Native Provider 提供。 |
| `rootExecution` | `core` | [`native-headless`](../Engine/core/native-headless) | - | - | - | 由包清单所选的 Native Provider 提供。 |

维护模式：依据 Native 包清单和服务分类生成。
