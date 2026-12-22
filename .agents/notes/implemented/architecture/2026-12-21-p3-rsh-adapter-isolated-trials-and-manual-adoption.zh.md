# Agent Note: Stage-3 RSH task adapter, isolated trials, and manual test-store adoption

Status: implemented

[English](2026-12-21-p3-rsh-adapter-isolated-trials-and-manual-adoption.md) | 中文

## 问题

Stage-1 只读策略加载（`@redspark/rsh-rsi-policy`）和 Stage-2 任务后证据导出（`@redspark/rsh-task-evidence`、`rsi.task_evidence`）已经提供脱敏证据与签名策略代际，但 RSH 仍缺少 Stage-3 链路：将已准入的 `TaskEvidence.v1` 样本转为 Stage-1 策略候选、在隔离干净工作区中运行真实 `dsh` trial、对照外部断言独立评分，并在不开放生产自动晋级的前提下将已验证改进人工采纳到测试 store。

## 决策

在 `rsi/src/rsi/rsh_adapter.py`、`rsi/src/rsi/rsh_p3.py`、`rsi/src/rsi/export_v1.py` 和 `rsi/src/rsi/cli.py` 新增专用的 Stage-3 RSH 管线，使 RSH 任务与内置基准目录保持隔离，在 Linux 命名空间受限环境中运行真实的 `native-headless` 与 `native-sdk` trial，并将采纳与回滚限定在带每批人工单次批准的独立测试导出 store。

## 模块分离与候选生成

`rsi/src/rsi/rsh_adapter.py` 中的 `RshTaskAdapter` 定义独立的 `RshTaskSpec`、`RshAdmittedSample`、`RshPolicyCandidate` 和 `RshProposalOutcome` 结构，不调用 `rsi.taskset.TaskSetAdapter`。它仅消费通过 `admit_rsh_evidence` 严格校验的外部 `TaskEvidence.v1` 文件，核验路径不重叠、固定 Git 快照提交、处于 `state="granted"` 且 `scope="export-replay"` 的有效授权、撤销列表、非敏感字符串以及匹配的 `assertion_ref` 摘要。

候选生成仅修改通过 `validate_rsh_policy_doc`（`rsh_session_policy_ok`）校验的 `policy.json` 字段（`checklist`、`contextPreferences`、`toolGuidance`），并将 `experience.json` 隔离在运行时提示树之外。缺失、已撤销、未授权、跨工作区、断言不匹配或空提案均返回 `RshProposalOutcome(ok=False, candidate=None)`，不会回退到默认建议。

## 隔离执行、独立评分与人工采纳

`rsi/src/rsi/rsh_p3.py` 中的 `plan_rsh_batch` 与 `register_rsh_batch` 使用 `scorer_version="rsh-hidden-oracle-1"`、`toolchain="rsh-p3"` 和 `execution_policy="rsh-isolated-v1"` 冻结成对的 baseline/candidate train 与 promotion trial，并在预登记 ledger 清单中保留每个 trial 的 `entry_profile`（`native-headless` 或 `native-sdk`）。

每个 trial 将固定 Git 快照克隆到与 trust、ledger 及 oracle 根目录隔离的临时工作区，导出隔离代际，并在 Linux 用户与挂载命名空间（`begin_user_namespace`、`finish_mount_namespace`、`drop_mount_admin`）中执行 `dsh --profile native-headless` 或 `dsh --profile native-sdk`；若限制建立失败或设置了 `RSI_CONFINE_FAIL=1`，则直接以 `TrialError` 拒绝执行，绝不回退到无限制子进程。

受限外部管理器采集不可变 Git 补丁（`patch.diff`）、签署 `ExecutionReceipt`（`authorize_rsh_execution`），并调用 `score_rsh_trial` 对施加了补丁的干净重克隆快照执行外部断言评分，使候选方篡改仓库内测试无法影响外部评分结果。超时、崩溃、模型不匹配或评估器返回 `None` 均生成 `scoreable=False` 的签名 `ScoreReceipt`，绝不记为 0 分或通过。

`adopt_rsh_candidate` 要求 `cas_store` 未声明 `"production"` 库（`trials._trusted_executor_id(trust)` 保持为 `None`），持有 `export_v1._publish_lock`，校验 baseline/candidate trial 与批次摘要的绑定关系，要求 train 与 promotion 均取得净提升，校验单次人工 `AdoptionApproval`（`approver_mode="manual"`、`ledger/consumed_approvals`），并写出新的签名 `export_v1` 代际及原子更新 `refs/stable.json`。`rsi/src/rsi/export_v1.py` 中的 `rollback_policy_export` 与 `rollback_rsh_candidate` 以严格递增的 `revision` 将 `refs/stable.json` 指回已签名的祖先代际，不改动工作区文件或已钉住的历史会话日志。`rsi/src/rsi/cli.py` 提供 `rsh-adopt` 与 `rsh-rollback` 子命令。

## 考虑过的备选方案

**直接复用 `rsi.taskset.TaskSetAdapter`。** 被否决：该适配器绑定内置 Python 评分任务（`SCORER_VERSION = "taskset-grade-1"`）、固定目录 ID 和纯文本产出，而不面向 RSH 仓库补丁及 `TaskEvidence.v1` 授权。保持 `RshTaskAdapter` 独立可防止基准泄漏并避免改动既有 Stage-1 任务集回归测试。

**接受工作区标记文件或可复用自动批准令牌。** 被否决：工作区文件处于候选可写范围内，且可复用批准会破坏每批单次人工问责。在 `_publish_lock` 锁保护下通过 `ledger/consumed_approvals` 同时登记批准摘要与标识，可拒绝重放与并发竞争（`ParentMoved`）。

**在 `refs/stable.json` 回滚时复制文件或回退 revision 编号。** 被否决：`@redspark/rsh-rsi-policy` 强制要求 `revision` 严格单调递增，且历史会话日志按首轮绑定的 `generationId` 与 `manifestDigest` 钉住策略。通过递增 `revision` 并将 `refs/stable.json` 指回已有签名祖先代际，既能通过验签又能隔离历史会话。

## 后果

目前仅独立测试 store 允许 Stage-3 策略采纳与回滚，生产晋级路径在后续阶段明确开放并审查前保持关闭。直接运行真实 `dsh` trial（`trial_runner_fn=None`）依赖 Linux 非特权用户命名空间进行子进程限制。Stage-3 在其批次清单与 `RshTaskSpec` 上携带 RSH 专用的 `entry_profile` 元数据，而不全局扩展 `rsi.trials.freeze_identity`。

## 验证

`rsi/tests/test_rsh_p3.py`（11 个单元测试，通过 CI `.github/workflows/rsi-offline-evidence.yml` 中的 `python3 -m unittest` 运行）验证了 `RshTaskAdapter` 证据准入与拒绝、Harness² proposer 接入、命名空间限制失败拒绝（`RSI_CONFINE_FAIL=1`）、抗仓库内测试篡改、`ReplayReceipt.v1`/超时/`None`/劣化候选拒绝、单次与工作区标记批准拒绝、并发采纳互斥（`ParentMoved`）、CLI `rsh-adopt`/`rsh-rollback` 与生产关闭状态。

`rsh/Programs/CLI/tests/profiles/native-sdk/rsh-p3-adoption.e2e.ts` 针对本地 HTTP OpenAI mock 验证真实的 `dsh --profile native-headless` 与 `dsh --profile native-sdk` 进程：默认关闭状态、单条 `TaskEvidence.v1` 导出、候选生成、受限批次执行、独立评分、人工采纳、`policy/applied` 与 HTTP 请求增量、重启持久化、回滚至 `g0001` 以及钉住 `g0002` 的历史会话恢复。
