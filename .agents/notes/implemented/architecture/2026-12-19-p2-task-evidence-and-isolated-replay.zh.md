# Agent Note：第二阶段任务后最小脱敏取证与隔离重放

Status: implemented

[English](2026-12-19-p2-task-evidence-and-isolated-replay.md) | 中文

## 问题

第二阶段任务取证与失败重放需要在 Native Headless 与 SDK 任务结束后导出最小、经显式授权的观察记录，同时避免泄露提示词、会话原文、密钥或家目录路径，避免导出异常改变用户任务退出码，并防止仓库内测试篡改或旧缓存文件干扰独立重放评分或移动 `stable` 指针。

## 决策

[任务取证包](../../../../rsh/Engine/session/task-evidence/README.zh.md) 提供 `taskEvidence` Native Host 服务，在 `native-headless`、`native-headless-query` 与 `native-sdk` 模板中默认关闭（`enabled: false`）。每次根回合开始前，`beginTurnExecution` 生成唯一 `tex_` 执行标识并绑定回合前真实 Git `HEAD`、授权与断言摘要，并在回合结束时传给 `exportTaskEvidence`，从而拒绝回合内快照漂移（`snapshot-drifted-during-turn`）并按单次消费约束防止跨轮借用运行记录（`missing-run-record`、`unmatched-run-execution`、`duplicate-execution`）。导出要求用户受控目录 `$RSH_HOME/rsi/evidence/grants.json` 存在匹配授权且严格位于工作区和 Git 根目录之外、无符号链接，独立核验前后 Git `HEAD`、断言 SHA-256、`TaskRunVerification.v2` 与真实执行失败态，同时扫描键值并仅在 `store.lock` 下完成审计 `'export'` 同步后公开样本。

`recordPinnedTaskObservation` 核验授权提交中观察器选定文件的 Git 对象，并读取回合准入时记录的断言版本。可信观察器在回合工作区之外对这些输入求值。运行记录绑定规范化工作区、授权、快照、断言和活动执行 ID。跟踪文件可能在结算前恢复，因此回合起止的 Git 清洁检查用于补充固定内容观察。

观察使用的 Git 子进程按对象限制输出字节数。Blob 上限允许读取超过 Node 默认子进程缓冲区大小的普通跟踪文件，提交和树仍采用该默认大小。输出超限时在调用观察器之前拒绝，错误信息省略 Git 输出、文件路径及部分内容。

追加式 `audit.jsonl` 在 TypeScript 与 Python 共享的 `<evidenceRoot>/store.lock` 互斥锁下记录 `export`、`reject`、`replay`、`delete` 与 `revoke` 安全原因码；若 `os.fsync` / `fsyncSync` 或提交阶段失败，事务逻辑在锁内截断或删除未提交字节并回滚样本、消费标记或 `revocations.json`，同时保留已提交与并发记录。`NativeHeadlessApplication.run` 与 `NativeSdkApplication.prompt` 捕获回合前绑定与回合后导出异常，保证用户退出码和 SDK idle 结算不受影响，且无证据进入模型提示词或 `request/context`。

在 Python 侧，`rsi.task_evidence` 执行一致的严格 RFC 8259 JSON 解析、键值红线扫描、封闭安全原因码，并清除 `TaskEvidenceError` 的 `__cause__` 与 `__context__`，使完整标准 traceback、异常链、审计日志与 CLI stderr 均不泄露被拒敏感标识或路径。`verify_and_replay_evidence` 与 `replay_behavior_clean` 即使在无外部包裹器直接调用时也自身强制核验全部前提与用户/挂载/`tmpfs`+`chroot`/网络（`CLONE_NEWNET`）最小隔离（`rsi.isolate`），任一前提或隔离失败即中止而不回退原进程或无隔离子进程。`ReplayReceipt.v1` 故意省略工具、费用、模型与补丁绑定，且继续被 `require_score_credential` 与 `store.promote` 拒绝。

## 考虑过的替代方案

**通过黑名单或截断脱敏原始 Session JSONL 日志。** 对会话原文做遮罩或截断仍可能遗漏局部密钥或上下文结构；采用严格白名单组装与枚举前全字符串扫描可直接拦截敏感或意外字段。

**直接使用仓库内测试或 Headless 进程内交付检查作为评分依据。** 仓库内测试可被候选篡改（如先重选会话再观察），而 Headless 交付检查与被测回合共享同一进程和工作区。

## 后果

Headless 与 SDK profile 在用户在 `$RSH_HOME` 显式配置授权前不会导出任何样本，生产采用继续保持关闭，真实入口测试已验证默认关闭隔离及合成 `#415` 类观察顺序失败的干净环境重放。

## 验证

单元测试与覆盖率门禁（`task-evidence.spec.ts`、`native-headless/tests/task-evidence.spec.ts`、`native-server/tests/task-evidence.spec.ts`）、CLI 模板测试、真实入口 Headless 与 SDK mock-HTTP 端到端测试（`task-evidence-export.e2e.ts`）以及 Python 离线测试（`rsi/tests/test_task_evidence.py`）覆盖严格 JSON 异常、密钥/会话标记/家目录拦截、授权撤销、审计保留、符号链接与仓库边界、缓存免疫、仓库内测试篡改以及命名空间隔离重放。在两个实建 profile 中，可信观察器在回合进行时对授权文件求值，当时实时跟踪文件会产生相反结果。各测试均在结算前恢复跟踪文件，并验证读取短时实时内容产生的观察会被拒绝。
