# Agent Note：第二阶段任务后最小脱敏取证与隔离重放

Status: implemented

[English](2026-12-19-p2-task-evidence-and-isolated-replay.md) | 中文

## 问题

第二阶段任务取证与失败重放需要在 Native Headless 与 SDK 任务结束后导出最小、经显式授权的观察记录，同时避免泄露提示词、会话原文、密钥或家目录路径，避免导出异常改变用户任务退出码，并防止仓库内测试篡改或旧缓存文件干扰独立重放评分或移动 `stable` 指针。

## 决策

[任务取证包](../../../../rsh/Engine/session/task-evidence/README.zh.md) 提供 `taskEvidence` Native Host 服务，在 `native-headless`、`native-headless-query` 与 `native-sdk` 模板中默认关闭（`enabled: false`）。导出仅在回合结束后触发，且要求在用户受控目录 `$RSH_HOME/rsi/evidence/grants.json` 中存在匹配的工作区授权；相关路径必须严格位于工作区和 Git 根目录之外且不含符号链接。`TaskEvidence.v1` 生成随机且不派生自会话号的 `tev_` 标识，绑定 `repo_snapshot` 与 `assertion_ref.version`（隐藏断言文件 SHA-256），仅保留封闭词表结构字段（`turn_end_kind`、`exit_code`、`visible_on: original-session`、`catalog_label`），并在不做截断或删字段改写的前提下直接整份拒绝未知键、缺失字段、敏感字符串、会话标记、家目录路径、超长字符串、过期窗口及已撤销授权。

追加式 `audit.jsonl` 记录 `export`、`reject`、`replay`、`delete` 与 `revoke` 动作及脱敏原因码，并在删除样本或撤销授权后保留审计历史。`NativeHeadlessApplication.run` 与 `NativeSdkApplication.prompt` 中的任务后导出调用捕获导出错误，保证用户任务退出状态与 SDK idle 结算不受影响，且任何证据内容都不进入模型提示词或 `request/context`。

在 Python 侧，`rsi.task_evidence` 执行一致的严格 RFC 8259 JSON 解析与白名单准入校验，使用置于 `fixtures/` 之外的离线评分密钥验证 `ReplayReceipt.v1` HMAC-SHA256 签名，并在仅包含 `behavior.py` 的干净临时目录（以及 Linux 下的可选用户与挂载命名空间隔离）中重放候选行为，隔离 `tests/`、`oracle/` 与 `answer.txt` 缓存陷阱。`ReplayReceipt.v1` 故意省略工具、费用、模型与补丁绑定，且继续被 `require_score_credential` 与 `store.promote` 拒绝。

## 考虑过的替代方案

**通过黑名单或截断脱敏原始 Session JSONL 日志。** 对会话原文做遮罩或截断仍可能遗漏局部密钥或上下文结构；采用严格白名单组装与枚举前全字符串扫描可直接拦截敏感或意外字段。

**直接使用仓库内测试或 Headless 进程内交付检查作为评分依据。** 仓库内测试可被候选篡改（如先重选会话再观察），而 Headless 交付检查与被测回合共享同一进程和工作区。

## 后果

Headless 与 SDK profile 在用户在 `$RSH_HOME` 显式配置授权前不会导出任何样本，生产采用继续保持关闭，真实入口测试已验证默认关闭隔离及合成 `#415` 类观察顺序失败的干净环境重放。

## 验证

单元测试与覆盖率门禁（`task-evidence.spec.ts`、`native-headless/tests/task-evidence.spec.ts`、`native-server/tests/task-evidence.spec.ts`）、CLI 模板测试、真实入口 Headless 与 SDK mock-HTTP 端到端测试（`task-evidence-export.e2e.ts`）以及 Python 离线测试（`rsi/tests/test_task_evidence.py`）覆盖严格 JSON 异常、密钥/会话标记/家目录拦截、授权撤销、审计保留、符号链接与仓库边界、缓存免疫、仓库内测试篡改以及命名空间隔离重放。
