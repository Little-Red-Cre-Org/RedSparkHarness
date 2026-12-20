<!-- 由 rsh/Scripts/gen/gen-module-graph.ts 生成——请勿手工编辑。
     运行 `pnpm run gen-module-graph` 重新生成。 -->

# 共享实例依赖关系图

[English](module-graph.md) | 中文

`@redspark/rsh-*` harness 包之间的 peer 依赖关系。peer 表示消费端需要提供共享实例，不包括普通运行时 dependency 或仅开发期关系。该图按 RSH 物理目录对应的逻辑包组分组；边 `a --> b` 表示包 `a` peer 依赖包 `b`。名称中的 `@redspark/rsh-` 前缀已移除。

```mermaid
flowchart TD
  subgraph group_util["group: util"]
    pkg_atomic_write["atomic-write"]
    pkg_brand["brand"]
    pkg_chunked_list["chunked-list"]
    pkg_deque["deque"]
    pkg_errors["errors"]
    pkg_home_paths["home-paths"]
    pkg_http_proxy["http-proxy"]
    pkg_http_routes["http-routes"]
    pkg_json_rpc_line["json-rpc-line"]
    pkg_launch_environment["launch-environment"]
    pkg_native_command["native-command"]
    pkg_output_retention["output-retention"]
    pkg_package_manifest["package-manifest"]
    pkg_timeout["timeout"]
    pkg_util_crypto["util-crypto"]
    pkg_util_time["util-time"]
    pkg_util_values["util-values"]
    pkg_util_workspace_path["util-workspace-path"]
  end
  subgraph group_llm["group: llm"]
    pkg_deepseek_llm_api_extensions["deepseek-llm-api-extensions"]
    pkg_llm["llm"]
    pkg_llm_deepseek["llm-deepseek"]
    pkg_llm_pi_ai["llm-pi-ai"]
    pkg_llm_retry["llm-retry"]
    pkg_native_model_selection["native-model-selection"]
    pkg_plugin_package_inventory_deepseek["plugin-package-inventory-deepseek"]
    pkg_session_log_deepseek["session-log-deepseek"]
    pkg_token_meter["token-meter"]
  end
  subgraph group_core["group: core"]
    pkg_approval_definition["approval-definition"]
    pkg_code_runtime_definition["code-runtime-definition"]
    pkg_native_agent["native-agent"]
    pkg_native_headless["native-headless"]
    pkg_native_jobs["native-jobs"]
    pkg_native_model_execution["native-model-execution"]
    pkg_native_prompt["native-prompt"]
    pkg_native_session_execution["native-session-execution"]
    pkg_native_tools["native-tools"]
    pkg_session["session"]
  end
  subgraph group_goal["group: goal"]
    pkg_command_goal["command-goal"]
    pkg_goal["goal"]
    pkg_goal_round_driver["goal-round-driver"]
    pkg_tool_goal["tool-goal"]
  end
  subgraph group_fs["group: fs"]
    pkg_fs["fs"]
    pkg_fs_local["fs-local"]
    pkg_fs_observation_policy["fs-observation-policy"]
    pkg_fs_sandbox["fs-sandbox"]
    pkg_native_file_reference_local["native-file-reference-local"]
    pkg_tool_fs["tool-fs"]
    pkg_tool_fs_search["tool-fs-search"]
    pkg_tool_present["tool-present"]
    pkg_tool_str_replace_editor["tool-str-replace-editor"]
  end
  subgraph group_skill["group: skill"]
    pkg_archify["archify"]
    pkg_skill["skill"]
    pkg_skill_badge["skill-badge"]
    pkg_skill_filesystem["skill-filesystem"]
    pkg_tool_skill["tool-skill"]
  end
  subgraph group_subagent["group: subagent"]
    pkg_acp_child["acp-child"]
    pkg_acp_protocol["acp-protocol"]
    pkg_codex_app_server["codex-app-server"]
    pkg_native_subagent["native-subagent"]
    pkg_native_tool_subagent_list_agents["native-tool-subagent-list-agents"]
    pkg_sdk_child["sdk-child"]
    pkg_sdk_protocol["sdk-protocol"]
    pkg_sdk_runtime["sdk-runtime"]
    pkg_subagent_claude_code["subagent-claude-code"]
    pkg_subagent_protocol["subagent-protocol"]
    pkg_tool_subagent["tool-subagent"]
    pkg_tool_subagent_control["tool-subagent-control"]
  end
  subgraph group_web["group: web"]
    pkg_tool_web["tool-web"]
    pkg_web["web"]
    pkg_web_fetch_http["web-fetch-http"]
    pkg_web_search_deepseek["web-search-deepseek"]
    pkg_web_search_exa["web-search-exa"]
    pkg_web_search_perplexity["web-search-perplexity"]
  end
  subgraph group_spill["group: spill"]
    pkg_spill["spill"]
    pkg_spill_local["spill-local"]
    pkg_spill_policy["spill-policy"]
  end
  subgraph group_todo["group: todo"]
    pkg_tool_todo["tool-todo"]
  end
  subgraph group_plan["group: plan"]
    pkg_plan_mode["plan-mode"]
  end
  subgraph group_hooks["group: hooks"]
    pkg_hook_protocol["hook-protocol"]
    pkg_hooks_claude_code["hooks-claude-code"]
    pkg_hooks_codex["hooks-codex"]
  end
  subgraph group_session_query["group: session-query"]
    pkg_session_query["session-query"]
    pkg_session_query_sqlite["session-query-sqlite"]
    pkg_tool_session_query["tool-session-query"]
  end
  subgraph group_acp["group: acp"]
    pkg_native_acp["native-acp"]
  end
  subgraph group_api["group: api"]
    pkg_api_workspace_files["api-workspace-files"]
    pkg_native_jobs_controller["native-jobs-controller"]
    pkg_native_web_session_controller["native-web-session-controller"]
    pkg_session_log_export["session-log-export"]
  end
  subgraph group_attachment["group: attachment"]
    pkg_attachment["attachment"]
    pkg_attachment_local["attachment-local"]
  end
  subgraph group_automation["group: automation"]
    pkg_task_scheduler["task-scheduler"]
  end
  subgraph group_client["group: client"]
    pkg_client_connection["client-connection"]
    pkg_client_file_upload["client-file-upload"]
    pkg_client_locale["client-locale"]
    pkg_client_modules["client-modules"]
    pkg_client_native_application["client-native-application"]
    pkg_client_native_session["client-native-session"]
    pkg_client_resources["client-resources"]
    pkg_client_store["client-store"]
    pkg_client_ui_approval["client-ui-approval"]
    pkg_client_ui_attachment["client-ui-attachment"]
    pkg_client_ui_brand_official["client-ui-brand-official"]
    pkg_client_ui_commands["client-ui-commands"]
    pkg_client_ui_context_insight["client-ui-context-insight"]
    pkg_client_ui_conversation["client-ui-conversation"]
    pkg_client_ui_deliverables["client-ui-deliverables"]
    pkg_client_ui_dockkit["client-ui-dockkit"]
    pkg_client_ui_goal["client-ui-goal"]
    pkg_client_ui_input_trigger["client-ui-input-trigger"]
    pkg_client_ui_jobs["client-ui-jobs"]
    pkg_client_ui_layout["client-ui-layout"]
    pkg_client_ui_message_feedback["client-ui-message-feedback"]
    pkg_client_ui_model_selection["client-ui-model-selection"]
    pkg_client_ui_open_in_app["client-ui-open-in-app"]
    pkg_client_ui_permission_presets["client-ui-permission-presets"]
    pkg_client_ui_pet["client-ui-pet"]
    pkg_client_ui_plan["client-ui-plan"]
    pkg_client_ui_primitives["client-ui-primitives"]
    pkg_client_ui_reference["client-ui-reference"]
    pkg_client_ui_renderer["client-ui-renderer"]
    pkg_client_ui_schedule["client-ui-schedule"]
    pkg_client_ui_session["client-ui-session"]
    pkg_client_ui_settings["client-ui-settings"]
    pkg_client_ui_settings_general["client-ui-settings-general"]
    pkg_client_ui_settings_models["client-ui-settings-models"]
    pkg_client_ui_settings_plugin_inventory["client-ui-settings-plugin-inventory"]
    pkg_client_ui_settings_plugins["client-ui-settings-plugins"]
    pkg_client_ui_sidebar["client-ui-sidebar"]
    pkg_client_ui_sidebar_right["client-ui-sidebar-right"]
    pkg_client_ui_skill["client-ui-skill"]
    pkg_client_ui_slots["client-ui-slots"]
    pkg_client_ui_subagent["client-ui-subagent"]
    pkg_client_ui_theme["client-ui-theme"]
    pkg_client_ui_tool["client-ui-tool"]
    pkg_client_ui_trajectory["client-ui-trajectory"]
    pkg_client_ui_user_questions["client-ui-user-questions"]
    pkg_client_ui_workflow_run["client-ui-workflow-run"]
    pkg_client_web["client-web"]
  end
  subgraph group_code_runtime["group: code-runtime"]
    pkg_code_runtime_process_sandbox["code-runtime-process-sandbox"]
    pkg_native_code_runtime["native-code-runtime"]
    pkg_tool_code_runtime["tool-code-runtime"]
  end
  subgraph group_compaction["group: compaction"]
    pkg_command_compact["command-compact"]
    pkg_compaction["compaction"]
    pkg_compaction_basic["compaction-basic"]
    pkg_compaction_tool_result_pruner["compaction-tool-result-pruner"]
  end
  subgraph group_computer_use["group: computer-use"]
    pkg_computer_use["computer-use"]
  end
  subgraph group_context["group: context"]
    pkg_agent_instructions["agent-instructions"]
    pkg_context_insight["context-insight"]
    pkg_file_reference["file-reference"]
    pkg_native_time_context["native-time-context"]
    pkg_request_context["request-context"]
    pkg_request_context_definition["request-context-definition"]
    pkg_rsi_policy["rsi-policy"]
    pkg_session_reference["session-reference"]
    pkg_tmux_context_definition["tmux-context-definition"]
  end
  subgraph group_credentials["group: credentials"]
    pkg_authorization["authorization"]
    pkg_credentials["credentials"]
    pkg_credentials_local["credentials-local"]
    pkg_deepseek_account["deepseek-account"]
  end
  subgraph group_e2b["group: e2b"]
    pkg_e2b["e2b"]
    pkg_fs_e2b["fs-e2b"]
    pkg_subprocess_e2b["subprocess-e2b"]
  end
  subgraph group_feedback["group: feedback"]
    pkg_command_feedback["command-feedback"]
    pkg_message_feedback["message-feedback"]
  end
  subgraph group_guard["group: guard"]
    pkg_repeat_tool_reminder["repeat-tool-reminder"]
    pkg_tool_call_timeout_policy["tool-call-timeout-policy"]
  end
  subgraph group_host["group: host"]
    pkg_host_directory_picker["host-directory-picker"]
    pkg_host_directory_picker_auto["host-directory-picker-auto"]
    pkg_host_directory_picker_browse["host-directory-picker-browse"]
    pkg_host_directory_picker_native["host-directory-picker-native"]
    pkg_host_open_in_app["host-open-in-app"]
    pkg_native_ide["native-ide"]
    pkg_native_schedule_controller["native-schedule-controller"]
    pkg_native_web_assets["native-web-assets"]
    pkg_native_web_host["native-web-host"]
  end
  subgraph group_ide["group: ide"]
    pkg_ide_code_oss["ide-code-oss"]
  end
  subgraph group_identity["group: identity"]
    pkg_anonymous_user_id["anonymous-user-id"]
  end
  subgraph group_interaction["group: interaction"]
    pkg_commands["commands"]
    pkg_native_approval["native-approval"]
    pkg_permission_presets["permission-presets"]
    pkg_tool_ask_user["tool-ask-user"]
    pkg_user_question_broker["user-question-broker"]
    pkg_user_questions["user-questions"]
  end
  subgraph group_jobs["group: jobs"]
    pkg_native_tool_jobs["native-tool-jobs"]
  end
  subgraph group_lsp["group: lsp"]
    pkg_lsp["lsp"]
    pkg_lsp_stdio["lsp-stdio"]
    pkg_tool_lsp["tool-lsp"]
  end
  subgraph group_mcp["group: mcp"]
    pkg_mcp_client["mcp-client"]
  end
  subgraph group_preset["group: preset"]
    pkg_agent_preset_standing["agent-preset-standing"]
    pkg_agent_presets["agent-presets"]
    pkg_native_persona["native-persona"]
  end
  subgraph group_runtime_diagnostics["group: runtime-diagnostics"]
    pkg_invariants["invariants"]
    pkg_native_runtime["native-runtime"]
  end
  subgraph group_sandbox["group: sandbox"]
    pkg_native_sandbox_policy["native-sandbox-policy"]
    pkg_sandbox["sandbox"]
    pkg_sandbox_local["sandbox-local"]
    pkg_sandbox_windows_acl["sandbox-windows-acl"]
  end
  subgraph group_schedule["group: schedule"]
    pkg_schedule["schedule"]
  end
  subgraph group_sdk["group: sdk"]
    pkg_native_sdk_server["native-sdk-server"]
    pkg_sdk_client["sdk-client"]
  end
  subgraph group_session["group: session"]
    pkg_session_format["session-format"]
    pkg_session_format_catalog["session-format-catalog"]
    pkg_session_format_v0_to_v1["session-format-v0-to-v1"]
    pkg_session_format_v1_to_v2["session-format-v1-to-v2"]
    pkg_session_format_v2_to_v3["session-format-v2-to-v3"]
    pkg_session_persistence["session-persistence"]
    pkg_session_persistence_jsonl["session-persistence-jsonl"]
    pkg_session_projection["session-projection"]
    pkg_session_projection_cache["session-projection-cache"]
    pkg_session_stats["session-stats"]
    pkg_session_telemetry["session-telemetry"]
    pkg_session_telemetry_otel["session-telemetry-otel"]
    pkg_session_title["session-title"]
    pkg_session_title_all_prompts_llm["session-title-all-prompts-llm"]
    pkg_session_title_first_prompt_llm["session-title-first-prompt-llm"]
    pkg_session_title_llm["session-title-llm"]
    pkg_session_turn_outline["session-turn-outline"]
    pkg_task_evidence["task-evidence"]
  end
  subgraph group_settings["group: settings"]
    pkg_settings["settings"]
    pkg_settings_definition["settings-definition"]
    pkg_settings_file["settings-file"]
  end
  subgraph group_shell["group: shell"]
    pkg_bash_local["bash-local"]
    pkg_bash_sandbox["bash-sandbox"]
    pkg_pwsh_local["pwsh-local"]
    pkg_pwsh_sandbox["pwsh-sandbox"]
    pkg_shell["shell"]
    pkg_shell_env["shell-env"]
    pkg_shell_process_local["shell-process-local"]
    pkg_shell_sandbox_core["shell-sandbox-core"]
    pkg_tool_bash["tool-bash"]
    pkg_tool_bash_persistent["tool-bash-persistent"]
    pkg_tool_pwsh["tool-pwsh"]
    pkg_tool_pwsh_persistent["tool-pwsh-persistent"]
  end
  subgraph group_storage["group: storage"]
    pkg_storage["storage"]
    pkg_storage_domain["storage-domain"]
    pkg_storage_json["storage-json"]
    pkg_storage_sqlite["storage-sqlite"]
  end
  subgraph group_subprocess["group: subprocess"]
    pkg_subprocess["subprocess"]
    pkg_subprocess_local["subprocess-local"]
    pkg_win32_process["win32-process"]
  end
  subgraph group_terminal["group: terminal"]
    pkg_native_tmux_context["native-tmux-context"]
    pkg_terminal["terminal"]
    pkg_terminal_bash["terminal-bash"]
    pkg_tool_terminal["tool-terminal"]
  end
  subgraph group_test_support["group: test-support"]
    pkg_client_test_runtime["client-test-runtime"]
    pkg_llm_mock_server["llm-mock-server"]
    pkg_llm_replay["llm-replay"]
    pkg_session_snapshot["session-snapshot"]
  end
  subgraph group_TUI["group: TUI"]
    pkg_native_tui["native-tui"]
    pkg_terminal_ui["terminal-ui"]
  end
  subgraph group_webhook["group: webhook"]
    pkg_webhook["webhook"]
    pkg_webhook_github["webhook-github"]
  end
  subgraph group_workflow["group: workflow"]
    pkg_tool_ralph["tool-ralph"]
    pkg_tool_workflow["tool-workflow"]
    pkg_workflow["workflow"]
    pkg_workflow_worker_thread["workflow-worker-thread"]
  end
  subgraph group_workspace["group: workspace"]
    pkg_workspace["workspace"]
    pkg_workspace_definition["workspace-definition"]
  end
  pkg_http_routes --> pkg_native_runtime
  pkg_launch_environment --> pkg_native_runtime
  pkg_deepseek_llm_api_extensions --> pkg_native_runtime
  pkg_llm --> pkg_errors
  pkg_goal_round_driver --> pkg_invariants
  pkg_attachment --> pkg_brand
  pkg_attachment --> pkg_native_runtime
  pkg_client_ui_renderer --> pkg_client_ui_slots
  pkg_client_ui_user_questions --> pkg_user_questions
  pkg_credentials --> pkg_native_runtime
  pkg_e2b --> pkg_http_proxy
  pkg_tool_call_timeout_policy --> pkg_native_runtime
  pkg_tool_call_timeout_policy --> pkg_native_tools
  pkg_anonymous_user_id --> pkg_brand
  pkg_anonymous_user_id --> pkg_home_paths
  pkg_lsp --> pkg_brand
  pkg_settings_definition --> pkg_brand
  pkg_settings_definition --> pkg_native_runtime
  pkg_settings_definition --> pkg_util_values
  pkg_storage_domain --> pkg_invariants
  pkg_storage_sqlite --> pkg_storage
  pkg_subprocess --> pkg_http_proxy
  pkg_subprocess --> pkg_native_runtime
  pkg_terminal --> pkg_brand
  pkg_tool_workflow --> pkg_invariants
  pkg_workspace --> pkg_invariants
  pkg_session --> pkg_llm
  pkg_skill --> pkg_llm
  pkg_codex_app_server --> pkg_llm
  pkg_codex_app_server --> pkg_native_subagent
  pkg_web --> pkg_launch_environment
  pkg_web --> pkg_llm
  pkg_web --> pkg_native_runtime
  pkg_web --> pkg_native_tools
  pkg_attachment_local --> pkg_attachment
  pkg_attachment_local --> pkg_home_paths
  pkg_attachment_local --> pkg_native_runtime
  pkg_authorization --> pkg_credentials
  pkg_authorization --> pkg_invariants
  pkg_authorization --> pkg_llm
  pkg_authorization --> pkg_native_runtime
  pkg_credentials_local --> pkg_atomic_write
  pkg_credentials_local --> pkg_credentials
  pkg_credentials_local --> pkg_home_paths
  pkg_credentials_local --> pkg_launch_environment
  pkg_credentials_local --> pkg_native_runtime
  pkg_subprocess_e2b --> pkg_e2b
  pkg_subprocess_e2b --> pkg_subprocess
  pkg_subprocess_e2b --> pkg_timeout
  pkg_host_open_in_app --> pkg_http_routes
  pkg_commands --> pkg_attachment
  pkg_commands --> pkg_invariants
  pkg_tool_lsp --> pkg_llm
  pkg_tool_lsp --> pkg_lsp
  pkg_tool_lsp --> pkg_timeout
  pkg_settings --> pkg_native_runtime
  pkg_settings --> pkg_settings_definition
  pkg_tool_bash_persistent --> pkg_terminal
  pkg_tool_bash_persistent --> pkg_timeout
  pkg_tool_pwsh_persistent --> pkg_terminal
  pkg_tool_pwsh_persistent --> pkg_timeout
  pkg_subprocess_local --> pkg_native_runtime
  pkg_subprocess_local --> pkg_subprocess
  pkg_subprocess_local --> pkg_timeout
  pkg_tool_terminal --> pkg_output_retention
  pkg_tool_terminal --> pkg_terminal
  pkg_terminal_ui --> pkg_llm
  pkg_llm_retry --> pkg_brand
  pkg_llm_retry --> pkg_invariants
  pkg_llm_retry --> pkg_llm
  pkg_llm_retry --> pkg_native_model_execution
  pkg_llm_retry --> pkg_native_runtime
  pkg_llm_retry --> pkg_native_session_execution
  pkg_llm_retry --> pkg_session
  pkg_llm_retry --> pkg_timeout
  pkg_plugin_package_inventory_deepseek --> pkg_deepseek_llm_api_extensions
  pkg_plugin_package_inventory_deepseek --> pkg_native_runtime
  pkg_plugin_package_inventory_deepseek --> pkg_native_session_execution
  pkg_plugin_package_inventory_deepseek --> pkg_session
  pkg_session_log_deepseek --> pkg_deepseek_llm_api_extensions
  pkg_session_log_deepseek --> pkg_invariants
  pkg_session_log_deepseek --> pkg_native_runtime
  pkg_session_log_deepseek --> pkg_native_session_execution
  pkg_session_log_deepseek --> pkg_session
  pkg_goal --> pkg_brand
  pkg_goal --> pkg_invariants
  pkg_goal --> pkg_llm
  pkg_goal --> pkg_session
  pkg_archify --> pkg_llm
  pkg_archify --> pkg_shell_env
  pkg_archify --> pkg_skill
  pkg_tool_skill --> pkg_llm
  pkg_tool_skill --> pkg_skill
  pkg_sdk_protocol --> pkg_llm
  pkg_sdk_protocol --> pkg_native_session_execution
  pkg_sdk_protocol --> pkg_session
  pkg_sdk_protocol --> pkg_subagent_protocol
  pkg_tool_web --> pkg_llm
  pkg_tool_web --> pkg_native_prompt
  pkg_tool_web --> pkg_native_runtime
  pkg_tool_web --> pkg_native_tools
  pkg_tool_web --> pkg_web
  pkg_web_fetch_http --> pkg_http_proxy
  pkg_web_fetch_http --> pkg_native_runtime
  pkg_web_fetch_http --> pkg_timeout
  pkg_web_fetch_http --> pkg_web
  pkg_web_search_deepseek --> pkg_credentials
  pkg_web_search_deepseek --> pkg_launch_environment
  pkg_web_search_deepseek --> pkg_native_runtime
  pkg_web_search_deepseek --> pkg_native_tools
  pkg_web_search_deepseek --> pkg_settings_definition
  pkg_web_search_deepseek --> pkg_web
  pkg_web_search_exa --> pkg_launch_environment
  pkg_web_search_exa --> pkg_native_runtime
  pkg_web_search_exa --> pkg_web
  pkg_web_search_perplexity --> pkg_launch_environment
  pkg_web_search_perplexity --> pkg_native_runtime
  pkg_web_search_perplexity --> pkg_web
  pkg_spill --> pkg_brand
  pkg_spill --> pkg_llm
  pkg_spill --> pkg_native_runtime
  pkg_spill --> pkg_session
  pkg_tool_todo --> pkg_invariants
  pkg_tool_todo --> pkg_native_runtime
  pkg_tool_todo --> pkg_native_session_execution
  pkg_tool_todo --> pkg_native_tools
  pkg_tool_todo --> pkg_session
  pkg_client_native_session --> pkg_session
  pkg_client_ui_deliverables --> pkg_session
  pkg_compaction --> pkg_brand
  pkg_compaction --> pkg_commands
  pkg_compaction --> pkg_invariants
  pkg_compaction --> pkg_llm
  pkg_compaction --> pkg_native_session_execution
  pkg_compaction --> pkg_session
  pkg_rsi_policy --> pkg_atomic_write
  pkg_rsi_policy --> pkg_home_paths
  pkg_rsi_policy --> pkg_llm
  pkg_rsi_policy --> pkg_native_runtime
  pkg_rsi_policy --> pkg_session
  pkg_deepseek_account --> pkg_authorization
  pkg_deepseek_account --> pkg_credentials
  pkg_deepseek_account --> pkg_native_runtime
  pkg_sandbox --> pkg_session
  pkg_session_format_catalog --> pkg_session
  pkg_session_persistence --> pkg_brand
  pkg_session_persistence --> pkg_session
  pkg_session_persistence --> pkg_timeout
  pkg_session_projection --> pkg_native_runtime
  pkg_session_projection --> pkg_native_session_execution
  pkg_session_projection --> pkg_session
  pkg_settings_file --> pkg_atomic_write
  pkg_settings_file --> pkg_home_paths
  pkg_settings_file --> pkg_native_runtime
  pkg_settings_file --> pkg_settings
  pkg_settings_file --> pkg_settings_definition
  pkg_session_snapshot --> pkg_session
  pkg_token_meter --> pkg_attachment
  pkg_token_meter --> pkg_compaction
  pkg_token_meter --> pkg_llm
  pkg_token_meter --> pkg_llm_retry
  pkg_token_meter --> pkg_session
  pkg_token_meter --> pkg_session_projection
  pkg_native_agent --> pkg_llm
  pkg_native_agent --> pkg_session
  pkg_native_agent --> pkg_session_projection
  pkg_fs --> pkg_brand
  pkg_fs --> pkg_sandbox
  pkg_tool_fs_search --> pkg_errors
  pkg_tool_fs_search --> pkg_native_prompt
  pkg_tool_fs_search --> pkg_native_runtime
  pkg_tool_fs_search --> pkg_native_tools
  pkg_tool_fs_search --> pkg_spill
  pkg_tool_fs_search --> pkg_subprocess
  pkg_acp_child --> pkg_acp_protocol
  pkg_acp_child --> pkg_attachment
  pkg_acp_child --> pkg_credentials
  pkg_acp_child --> pkg_llm
  pkg_acp_child --> pkg_native_runtime
  pkg_acp_child --> pkg_native_subagent
  pkg_acp_child --> pkg_sandbox
  pkg_acp_child --> pkg_session
  pkg_acp_child --> pkg_subprocess
  pkg_sdk_runtime --> pkg_llm
  pkg_sdk_runtime --> pkg_native_runtime
  pkg_sdk_runtime --> pkg_native_subagent
  pkg_sdk_runtime --> pkg_sandbox
  pkg_sdk_runtime --> pkg_session
  pkg_sdk_runtime --> pkg_subprocess
  pkg_subagent_claude_code --> pkg_credentials
  pkg_subagent_claude_code --> pkg_llm
  pkg_subagent_claude_code --> pkg_native_runtime
  pkg_subagent_claude_code --> pkg_native_subagent
  pkg_subagent_claude_code --> pkg_sandbox
  pkg_subagent_claude_code --> pkg_subprocess
  pkg_subagent_claude_code --> pkg_timeout
  pkg_spill_local --> pkg_native_runtime
  pkg_spill_local --> pkg_spill
  pkg_spill_policy --> pkg_llm
  pkg_spill_policy --> pkg_output_retention
  pkg_spill_policy --> pkg_session
  pkg_spill_policy --> pkg_spill
  pkg_task_scheduler --> pkg_goal
  pkg_task_scheduler --> pkg_llm
  pkg_task_scheduler --> pkg_session
  pkg_client_native_application --> pkg_client_native_session
  pkg_client_native_application --> pkg_client_ui_approval
  pkg_client_native_application --> pkg_client_ui_tool
  pkg_client_native_application --> pkg_client_ui_user_questions
  pkg_client_native_application --> pkg_native_model_selection
  pkg_client_native_application --> pkg_session
  pkg_client_native_application --> pkg_tool_todo
  pkg_client_ui_goal --> pkg_goal
  pkg_command_compact --> pkg_commands
  pkg_command_compact --> pkg_compaction
  pkg_context_insight --> pkg_commands
  pkg_context_insight --> pkg_native_runtime
  pkg_context_insight --> pkg_session
  pkg_context_insight --> pkg_session_projection
  pkg_command_feedback --> pkg_anonymous_user_id
  pkg_command_feedback --> pkg_commands
  pkg_command_feedback --> pkg_native_runtime
  pkg_command_feedback --> pkg_native_session_execution
  pkg_command_feedback --> pkg_session
  pkg_command_feedback --> pkg_session_persistence
  pkg_sdk_client --> pkg_llm
  pkg_sdk_client --> pkg_native_runtime
  pkg_sdk_client --> pkg_sandbox
  pkg_sdk_client --> pkg_sdk_protocol
  pkg_sdk_client --> pkg_session
  pkg_session_persistence_jsonl --> pkg_session
  pkg_session_persistence_jsonl --> pkg_session_persistence
  pkg_session_projection_cache --> pkg_native_runtime
  pkg_session_projection_cache --> pkg_native_session_execution
  pkg_session_projection_cache --> pkg_session
  pkg_session_projection_cache --> pkg_session_projection
  pkg_session_projection_cache --> pkg_storage_domain
  pkg_session_stats --> pkg_llm
  pkg_session_stats --> pkg_session_projection
  pkg_session_turn_outline --> pkg_llm
  pkg_session_turn_outline --> pkg_session
  pkg_session_turn_outline --> pkg_session_projection
  pkg_task_evidence --> pkg_atomic_write
  pkg_task_evidence --> pkg_home_paths
  pkg_task_evidence --> pkg_native_runtime
  pkg_task_evidence --> pkg_rsi_policy
  pkg_task_evidence --> pkg_session
  pkg_shell --> pkg_sandbox
  pkg_shell --> pkg_subprocess
  pkg_terminal_bash --> pkg_sandbox
  pkg_terminal_bash --> pkg_subprocess
  pkg_terminal_bash --> pkg_terminal
  pkg_llm_replay --> pkg_compaction
  pkg_llm_replay --> pkg_llm
  pkg_llm_replay --> pkg_native_model_execution
  pkg_llm_replay --> pkg_native_runtime
  pkg_llm_replay --> pkg_session
  pkg_llm_deepseek --> pkg_anonymous_user_id
  pkg_llm_deepseek --> pkg_atomic_write
  pkg_llm_deepseek --> pkg_attachment
  pkg_llm_deepseek --> pkg_credentials
  pkg_llm_deepseek --> pkg_deepseek_llm_api_extensions
  pkg_llm_deepseek --> pkg_fs
  pkg_llm_deepseek --> pkg_home_paths
  pkg_llm_deepseek --> pkg_launch_environment
  pkg_llm_deepseek --> pkg_llm
  pkg_llm_deepseek --> pkg_native_session_execution
  pkg_llm_deepseek --> pkg_timeout
  pkg_llm_pi_ai --> pkg_attachment
  pkg_llm_pi_ai --> pkg_authorization
  pkg_llm_pi_ai --> pkg_credentials
  pkg_llm_pi_ai --> pkg_deepseek_account
  pkg_llm_pi_ai --> pkg_fs
  pkg_llm_pi_ai --> pkg_launch_environment
  pkg_llm_pi_ai --> pkg_llm
  pkg_llm_pi_ai --> pkg_settings_definition
  pkg_llm_pi_ai --> pkg_timeout
  pkg_fs_local --> pkg_fs
  pkg_fs_observation_policy --> pkg_fs
  pkg_native_file_reference_local --> pkg_fs
  pkg_native_file_reference_local --> pkg_native_agent
  pkg_native_file_reference_local --> pkg_native_prompt
  pkg_native_file_reference_local --> pkg_native_runtime
  pkg_native_file_reference_local --> pkg_native_session_execution
  pkg_native_file_reference_local --> pkg_native_tools
  pkg_native_file_reference_local --> pkg_session
  pkg_tool_fs --> pkg_approval_definition
  pkg_tool_fs --> pkg_attachment
  pkg_tool_fs --> pkg_fs
  pkg_tool_fs --> pkg_llm
  pkg_tool_fs --> pkg_native_model_execution
  pkg_tool_fs --> pkg_native_prompt
  pkg_tool_fs --> pkg_native_runtime
  pkg_tool_fs --> pkg_native_tools
  pkg_tool_fs --> pkg_sandbox
  pkg_tool_present --> pkg_fs
  pkg_tool_present --> pkg_native_runtime
  pkg_tool_present --> pkg_native_tools
  pkg_tool_present --> pkg_session
  pkg_tool_str_replace_editor --> pkg_fs
  pkg_tool_str_replace_editor --> pkg_native_runtime
  pkg_tool_str_replace_editor --> pkg_native_tools
  pkg_tool_str_replace_editor --> pkg_sandbox
  pkg_skill_filesystem --> pkg_fs
  pkg_skill_filesystem --> pkg_home_paths
  pkg_skill_filesystem --> pkg_skill
  pkg_sdk_child --> pkg_attachment
  pkg_sdk_child --> pkg_credentials
  pkg_sdk_child --> pkg_llm
  pkg_sdk_child --> pkg_native_runtime
  pkg_sdk_child --> pkg_native_subagent
  pkg_sdk_child --> pkg_sdk_protocol
  pkg_sdk_child --> pkg_sdk_runtime
  pkg_sdk_child --> pkg_session
  pkg_sdk_child --> pkg_subagent_protocol
  pkg_plan_mode --> pkg_commands
  pkg_plan_mode --> pkg_llm
  pkg_plan_mode --> pkg_native_agent
  pkg_plan_mode --> pkg_native_runtime
  pkg_plan_mode --> pkg_native_session_execution
  pkg_plan_mode --> pkg_native_tools
  pkg_plan_mode --> pkg_session
  pkg_plan_mode --> pkg_user_questions
  pkg_hook_protocol --> pkg_invariants
  pkg_hook_protocol --> pkg_native_agent
  pkg_hook_protocol --> pkg_native_headless
  pkg_hook_protocol --> pkg_session
  pkg_hook_protocol --> pkg_shell
  pkg_compaction_tool_result_pruner --> pkg_compaction
  pkg_compaction_tool_result_pruner --> pkg_llm
  pkg_compaction_tool_result_pruner --> pkg_session
  pkg_compaction_tool_result_pruner --> pkg_token_meter
  pkg_file_reference --> pkg_native_agent
  pkg_file_reference --> pkg_native_runtime
  pkg_file_reference --> pkg_session
  pkg_fs_e2b --> pkg_e2b
  pkg_fs_e2b --> pkg_fs
  pkg_message_feedback --> pkg_brand
  pkg_message_feedback --> pkg_command_feedback
  pkg_message_feedback --> pkg_llm
  pkg_message_feedback --> pkg_native_runtime
  pkg_message_feedback --> pkg_native_session_execution
  pkg_message_feedback --> pkg_session
  pkg_message_feedback --> pkg_session_persistence
  pkg_repeat_tool_reminder --> pkg_llm
  pkg_repeat_tool_reminder --> pkg_native_agent
  pkg_repeat_tool_reminder --> pkg_native_runtime
  pkg_repeat_tool_reminder --> pkg_native_tools
  pkg_repeat_tool_reminder --> pkg_session
  pkg_permission_presets --> pkg_commands
  pkg_permission_presets --> pkg_native_agent
  pkg_permission_presets --> pkg_native_runtime
  pkg_permission_presets --> pkg_native_session_execution
  pkg_permission_presets --> pkg_sandbox
  pkg_lsp_stdio --> pkg_brand
  pkg_lsp_stdio --> pkg_fs
  pkg_lsp_stdio --> pkg_lsp
  pkg_lsp_stdio --> pkg_subprocess
  pkg_lsp_stdio --> pkg_timeout
  pkg_schedule --> pkg_brand
  pkg_schedule --> pkg_invariants
  pkg_schedule --> pkg_llm
  pkg_schedule --> pkg_native_agent
  pkg_schedule --> pkg_native_runtime
  pkg_schedule --> pkg_native_session_execution
  pkg_schedule --> pkg_native_tools
  pkg_schedule --> pkg_session
  pkg_schedule --> pkg_session_projection
  pkg_schedule --> pkg_util_values
  pkg_session_title --> pkg_brand
  pkg_session_title --> pkg_invariants
  pkg_session_title --> pkg_llm
  pkg_session_title --> pkg_native_agent
  pkg_session_title --> pkg_native_runtime
  pkg_session_title --> pkg_native_session_execution
  pkg_session_title --> pkg_session
  pkg_session_title --> pkg_session_projection
  pkg_bash_local --> pkg_shell
  pkg_bash_local --> pkg_subprocess
  pkg_bash_local --> pkg_timeout
  pkg_pwsh_local --> pkg_shell
  pkg_pwsh_local --> pkg_subprocess
  pkg_pwsh_local --> pkg_timeout
  pkg_tool_bash --> pkg_sandbox
  pkg_tool_bash --> pkg_shell
  pkg_tool_pwsh --> pkg_sandbox
  pkg_tool_pwsh --> pkg_shell
  pkg_native_tmux_context --> pkg_session
  pkg_native_tmux_context --> pkg_shell
  pkg_native_tmux_context --> pkg_tmux_context_definition
  pkg_fs_sandbox --> pkg_fs
  pkg_fs_sandbox --> pkg_fs_local
  pkg_fs_sandbox --> pkg_sandbox
  pkg_hooks_claude_code --> pkg_hook_protocol
  pkg_hooks_claude_code --> pkg_llm
  pkg_hooks_claude_code --> pkg_native_headless
  pkg_hooks_claude_code --> pkg_native_runtime
  pkg_hooks_claude_code --> pkg_native_session_execution
  pkg_hooks_claude_code --> pkg_native_subagent
  pkg_hooks_claude_code --> pkg_native_tools
  pkg_hooks_claude_code --> pkg_request_context_definition
  pkg_hooks_claude_code --> pkg_session
  pkg_hooks_codex --> pkg_hook_protocol
  pkg_hooks_codex --> pkg_llm
  pkg_hooks_codex --> pkg_native_headless
  pkg_hooks_codex --> pkg_native_runtime
  pkg_hooks_codex --> pkg_native_session_execution
  pkg_hooks_codex --> pkg_native_tools
  pkg_hooks_codex --> pkg_request_context_definition
  pkg_hooks_codex --> pkg_session
  pkg_session_query --> pkg_brand
  pkg_session_query --> pkg_llm
  pkg_session_query --> pkg_native_agent
  pkg_session_query --> pkg_native_runtime
  pkg_session_query --> pkg_native_session_execution
  pkg_session_query --> pkg_session
  pkg_session_query --> pkg_session_persistence
  pkg_session_query --> pkg_session_projection
  pkg_session_query --> pkg_session_projection_cache
  pkg_session_query --> pkg_session_title
  pkg_session_query --> pkg_tool_todo
  pkg_compaction_basic --> pkg_commands
  pkg_compaction_basic --> pkg_compaction
  pkg_compaction_basic --> pkg_compaction_tool_result_pruner
  pkg_compaction_basic --> pkg_llm
  pkg_compaction_basic --> pkg_session
  pkg_compaction_basic --> pkg_token_meter
  pkg_session_telemetry --> pkg_command_feedback
  pkg_session_telemetry --> pkg_message_feedback
  pkg_session_telemetry --> pkg_native_runtime
  pkg_session_telemetry --> pkg_session
  pkg_session_title_llm --> pkg_llm
  pkg_session_title_llm --> pkg_native_model_execution
  pkg_session_title_llm --> pkg_native_runtime
  pkg_session_title_llm --> pkg_session
  pkg_session_title_llm --> pkg_session_title
  pkg_session_title_llm --> pkg_timeout
  pkg_bash_sandbox --> pkg_bash_local
  pkg_bash_sandbox --> pkg_sandbox
  pkg_bash_sandbox --> pkg_shell
  pkg_pwsh_sandbox --> pkg_pwsh_local
  pkg_pwsh_sandbox --> pkg_sandbox
  pkg_pwsh_sandbox --> pkg_shell
  pkg_webhook --> pkg_agent_presets
  pkg_webhook --> pkg_llm
  pkg_webhook --> pkg_native_model_execution
  pkg_webhook --> pkg_native_model_selection
  pkg_webhook --> pkg_native_runtime
  pkg_webhook --> pkg_native_session_execution
  pkg_webhook --> pkg_permission_presets
  pkg_webhook --> pkg_session
  pkg_webhook --> pkg_session_title
  pkg_webhook --> pkg_workspace_definition
  pkg_session_query_sqlite --> pkg_native_runtime
  pkg_session_query_sqlite --> pkg_native_session_execution
  pkg_session_query_sqlite --> pkg_session
  pkg_session_query_sqlite --> pkg_session_persistence
  pkg_session_query_sqlite --> pkg_session_projection
  pkg_session_query_sqlite --> pkg_session_projection_cache
  pkg_session_query_sqlite --> pkg_session_query
  pkg_tool_session_query --> pkg_llm
  pkg_tool_session_query --> pkg_native_agent
  pkg_tool_session_query --> pkg_native_prompt
  pkg_tool_session_query --> pkg_native_runtime
  pkg_tool_session_query --> pkg_native_tools
  pkg_tool_session_query --> pkg_session
  pkg_tool_session_query --> pkg_session_projection
  pkg_tool_session_query --> pkg_session_query
  pkg_tool_session_query --> pkg_timeout
  pkg_session_log_export --> pkg_attachment
  pkg_session_log_export --> pkg_commands
  pkg_session_log_export --> pkg_native_runtime
  pkg_session_log_export --> pkg_native_session_execution
  pkg_session_log_export --> pkg_session
  pkg_session_log_export --> pkg_session_persistence
  pkg_session_log_export --> pkg_session_query
  pkg_session_reference --> pkg_compaction
  pkg_session_reference --> pkg_llm
  pkg_session_reference --> pkg_native_runtime
  pkg_session_reference --> pkg_output_retention
  pkg_session_reference --> pkg_session
  pkg_session_reference --> pkg_session_query
  pkg_session_reference --> pkg_spill
  pkg_session_telemetry_otel --> pkg_anonymous_user_id
  pkg_session_telemetry_otel --> pkg_launch_environment
  pkg_session_telemetry_otel --> pkg_llm
  pkg_session_telemetry_otel --> pkg_native_runtime
  pkg_session_telemetry_otel --> pkg_session_telemetry
  pkg_session_title_all_prompts_llm --> pkg_llm
  pkg_session_title_all_prompts_llm --> pkg_session
  pkg_session_title_all_prompts_llm --> pkg_session_title
  pkg_session_title_all_prompts_llm --> pkg_session_title_llm
  pkg_session_title_first_prompt_llm --> pkg_llm
  pkg_session_title_first_prompt_llm --> pkg_native_runtime
  pkg_session_title_first_prompt_llm --> pkg_session
  pkg_session_title_first_prompt_llm --> pkg_session_title
  pkg_session_title_first_prompt_llm --> pkg_session_title_llm
  pkg_webhook_github --> pkg_credentials
  pkg_webhook_github --> pkg_http_routes
  pkg_webhook_github --> pkg_llm
  pkg_webhook_github --> pkg_native_runtime
  pkg_webhook_github --> pkg_native_session_execution
  pkg_webhook_github --> pkg_session
  pkg_webhook_github --> pkg_webhook
  pkg_agent_instructions --> pkg_fs
  pkg_agent_instructions --> pkg_home_paths
  pkg_agent_instructions --> pkg_llm
  pkg_agent_instructions --> pkg_native_runtime
  pkg_agent_instructions --> pkg_native_tools
  pkg_agent_instructions --> pkg_session
  pkg_agent_instructions --> pkg_session_reference
```

| 包 | 分组 | Peer 依赖 |
| --- | --- | --- |
| [`atomic-write`](../../Core/util/atomic-write) | `util` | — |
| [`brand`](../../Core/util/brand) | `util` | — |
| [`chunked-list`](../../Core/util/chunked-list) | `util` | — |
| [`deque`](../../Core/util/deque) | `util` | — |
| [`errors`](../../Core/util/errors) | `util` | — |
| [`home-paths`](../../Core/util/home-paths) | `util` | — |
| [`http-proxy`](../../Core/util/http-proxy) | `util` | — |
| [`json-rpc-line`](../../Core/util/json-rpc-line) | `util` | — |
| [`native-command`](../../Core/util/native-command) | `util` | — |
| [`output-retention`](../../Core/util/output-retention) | `util` | — |
| [`package-manifest`](../../Core/util/package-manifest) | `util` | — |
| [`timeout`](../../Core/util/timeout) | `util` | — |
| [`util-crypto`](../../Core/util/crypto) | `util` | — |
| [`util-time`](../../Core/util/time) | `util` | — |
| [`util-values`](../../Core/util/values) | `util` | — |
| [`util-workspace-path`](../../Core/util/workspace-path) | `util` | — |
| [`native-model-selection`](../../Engine/llm/native-model-selection) | `llm` | — |
| [`approval-definition`](../../Engine/core/approval-definition) | `core` | — |
| [`code-runtime-definition`](../../Engine/core/code-runtime-definition) | `core` | — |
| [`native-headless`](../../Engine/core/native-headless) | `core` | — |
| [`native-jobs`](../../Engine/core/native-jobs) | `core` | — |
| [`native-model-execution`](../../Engine/core/native-model-execution) | `core` | — |
| [`native-prompt`](../../Engine/core/native-prompt) | `core` | — |
| [`native-session-execution`](../../Engine/core/native-session-execution) | `core` | — |
| [`native-tools`](../../Engine/core/native-tools) | `core` | — |
| [`command-goal`](../../Engine/goal/command-goal) | `goal` | — |
| [`tool-goal`](../../Engine/goal/tool-goal) | `goal` | — |
| [`skill-badge`](../../Modules/Official/skill/skill-badge) | `skill` | — |
| [`acp-protocol`](../../Modules/Official/subagent/acp-protocol) | `subagent` | — |
| [`native-subagent`](../../Engine/subagent/native-subagent) | `subagent` | — |
| [`native-tool-subagent-list-agents`](../../Engine/subagent/native-tool-subagent-list-agents) | `subagent` | — |
| [`subagent-protocol`](../../Engine/subagent/subagent-protocol) | `subagent` | — |
| [`tool-subagent`](../../Engine/subagent/tool-subagent) | `subagent` | — |
| [`tool-subagent-control`](../../Engine/subagent/tool-subagent-control) | `subagent` | — |
| [`native-acp`](../../Programs/ACP/packages/native-acp) | `acp` | — |
| [`api-workspace-files`](../../Programs/Web/api/workspace-files) | `api` | — |
| [`native-jobs-controller`](../../Programs/Web/api/native-jobs-controller) | `api` | — |
| [`native-web-session-controller`](../../Programs/Web/api/native-web-session-controller) | `api` | — |
| [`client-connection`](../../Programs/Web/client/connection) | `client` | — |
| [`client-file-upload`](../../Programs/Web/client/file-upload) | `client` | — |
| [`client-locale`](../../Programs/Web/client/locale) | `client` | — |
| [`client-modules`](../../Programs/Web/client/modules) | `client` | — |
| [`client-resources`](../../Programs/Web/client/resources) | `client` | — |
| [`client-store`](../../Programs/Web/client/store) | `client` | — |
| [`client-ui-approval`](../../Programs/Web/client/ui-approval) | `client` | — |
| [`client-ui-attachment`](../../Programs/Web/client/ui-attachment) | `client` | — |
| [`client-ui-brand-official`](../../Programs/Web/client/ui-brand-official) | `client` | — |
| [`client-ui-commands`](../../Programs/Web/client/ui-commands) | `client` | — |
| [`client-ui-context-insight`](../../Programs/Web/client/ui-context-insight) | `client` | — |
| [`client-ui-conversation`](../../Programs/Web/client/ui-conversation) | `client` | — |
| [`client-ui-dockkit`](../../Programs/Web/client/ui-dockkit) | `client` | — |
| [`client-ui-input-trigger`](../../Programs/Web/client/ui-input-trigger) | `client` | — |
| [`client-ui-jobs`](../../Programs/Web/client/ui-jobs) | `client` | — |
| [`client-ui-layout`](../../Programs/Web/client/ui-layout) | `client` | — |
| [`client-ui-message-feedback`](../../Programs/Web/client/ui-message-feedback) | `client` | — |
| [`client-ui-model-selection`](../../Programs/Web/client/ui-model-selection) | `client` | — |
| [`client-ui-open-in-app`](../../Programs/Web/client/ui-open-in-app) | `client` | — |
| [`client-ui-permission-presets`](../../Programs/Web/client/ui-permission-presets) | `client` | — |
| [`client-ui-pet`](../../Programs/Web/client/ui-pet) | `client` | — |
| [`client-ui-plan`](../../Programs/Web/client/ui-plan) | `client` | — |
| [`client-ui-primitives`](../../Programs/Web/client/ui-primitives) | `client` | — |
| [`client-ui-reference`](../../Programs/Web/client/ui-reference) | `client` | — |
| [`client-ui-schedule`](../../Programs/Web/client/ui-schedule) | `client` | — |
| [`client-ui-session`](../../Programs/Web/client/ui-session) | `client` | — |
| [`client-ui-settings`](../../Programs/Web/client/ui-settings) | `client` | — |
| [`client-ui-settings-general`](../../Programs/Web/client/ui-settings-general) | `client` | — |
| [`client-ui-settings-models`](../../Programs/Web/client/ui-settings-models) | `client` | — |
| [`client-ui-settings-plugin-inventory`](../../Programs/Web/client/ui-settings-plugin-inventory) | `client` | — |
| [`client-ui-settings-plugins`](../../Programs/Web/client/ui-settings-plugins) | `client` | — |
| [`client-ui-sidebar`](../../Programs/Web/client/ui-sidebar) | `client` | — |
| [`client-ui-sidebar-right`](../../Programs/Web/client/ui-sidebar-right) | `client` | — |
| [`client-ui-skill`](../../Programs/Web/client/ui-skill) | `client` | — |
| [`client-ui-slots`](../../Programs/Web/client/ui-slots) | `client` | — |
| [`client-ui-subagent`](../../Programs/Web/client/ui-subagent) | `client` | — |
| [`client-ui-theme`](../../Programs/Web/client/ui-theme) | `client` | — |
| [`client-ui-tool`](../../Programs/Web/client/ui-tool) | `client` | — |
| [`client-ui-trajectory`](../../Programs/Web/client/ui-trajectory) | `client` | — |
| [`client-ui-workflow-run`](../../Programs/Web/client/ui-workflow-run) | `client` | — |
| [`client-web`](../../Programs/Web/client/web) | `client` | — |
| [`code-runtime-process-sandbox`](../../Modules/Official/code-runtime/code-runtime-process-sandbox) | `code-runtime` | — |
| [`native-code-runtime`](../../Modules/Official/code-runtime/native-code-runtime) | `code-runtime` | — |
| [`tool-code-runtime`](../../Modules/Official/code-runtime/tool-code-runtime) | `code-runtime` | — |
| [`computer-use`](../../Modules/Official/computer-use/computer-use) | `computer-use` | — |
| [`native-time-context`](../../Engine/context/native-time-context) | `context` | — |
| [`request-context`](../../Engine/context/request-context) | `context` | — |
| [`request-context-definition`](../../Engine/context/request-context-definition) | `context` | — |
| [`tmux-context-definition`](../../Engine/context/tmux-context-definition) | `context` | — |
| [`host-directory-picker`](../../Programs/Web/host/directory-picker) | `host` | — |
| [`host-directory-picker-auto`](../../Programs/Web/host/directory-picker-auto) | `host` | — |
| [`host-directory-picker-browse`](../../Programs/Web/host/directory-picker-browse) | `host` | — |
| [`host-directory-picker-native`](../../Programs/Web/host/directory-picker-native) | `host` | — |
| [`native-ide`](../../Programs/Web/host/native-ide) | `host` | — |
| [`native-schedule-controller`](../../Programs/Web/host/native-schedule-controller) | `host` | — |
| [`native-web-assets`](../../Programs/Web/host/native-web-assets) | `host` | — |
| [`native-web-host`](../../Programs/Web/host/native-web-host) | `host` | — |
| [`ide-code-oss`](../../Modules/Official/ide/ide-code-oss) | `ide` | — |
| [`native-approval`](../../Modules/Official/interaction/native-approval) | `interaction` | — |
| [`tool-ask-user`](../../Modules/Official/interaction/tool-ask-user) | `interaction` | — |
| [`user-question-broker`](../../Modules/Official/interaction/user-question-broker) | `interaction` | — |
| [`user-questions`](../../Modules/Official/interaction/user-questions) | `interaction` | — |
| [`native-tool-jobs`](../../Engine/jobs/native-tool-jobs) | `jobs` | — |
| [`mcp-client`](../../Modules/Official/mcp/mcp-client) | `mcp` | — |
| [`agent-preset-standing`](../../Engine/preset/agent-preset-standing) | `preset` | — |
| [`agent-presets`](../../Engine/preset/agent-presets) | `preset` | — |
| [`native-persona`](../../Engine/preset/native-persona) | `preset` | — |
| [`invariants`](../../Core/runtime-diagnostics/invariants) | `runtime-diagnostics` | — |
| [`native-runtime`](../../Core/runtime-diagnostics/native-runtime) | `runtime-diagnostics` | — |
| [`native-sandbox-policy`](../../Modules/Official/sandbox/native-sandbox-policy) | `sandbox` | — |
| [`sandbox-local`](../../Modules/Official/sandbox/sandbox-local) | `sandbox` | — |
| [`sandbox-windows-acl`](../../Modules/Official/sandbox/sandbox-windows-acl) | `sandbox` | — |
| [`native-sdk-server`](../../Programs/SDK/packages/native-server) | `sdk` | — |
| [`session-format`](../../Engine/session/session-format) | `session` | — |
| [`session-format-v0-to-v1`](../../Engine/session/session-format-v0-to-v1) | `session` | — |
| [`session-format-v1-to-v2`](../../Engine/session/session-format-v1-to-v2) | `session` | — |
| [`session-format-v2-to-v3`](../../Engine/session/session-format-v2-to-v3) | `session` | — |
| [`shell-env`](../../Modules/Official/shell/shell-env) | `shell` | — |
| [`shell-process-local`](../../Modules/Official/shell/shell-process-local) | `shell` | — |
| [`shell-sandbox-core`](../../Modules/Official/shell/shell-sandbox-core) | `shell` | — |
| [`storage`](../../Core/storage/storage) | `storage` | — |
| [`storage-json`](../../Core/storage/storage-json) | `storage` | — |
| [`win32-process`](../../Core/subprocess/win32-process) | `subprocess` | — |
| [`client-test-runtime`](../../Tests/test-support/client-runtime) | `test-support` | — |
| [`llm-mock-server`](../../Tests/test-support/llm-mock-server) | `test-support` | — |
| [`native-tui`](../../Programs/TUI/native-tui) | `TUI` | — |
| [`tool-ralph`](../../Engine/workflow/tool-ralph) | `workflow` | — |
| [`workflow`](../../Engine/workflow/workflow) | `workflow` | — |
| [`workflow-worker-thread`](../../Engine/workflow/workflow-worker-thread) | `workflow` | — |
| [`workspace-definition`](../../Engine/workspace/workspace-definition) | `workspace` | — |
| [`http-routes`](../../Core/util/http-routes) | `util` | [`native-runtime`](../../Core/runtime-diagnostics/native-runtime) |
| [`launch-environment`](../../Core/util/launch-environment) | `util` | [`native-runtime`](../../Core/runtime-diagnostics/native-runtime) |
| [`deepseek-llm-api-extensions`](../../Modules/Official/llm/deepseek-llm-api-extensions) | `llm` | [`native-runtime`](../../Core/runtime-diagnostics/native-runtime) |
| [`llm`](../../Engine/llm/llm) | `llm` | [`errors`](../../Core/util/errors) |
| [`goal-round-driver`](../../Engine/goal/goal-round-driver) | `goal` | [`invariants`](../../Core/runtime-diagnostics/invariants) |
| [`attachment`](../../Modules/Official/attachment/attachment) | `attachment` | [`brand`](../../Core/util/brand), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime) |
| [`client-ui-renderer`](../../Programs/Web/client/ui-renderer) | `client` | [`client-ui-slots`](../../Programs/Web/client/ui-slots) |
| [`client-ui-user-questions`](../../Programs/Web/client/ui-user-questions) | `client` | [`user-questions`](../../Modules/Official/interaction/user-questions) |
| [`credentials`](../../Modules/Official/credentials/credentials) | `credentials` | [`native-runtime`](../../Core/runtime-diagnostics/native-runtime) |
| [`e2b`](../../Modules/Official/e2b/e2b) | `e2b` | [`http-proxy`](../../Core/util/http-proxy) |
| [`tool-call-timeout-policy`](../../Modules/Official/guard/timeout-policy) | `guard` | [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-tools`](../../Engine/core/native-tools) |
| [`anonymous-user-id`](../../Core/identity/anonymous-user-id) | `identity` | [`brand`](../../Core/util/brand), [`home-paths`](../../Core/util/home-paths) |
| [`lsp`](../../Modules/Official/lsp/lsp) | `lsp` | [`brand`](../../Core/util/brand) |
| [`settings-definition`](../../Core/settings/settings-definition) | `settings` | [`brand`](../../Core/util/brand), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`util-values`](../../Core/util/values) |
| [`storage-domain`](../../Core/storage/storage-domain) | `storage` | [`invariants`](../../Core/runtime-diagnostics/invariants) |
| [`storage-sqlite`](../../Core/storage/storage-sqlite) | `storage` | [`storage`](../../Core/storage/storage) |
| [`subprocess`](../../Core/subprocess/subprocess) | `subprocess` | [`http-proxy`](../../Core/util/http-proxy), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime) |
| [`terminal`](../../Modules/Official/terminal/terminal) | `terminal` | [`brand`](../../Core/util/brand) |
| [`tool-workflow`](../../Engine/workflow/tool-workflow) | `workflow` | [`invariants`](../../Core/runtime-diagnostics/invariants) |
| [`workspace`](../../Modules/Official/workspace/workspace) | `workspace` | [`invariants`](../../Core/runtime-diagnostics/invariants) |
| [`session`](../../Engine/core/session) | `core` | [`llm`](../../Engine/llm/llm) |
| [`skill`](../../Modules/Official/skill/skill) | `skill` | [`llm`](../../Engine/llm/llm) |
| [`codex-app-server`](../../Modules/Official/subagent/codex-app-server) | `subagent` | [`llm`](../../Engine/llm/llm), [`native-subagent`](../../Engine/subagent/native-subagent) |
| [`web`](../../Modules/Official/web/web) | `web` | [`launch-environment`](../../Core/util/launch-environment), [`llm`](../../Engine/llm/llm), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-tools`](../../Engine/core/native-tools) |
| [`attachment-local`](../../Modules/Official/attachment/attachment-local) | `attachment` | [`attachment`](../../Modules/Official/attachment/attachment), [`home-paths`](../../Core/util/home-paths), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime) |
| [`authorization`](../../Modules/Official/credentials/authorization) | `credentials` | [`credentials`](../../Modules/Official/credentials/credentials), [`invariants`](../../Core/runtime-diagnostics/invariants), [`llm`](../../Engine/llm/llm), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime) |
| [`credentials-local`](../../Modules/Official/credentials/credentials-local) | `credentials` | [`atomic-write`](../../Core/util/atomic-write), [`credentials`](../../Modules/Official/credentials/credentials), [`home-paths`](../../Core/util/home-paths), [`launch-environment`](../../Core/util/launch-environment), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime) |
| [`subprocess-e2b`](../../Modules/Official/e2b/subprocess-e2b) | `e2b` | [`e2b`](../../Modules/Official/e2b/e2b), [`subprocess`](../../Core/subprocess/subprocess), [`timeout`](../../Core/util/timeout) |
| [`host-open-in-app`](../../Programs/Web/host/open-in-app) | `host` | [`http-routes`](../../Core/util/http-routes) |
| [`commands`](../../Modules/Official/interaction/commands) | `interaction` | [`attachment`](../../Modules/Official/attachment/attachment), [`invariants`](../../Core/runtime-diagnostics/invariants) |
| [`tool-lsp`](../../Modules/Official/lsp/tool-lsp) | `lsp` | [`llm`](../../Engine/llm/llm), [`lsp`](../../Modules/Official/lsp/lsp), [`timeout`](../../Core/util/timeout) |
| [`settings`](../../Modules/Official/settings/settings) | `settings` | [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`settings-definition`](../../Core/settings/settings-definition) |
| [`tool-bash-persistent`](../../Modules/Official/shell/tool-bash-persistent) | `shell` | [`terminal`](../../Modules/Official/terminal/terminal), [`timeout`](../../Core/util/timeout) |
| [`tool-pwsh-persistent`](../../Modules/Official/shell/tool-pwsh-persistent) | `shell` | [`terminal`](../../Modules/Official/terminal/terminal), [`timeout`](../../Core/util/timeout) |
| [`subprocess-local`](../../Core/subprocess/subprocess-local) | `subprocess` | [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`subprocess`](../../Core/subprocess/subprocess), [`timeout`](../../Core/util/timeout) |
| [`tool-terminal`](../../Modules/Official/terminal/tool-terminal) | `terminal` | [`output-retention`](../../Core/util/output-retention), [`terminal`](../../Modules/Official/terminal/terminal) |
| [`terminal-ui`](../../Programs/TUI/terminal-ui) | `TUI` | [`llm`](../../Engine/llm/llm) |
| [`llm-retry`](../../Engine/llm/llm-retry) | `llm` | [`brand`](../../Core/util/brand), [`invariants`](../../Core/runtime-diagnostics/invariants), [`llm`](../../Engine/llm/llm), [`native-model-execution`](../../Engine/core/native-model-execution), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`session`](../../Engine/core/session), [`timeout`](../../Core/util/timeout) |
| [`plugin-package-inventory-deepseek`](../../Modules/Official/llm/plugin-package-inventory-deepseek) | `llm` | [`deepseek-llm-api-extensions`](../../Modules/Official/llm/deepseek-llm-api-extensions), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`session`](../../Engine/core/session) |
| [`session-log-deepseek`](../../Modules/Official/llm/session-log-deepseek) | `llm` | [`deepseek-llm-api-extensions`](../../Modules/Official/llm/deepseek-llm-api-extensions), [`invariants`](../../Core/runtime-diagnostics/invariants), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`session`](../../Engine/core/session) |
| [`goal`](../../Engine/goal/goal) | `goal` | [`brand`](../../Core/util/brand), [`invariants`](../../Core/runtime-diagnostics/invariants), [`llm`](../../Engine/llm/llm), [`session`](../../Engine/core/session) |
| [`archify`](../../Modules/Official/skill/archify) | `skill` | [`llm`](../../Engine/llm/llm), [`shell-env`](../../Modules/Official/shell/shell-env), [`skill`](../../Modules/Official/skill/skill) |
| [`tool-skill`](../../Modules/Official/skill/tool-skill) | `skill` | [`llm`](../../Engine/llm/llm), [`skill`](../../Modules/Official/skill/skill) |
| [`sdk-protocol`](../../Engine/subagent/sdk-protocol) | `subagent` | [`llm`](../../Engine/llm/llm), [`native-session-execution`](../../Engine/core/native-session-execution), [`session`](../../Engine/core/session), [`subagent-protocol`](../../Engine/subagent/subagent-protocol) |
| [`tool-web`](../../Modules/Official/web/tool-web) | `web` | [`llm`](../../Engine/llm/llm), [`native-prompt`](../../Engine/core/native-prompt), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-tools`](../../Engine/core/native-tools), [`web`](../../Modules/Official/web/web) |
| [`web-fetch-http`](../../Modules/Official/web/web-fetch-http) | `web` | [`http-proxy`](../../Core/util/http-proxy), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`timeout`](../../Core/util/timeout), [`web`](../../Modules/Official/web/web) |
| [`web-search-deepseek`](../../Modules/Official/web/web-search-deepseek) | `web` | [`credentials`](../../Modules/Official/credentials/credentials), [`launch-environment`](../../Core/util/launch-environment), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-tools`](../../Engine/core/native-tools), [`settings-definition`](../../Core/settings/settings-definition), [`web`](../../Modules/Official/web/web) |
| [`web-search-exa`](../../Modules/Official/web/web-search-exa) | `web` | [`launch-environment`](../../Core/util/launch-environment), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`web`](../../Modules/Official/web/web) |
| [`web-search-perplexity`](../../Modules/Official/web/web-search-perplexity) | `web` | [`launch-environment`](../../Core/util/launch-environment), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`web`](../../Modules/Official/web/web) |
| [`spill`](../../Modules/Official/spill/spill) | `spill` | [`brand`](../../Core/util/brand), [`llm`](../../Engine/llm/llm), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`session`](../../Engine/core/session) |
| [`tool-todo`](../../Modules/Official/todo/tool-todo) | `todo` | [`invariants`](../../Core/runtime-diagnostics/invariants), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`native-tools`](../../Engine/core/native-tools), [`session`](../../Engine/core/session) |
| [`client-native-session`](../../Programs/Web/client/native-session) | `client` | [`session`](../../Engine/core/session) |
| [`client-ui-deliverables`](../../Programs/Web/client/ui-deliverables) | `client` | [`session`](../../Engine/core/session) |
| [`compaction`](../../Engine/compaction/compaction) | `compaction` | [`brand`](../../Core/util/brand), [`commands`](../../Modules/Official/interaction/commands), [`invariants`](../../Core/runtime-diagnostics/invariants), [`llm`](../../Engine/llm/llm), [`native-session-execution`](../../Engine/core/native-session-execution), [`session`](../../Engine/core/session) |
| [`rsi-policy`](../../Engine/context/rsi-policy) | `context` | [`atomic-write`](../../Core/util/atomic-write), [`home-paths`](../../Core/util/home-paths), [`llm`](../../Engine/llm/llm), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`session`](../../Engine/core/session) |
| [`deepseek-account`](../../Modules/Official/credentials/deepseek-account) | `credentials` | [`authorization`](../../Modules/Official/credentials/authorization), [`credentials`](../../Modules/Official/credentials/credentials), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime) |
| [`sandbox`](../../Modules/Official/sandbox/sandbox) | `sandbox` | [`session`](../../Engine/core/session) |
| [`session-format-catalog`](../../Engine/session/session-format-catalog) | `session` | [`session`](../../Engine/core/session) |
| [`session-persistence`](../../Engine/session/session-persistence) | `session` | [`brand`](../../Core/util/brand), [`session`](../../Engine/core/session), [`timeout`](../../Core/util/timeout) |
| [`session-projection`](../../Engine/session/session-projection) | `session` | [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`session`](../../Engine/core/session) |
| [`settings-file`](../../Modules/Official/settings/settings-file) | `settings` | [`atomic-write`](../../Core/util/atomic-write), [`home-paths`](../../Core/util/home-paths), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`settings`](../../Modules/Official/settings/settings), [`settings-definition`](../../Core/settings/settings-definition) |
| [`session-snapshot`](../../Tests/test-support/session-snapshot) | `test-support` | [`session`](../../Engine/core/session) |
| [`token-meter`](../../Engine/llm/token-meter) | `llm` | [`attachment`](../../Modules/Official/attachment/attachment), [`compaction`](../../Engine/compaction/compaction), [`llm`](../../Engine/llm/llm), [`llm-retry`](../../Engine/llm/llm-retry), [`session`](../../Engine/core/session), [`session-projection`](../../Engine/session/session-projection) |
| [`native-agent`](../../Engine/core/native-agent) | `core` | [`llm`](../../Engine/llm/llm), [`session`](../../Engine/core/session), [`session-projection`](../../Engine/session/session-projection) |
| [`fs`](../../Modules/Official/fs/fs) | `fs` | [`brand`](../../Core/util/brand), [`sandbox`](../../Modules/Official/sandbox/sandbox) |
| [`tool-fs-search`](../../Modules/Official/fs/tool-fs-search) | `fs` | [`errors`](../../Core/util/errors), [`native-prompt`](../../Engine/core/native-prompt), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-tools`](../../Engine/core/native-tools), [`spill`](../../Modules/Official/spill/spill), [`subprocess`](../../Core/subprocess/subprocess) |
| [`acp-child`](../../Modules/Official/subagent/acp-child) | `subagent` | [`acp-protocol`](../../Modules/Official/subagent/acp-protocol), [`attachment`](../../Modules/Official/attachment/attachment), [`credentials`](../../Modules/Official/credentials/credentials), [`llm`](../../Engine/llm/llm), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-subagent`](../../Engine/subagent/native-subagent), [`sandbox`](../../Modules/Official/sandbox/sandbox), [`session`](../../Engine/core/session), [`subprocess`](../../Core/subprocess/subprocess) |
| [`sdk-runtime`](../../Engine/subagent/sdk-runtime) | `subagent` | [`llm`](../../Engine/llm/llm), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-subagent`](../../Engine/subagent/native-subagent), [`sandbox`](../../Modules/Official/sandbox/sandbox), [`session`](../../Engine/core/session), [`subprocess`](../../Core/subprocess/subprocess) |
| [`subagent-claude-code`](../../Modules/Official/subagent/subagent-claude-code) | `subagent` | [`credentials`](../../Modules/Official/credentials/credentials), [`llm`](../../Engine/llm/llm), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-subagent`](../../Engine/subagent/native-subagent), [`sandbox`](../../Modules/Official/sandbox/sandbox), [`subprocess`](../../Core/subprocess/subprocess), [`timeout`](../../Core/util/timeout) |
| [`spill-local`](../../Modules/Official/spill/spill-local) | `spill` | [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`spill`](../../Modules/Official/spill/spill) |
| [`spill-policy`](../../Modules/Official/spill/spill-policy) | `spill` | [`llm`](../../Engine/llm/llm), [`output-retention`](../../Core/util/output-retention), [`session`](../../Engine/core/session), [`spill`](../../Modules/Official/spill/spill) |
| [`task-scheduler`](../../Modules/Official/automation/task-scheduler) | `automation` | [`goal`](../../Engine/goal/goal), [`llm`](../../Engine/llm/llm), [`session`](../../Engine/core/session) |
| [`client-native-application`](../../Programs/Web/client/native-application) | `client` | [`client-native-session`](../../Programs/Web/client/native-session), [`client-ui-approval`](../../Programs/Web/client/ui-approval), [`client-ui-tool`](../../Programs/Web/client/ui-tool), [`client-ui-user-questions`](../../Programs/Web/client/ui-user-questions), [`native-model-selection`](../../Engine/llm/native-model-selection), [`session`](../../Engine/core/session), [`tool-todo`](../../Modules/Official/todo/tool-todo) |
| [`client-ui-goal`](../../Programs/Web/client/ui-goal) | `client` | [`goal`](../../Engine/goal/goal) |
| [`command-compact`](../../Engine/compaction/command-compact) | `compaction` | [`commands`](../../Modules/Official/interaction/commands), [`compaction`](../../Engine/compaction/compaction) |
| [`context-insight`](../../Engine/context/context-insight) | `context` | [`commands`](../../Modules/Official/interaction/commands), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`session`](../../Engine/core/session), [`session-projection`](../../Engine/session/session-projection) |
| [`command-feedback`](../../Modules/Official/feedback/command-feedback) | `feedback` | [`anonymous-user-id`](../../Core/identity/anonymous-user-id), [`commands`](../../Modules/Official/interaction/commands), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`session`](../../Engine/core/session), [`session-persistence`](../../Engine/session/session-persistence) |
| [`sdk-client`](../../Programs/SDK/packages/client) | `sdk` | [`llm`](../../Engine/llm/llm), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`sandbox`](../../Modules/Official/sandbox/sandbox), [`sdk-protocol`](../../Engine/subagent/sdk-protocol), [`session`](../../Engine/core/session) |
| [`session-persistence-jsonl`](../../Engine/session/session-persistence-jsonl) | `session` | [`session`](../../Engine/core/session), [`session-persistence`](../../Engine/session/session-persistence) |
| [`session-projection-cache`](../../Engine/session/session-projection-cache) | `session` | [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`session`](../../Engine/core/session), [`session-projection`](../../Engine/session/session-projection), [`storage-domain`](../../Core/storage/storage-domain) |
| [`session-stats`](../../Engine/session/session-stats) | `session` | [`llm`](../../Engine/llm/llm), [`session-projection`](../../Engine/session/session-projection) |
| [`session-turn-outline`](../../Engine/session/session-turn-outline) | `session` | [`llm`](../../Engine/llm/llm), [`session`](../../Engine/core/session), [`session-projection`](../../Engine/session/session-projection) |
| [`task-evidence`](../../Engine/session/task-evidence) | `session` | [`atomic-write`](../../Core/util/atomic-write), [`home-paths`](../../Core/util/home-paths), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`rsi-policy`](../../Engine/context/rsi-policy), [`session`](../../Engine/core/session) |
| [`shell`](../../Modules/Official/shell/shell) | `shell` | [`sandbox`](../../Modules/Official/sandbox/sandbox), [`subprocess`](../../Core/subprocess/subprocess) |
| [`terminal-bash`](../../Modules/Official/terminal/terminal-bash) | `terminal` | [`sandbox`](../../Modules/Official/sandbox/sandbox), [`subprocess`](../../Core/subprocess/subprocess), [`terminal`](../../Modules/Official/terminal/terminal) |
| [`llm-replay`](../../Tests/test-support/llm-replay) | `test-support` | [`compaction`](../../Engine/compaction/compaction), [`llm`](../../Engine/llm/llm), [`native-model-execution`](../../Engine/core/native-model-execution), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`session`](../../Engine/core/session) |
| [`llm-deepseek`](../../Modules/Official/llm/llm-deepseek) | `llm` | [`anonymous-user-id`](../../Core/identity/anonymous-user-id), [`atomic-write`](../../Core/util/atomic-write), [`attachment`](../../Modules/Official/attachment/attachment), [`credentials`](../../Modules/Official/credentials/credentials), [`deepseek-llm-api-extensions`](../../Modules/Official/llm/deepseek-llm-api-extensions), [`fs`](../../Modules/Official/fs/fs), [`home-paths`](../../Core/util/home-paths), [`launch-environment`](../../Core/util/launch-environment), [`llm`](../../Engine/llm/llm), [`native-session-execution`](../../Engine/core/native-session-execution), [`timeout`](../../Core/util/timeout) |
| [`llm-pi-ai`](../../Modules/Official/llm/llm-pi-ai) | `llm` | [`attachment`](../../Modules/Official/attachment/attachment), [`authorization`](../../Modules/Official/credentials/authorization), [`credentials`](../../Modules/Official/credentials/credentials), [`deepseek-account`](../../Modules/Official/credentials/deepseek-account), [`fs`](../../Modules/Official/fs/fs), [`launch-environment`](../../Core/util/launch-environment), [`llm`](../../Engine/llm/llm), [`settings-definition`](../../Core/settings/settings-definition), [`timeout`](../../Core/util/timeout) |
| [`fs-local`](../../Modules/Official/fs/fs-local) | `fs` | [`fs`](../../Modules/Official/fs/fs) |
| [`fs-observation-policy`](../../Modules/Official/fs/fs-observation-policy) | `fs` | [`fs`](../../Modules/Official/fs/fs) |
| [`native-file-reference-local`](../../Modules/Official/fs/native-file-reference-local) | `fs` | [`fs`](../../Modules/Official/fs/fs), [`native-agent`](../../Engine/core/native-agent), [`native-prompt`](../../Engine/core/native-prompt), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`native-tools`](../../Engine/core/native-tools), [`session`](../../Engine/core/session) |
| [`tool-fs`](../../Modules/Official/fs/tool-fs) | `fs` | [`approval-definition`](../../Engine/core/approval-definition), [`attachment`](../../Modules/Official/attachment/attachment), [`fs`](../../Modules/Official/fs/fs), [`llm`](../../Engine/llm/llm), [`native-model-execution`](../../Engine/core/native-model-execution), [`native-prompt`](../../Engine/core/native-prompt), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-tools`](../../Engine/core/native-tools), [`sandbox`](../../Modules/Official/sandbox/sandbox) |
| [`tool-present`](../../Modules/Official/fs/tool-present) | `fs` | [`fs`](../../Modules/Official/fs/fs), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-tools`](../../Engine/core/native-tools), [`session`](../../Engine/core/session) |
| [`tool-str-replace-editor`](../../Modules/Official/fs/tool-str-replace-editor) | `fs` | [`fs`](../../Modules/Official/fs/fs), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-tools`](../../Engine/core/native-tools), [`sandbox`](../../Modules/Official/sandbox/sandbox) |
| [`skill-filesystem`](../../Modules/Official/skill/skill-filesystem) | `skill` | [`fs`](../../Modules/Official/fs/fs), [`home-paths`](../../Core/util/home-paths), [`skill`](../../Modules/Official/skill/skill) |
| [`sdk-child`](../../Modules/Official/subagent/sdk-child) | `subagent` | [`attachment`](../../Modules/Official/attachment/attachment), [`credentials`](../../Modules/Official/credentials/credentials), [`llm`](../../Engine/llm/llm), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-subagent`](../../Engine/subagent/native-subagent), [`sdk-protocol`](../../Engine/subagent/sdk-protocol), [`sdk-runtime`](../../Engine/subagent/sdk-runtime), [`session`](../../Engine/core/session), [`subagent-protocol`](../../Engine/subagent/subagent-protocol) |
| [`plan-mode`](../../Modules/Official/plan/plan-mode) | `plan` | [`commands`](../../Modules/Official/interaction/commands), [`llm`](../../Engine/llm/llm), [`native-agent`](../../Engine/core/native-agent), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`native-tools`](../../Engine/core/native-tools), [`session`](../../Engine/core/session), [`user-questions`](../../Modules/Official/interaction/user-questions) |
| [`hook-protocol`](../../Modules/Official/hooks/hook-protocol) | `hooks` | [`invariants`](../../Core/runtime-diagnostics/invariants), [`native-agent`](../../Engine/core/native-agent), [`native-headless`](../../Engine/core/native-headless), [`session`](../../Engine/core/session), [`shell`](../../Modules/Official/shell/shell) |
| [`compaction-tool-result-pruner`](../../Engine/compaction/compaction-tool-result-pruner) | `compaction` | [`compaction`](../../Engine/compaction/compaction), [`llm`](../../Engine/llm/llm), [`session`](../../Engine/core/session), [`token-meter`](../../Engine/llm/token-meter) |
| [`file-reference`](../../Engine/context/file-reference) | `context` | [`native-agent`](../../Engine/core/native-agent), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`session`](../../Engine/core/session) |
| [`fs-e2b`](../../Modules/Official/e2b/fs-e2b) | `e2b` | [`e2b`](../../Modules/Official/e2b/e2b), [`fs`](../../Modules/Official/fs/fs) |
| [`message-feedback`](../../Modules/Official/feedback/message-feedback) | `feedback` | [`brand`](../../Core/util/brand), [`command-feedback`](../../Modules/Official/feedback/command-feedback), [`llm`](../../Engine/llm/llm), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`session`](../../Engine/core/session), [`session-persistence`](../../Engine/session/session-persistence) |
| [`repeat-tool-reminder`](../../Modules/Official/guard/repeat-tool-reminder) | `guard` | [`llm`](../../Engine/llm/llm), [`native-agent`](../../Engine/core/native-agent), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-tools`](../../Engine/core/native-tools), [`session`](../../Engine/core/session) |
| [`permission-presets`](../../Modules/Official/interaction/permission-presets) | `interaction` | [`commands`](../../Modules/Official/interaction/commands), [`native-agent`](../../Engine/core/native-agent), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`sandbox`](../../Modules/Official/sandbox/sandbox) |
| [`lsp-stdio`](../../Modules/Official/lsp/lsp-stdio) | `lsp` | [`brand`](../../Core/util/brand), [`fs`](../../Modules/Official/fs/fs), [`lsp`](../../Modules/Official/lsp/lsp), [`subprocess`](../../Core/subprocess/subprocess), [`timeout`](../../Core/util/timeout) |
| [`schedule`](../../Engine/schedule/schedule) | `schedule` | [`brand`](../../Core/util/brand), [`invariants`](../../Core/runtime-diagnostics/invariants), [`llm`](../../Engine/llm/llm), [`native-agent`](../../Engine/core/native-agent), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`native-tools`](../../Engine/core/native-tools), [`session`](../../Engine/core/session), [`session-projection`](../../Engine/session/session-projection), [`util-values`](../../Core/util/values) |
| [`session-title`](../../Engine/session/session-title) | `session` | [`brand`](../../Core/util/brand), [`invariants`](../../Core/runtime-diagnostics/invariants), [`llm`](../../Engine/llm/llm), [`native-agent`](../../Engine/core/native-agent), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`session`](../../Engine/core/session), [`session-projection`](../../Engine/session/session-projection) |
| [`bash-local`](../../Modules/Official/shell/bash-local) | `shell` | [`shell`](../../Modules/Official/shell/shell), [`subprocess`](../../Core/subprocess/subprocess), [`timeout`](../../Core/util/timeout) |
| [`pwsh-local`](../../Modules/Official/shell/pwsh-local) | `shell` | [`shell`](../../Modules/Official/shell/shell), [`subprocess`](../../Core/subprocess/subprocess), [`timeout`](../../Core/util/timeout) |
| [`tool-bash`](../../Modules/Official/shell/tool-bash) | `shell` | [`sandbox`](../../Modules/Official/sandbox/sandbox), [`shell`](../../Modules/Official/shell/shell) |
| [`tool-pwsh`](../../Modules/Official/shell/tool-pwsh) | `shell` | [`sandbox`](../../Modules/Official/sandbox/sandbox), [`shell`](../../Modules/Official/shell/shell) |
| [`native-tmux-context`](../../Modules/Official/terminal/native-tmux-context) | `terminal` | [`session`](../../Engine/core/session), [`shell`](../../Modules/Official/shell/shell), [`tmux-context-definition`](../../Engine/context/tmux-context-definition) |
| [`fs-sandbox`](../../Modules/Official/fs/fs-sandbox) | `fs` | [`fs`](../../Modules/Official/fs/fs), [`fs-local`](../../Modules/Official/fs/fs-local), [`sandbox`](../../Modules/Official/sandbox/sandbox) |
| [`hooks-claude-code`](../../Modules/Official/hooks/hooks-claude-code) | `hooks` | [`hook-protocol`](../../Modules/Official/hooks/hook-protocol), [`llm`](../../Engine/llm/llm), [`native-headless`](../../Engine/core/native-headless), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`native-subagent`](../../Engine/subagent/native-subagent), [`native-tools`](../../Engine/core/native-tools), [`request-context-definition`](../../Engine/context/request-context-definition), [`session`](../../Engine/core/session) |
| [`hooks-codex`](../../Modules/Official/hooks/hooks-codex) | `hooks` | [`hook-protocol`](../../Modules/Official/hooks/hook-protocol), [`llm`](../../Engine/llm/llm), [`native-headless`](../../Engine/core/native-headless), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`native-tools`](../../Engine/core/native-tools), [`request-context-definition`](../../Engine/context/request-context-definition), [`session`](../../Engine/core/session) |
| [`session-query`](../../Engine/session-query/session-query) | `session-query` | [`brand`](../../Core/util/brand), [`llm`](../../Engine/llm/llm), [`native-agent`](../../Engine/core/native-agent), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`session`](../../Engine/core/session), [`session-persistence`](../../Engine/session/session-persistence), [`session-projection`](../../Engine/session/session-projection), [`session-projection-cache`](../../Engine/session/session-projection-cache), [`session-title`](../../Engine/session/session-title), [`tool-todo`](../../Modules/Official/todo/tool-todo) |
| [`compaction-basic`](../../Engine/compaction/compaction-basic) | `compaction` | [`commands`](../../Modules/Official/interaction/commands), [`compaction`](../../Engine/compaction/compaction), [`compaction-tool-result-pruner`](../../Engine/compaction/compaction-tool-result-pruner), [`llm`](../../Engine/llm/llm), [`session`](../../Engine/core/session), [`token-meter`](../../Engine/llm/token-meter) |
| [`session-telemetry`](../../Engine/session/session-telemetry) | `session` | [`command-feedback`](../../Modules/Official/feedback/command-feedback), [`message-feedback`](../../Modules/Official/feedback/message-feedback), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`session`](../../Engine/core/session) |
| [`session-title-llm`](../../Engine/session/session-title-llm) | `session` | [`llm`](../../Engine/llm/llm), [`native-model-execution`](../../Engine/core/native-model-execution), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`session`](../../Engine/core/session), [`session-title`](../../Engine/session/session-title), [`timeout`](../../Core/util/timeout) |
| [`bash-sandbox`](../../Modules/Official/shell/bash-sandbox) | `shell` | [`bash-local`](../../Modules/Official/shell/bash-local), [`sandbox`](../../Modules/Official/sandbox/sandbox), [`shell`](../../Modules/Official/shell/shell) |
| [`pwsh-sandbox`](../../Modules/Official/shell/pwsh-sandbox) | `shell` | [`pwsh-local`](../../Modules/Official/shell/pwsh-local), [`sandbox`](../../Modules/Official/sandbox/sandbox), [`shell`](../../Modules/Official/shell/shell) |
| [`webhook`](../../Modules/Official/webhook/webhook) | `webhook` | [`agent-presets`](../../Engine/preset/agent-presets), [`llm`](../../Engine/llm/llm), [`native-model-execution`](../../Engine/core/native-model-execution), [`native-model-selection`](../../Engine/llm/native-model-selection), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`permission-presets`](../../Modules/Official/interaction/permission-presets), [`session`](../../Engine/core/session), [`session-title`](../../Engine/session/session-title), [`workspace-definition`](../../Engine/workspace/workspace-definition) |
| [`session-query-sqlite`](../../Engine/session-query/session-query-sqlite) | `session-query` | [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`session`](../../Engine/core/session), [`session-persistence`](../../Engine/session/session-persistence), [`session-projection`](../../Engine/session/session-projection), [`session-projection-cache`](../../Engine/session/session-projection-cache), [`session-query`](../../Engine/session-query/session-query) |
| [`tool-session-query`](../../Engine/session-query/tool-session-query) | `session-query` | [`llm`](../../Engine/llm/llm), [`native-agent`](../../Engine/core/native-agent), [`native-prompt`](../../Engine/core/native-prompt), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-tools`](../../Engine/core/native-tools), [`session`](../../Engine/core/session), [`session-projection`](../../Engine/session/session-projection), [`session-query`](../../Engine/session-query/session-query), [`timeout`](../../Core/util/timeout) |
| [`session-log-export`](../../Programs/Web/api/session-log-export) | `api` | [`attachment`](../../Modules/Official/attachment/attachment), [`commands`](../../Modules/Official/interaction/commands), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`session`](../../Engine/core/session), [`session-persistence`](../../Engine/session/session-persistence), [`session-query`](../../Engine/session-query/session-query) |
| [`session-reference`](../../Engine/context/session-reference) | `context` | [`compaction`](../../Engine/compaction/compaction), [`llm`](../../Engine/llm/llm), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`output-retention`](../../Core/util/output-retention), [`session`](../../Engine/core/session), [`session-query`](../../Engine/session-query/session-query), [`spill`](../../Modules/Official/spill/spill) |
| [`session-telemetry-otel`](../../Engine/session/session-telemetry-otel) | `session` | [`anonymous-user-id`](../../Core/identity/anonymous-user-id), [`launch-environment`](../../Core/util/launch-environment), [`llm`](../../Engine/llm/llm), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`session-telemetry`](../../Engine/session/session-telemetry) |
| [`session-title-all-prompts-llm`](../../Engine/session/session-title-all-prompts-llm) | `session` | [`llm`](../../Engine/llm/llm), [`session`](../../Engine/core/session), [`session-title`](../../Engine/session/session-title), [`session-title-llm`](../../Engine/session/session-title-llm) |
| [`session-title-first-prompt-llm`](../../Engine/session/session-title-first-prompt-llm) | `session` | [`llm`](../../Engine/llm/llm), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`session`](../../Engine/core/session), [`session-title`](../../Engine/session/session-title), [`session-title-llm`](../../Engine/session/session-title-llm) |
| [`webhook-github`](../../Modules/Official/webhook/webhook-github) | `webhook` | [`credentials`](../../Modules/Official/credentials/credentials), [`http-routes`](../../Core/util/http-routes), [`llm`](../../Engine/llm/llm), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-session-execution`](../../Engine/core/native-session-execution), [`session`](../../Engine/core/session), [`webhook`](../../Modules/Official/webhook/webhook) |
| [`agent-instructions`](../../Engine/context/agent-instructions) | `context` | [`fs`](../../Modules/Official/fs/fs), [`home-paths`](../../Core/util/home-paths), [`llm`](../../Engine/llm/llm), [`native-runtime`](../../Core/runtime-diagnostics/native-runtime), [`native-tools`](../../Engine/core/native-tools), [`session`](../../Engine/core/session), [`session-reference`](../../Engine/context/session-reference) |
