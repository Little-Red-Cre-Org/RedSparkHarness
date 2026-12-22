# Agent Note: Stage-3 RSH task adapter, isolated trials, and manual test-store adoption

Status: implemented

[English](2026-12-21-p3-rsh-adapter-isolated-trials-and-manual-adoption.md) | 中文

## 问题

Stage-1 只读策略加载（`@redspark/rsh-rsi-policy`）和 Stage-2 任务后证据导出（`@redspark/rsh-task-evidence`、`rsi.task_evidence`）已经提供脱敏证据与签名策略代际，但 RSH 仍缺少 Stage-3 链路：将已准入的 `TaskEvidence.v1` 样本转为 Stage-1 策略候选、在隔离干净工作区中运行真实 `dsh` trial、对照外部断言独立评分，并在不开放生产自动晋级的前提下将已验证改进人工采纳到测试 store。

## 决策

在 `rsi/src/rsi/rsh_adapter.py`、`rsi/src/rsi/rsh_p3.py`、`rsi/src/rsi/export_v1.py` 和 `rsi/src/rsi/cli.py` 新增专用的 Stage-3 RSH 管线，使 RSH 任务与内置基准目录保持隔离，在 Linux 命名空间受限环境中运行真实的 `native-headless` 与 `native-sdk` trial，并将采纳与回滚限定在带每批人工单次批准的独立测试导出 store。

## 模块分离与候选生成

`rsi/src/rsi/rsh_adapter.py` 中的 `RshTaskAdapter` 定义独立的 `RshTaskSpec`、`RshAdmittedSample`、`RshPolicyCandidate` 和 `RshProposalOutcome` 结构，不调用 `rsi.taskset.TaskSetAdapter`。它仅消费通过 `admit_rsh_evidence` 严格校验的外部 `TaskEvidence.v1` 文件，核验路径不重叠、固定 Git 快照提交、处于 `state="granted"` 且 `scope="export-replay"` 的有效授权、撤销列表、非敏感字符串以及匹配的 `assertion_ref` 摘要。

候选生成只校验 `policy.json` 中的 `checklist`、`contextPreferences` 和 `toolGuidance`。Harness² 的提案工作目录和消息携带脱敏观察和父代策略。第三阶段管理器在提案工作目录之外保留父代经验，并在提案未提供替换版本时继续使用该经验。RSH 试次接收冻结的任务提示和导出策略。证据缺失、撤销、不匹配或为空时拒绝生成候选。

## 隔离执行、独立评分与人工采纳

`plan_rsh_batch` 和 `register_rsh_batch` 将训练任务绑定到已准入的观察，并用任务 ID、断言名称和断言摘要区分晋升任务。签名清单固定观察、授权、工作区、快照、断言、父代策略、候选策略和经验的摘要。登记和采纳时均按摘要复核当前准入状态。

每个产品试次克隆登记的快照，通过 Bubblewrap 调用 `dsh --profile native-headless` 或 `dsh --profile native-sdk`。候选工具可在试次工作区中读写文件。隔离网络通过中继访问登记的回环 HTTP 端点。执行管理器对照签名清单校验 Node 可执行文件和 DSH 构建，并对照试次身份和导出校验会话请求头、助手模型路由、回合成功完成及已应用策略。SDK 试次另需核对持久会话中的提示准入和助手交付。回执保留各次调用报告的用量，并将不完整的总量记为未知。Chat Completions 适配器在 pi-ai 规范化终止事件前检查提供方的流式事件是否上报用量，使试次回执能区分缺报与显式零。隔离失败或设置 `RSI_CONFINE_FAIL=1` 时拒绝启动。

执行管理器签署实际观察到的运行结果和采集的 Git 补丁。评分器在新副本施加补丁，并在网络隔离的只读工作区内观察行为。它在子进程外对照登记的断言。使用回调执行或评估会生成研究凭证。采纳要求隔离的产品执行及独立观察评分。

`adopt_rsh_candidate` 对照登记批次校验每份封存执行回执、授权条目和评分，核对策略差量，并消费一次性人工批准。训练必须取得净提升，晋升不得出现净退化。签名导出的判定标识对应持久化的决定摘要。采纳与回滚持有 stable 锁准备 CAS 与批准记录，最后发布签名导出指针。写入端在替换 stable 前持久化代际文件，若替换后发生中断则保留指针所指的代际。恢复流程先验证指针所指的导出，再结算已提交的发布。回滚以更高的修订号选择已签名的祖先代际，并保留历史会话绑定。

## 考虑过的备选方案

**直接复用 `rsi.taskset.TaskSetAdapter`。** 被否决：该适配器绑定内置 Python 评分任务（`SCORER_VERSION = "taskset-grade-1"`）、固定目录 ID 和纯文本产出，而不面向 RSH 仓库补丁及 `TaskEvidence.v1` 授权。保持 `RshTaskAdapter` 独立可防止基准泄漏并避免改动既有 Stage-1 任务集回归测试。

**接受工作区标记文件或可复用自动批准令牌。** 被否决：工作区文件处于候选可写范围内，且可复用批准会破坏每批单次人工问责。在 `_publish_lock` 锁保护下通过 `ledger/consumed_approvals` 同时登记批准摘要与标识，可拒绝重放与并发竞争（`ParentMoved`）。

**在 `refs/stable.json` 回滚时复制文件或回退 revision 编号。** 被否决：`@redspark/rsh-rsi-policy` 强制要求 `revision` 严格单调递增，且历史会话日志按首轮绑定的 `generationId` 与 `manifestDigest` 钉住策略。通过递增 `revision` 并将 `refs/stable.json` 指回已有签名祖先代际，既能通过验签又能隔离历史会话。

## 后果

`rsh-adopt` 和 `rsh-rollback` 在独立的 Linux 测试库中执行。产品试次需要已构建的 DSH 检出、Node、Bubblewrap、socat 和已登记的回环模型端点。生产准入保持关闭。第三阶段将 RSH 试次元数据保存在自己的清单中，避免扩展通用试次身份。

## 验证

`rsi/tests/test_rsh_p3.py` 验证证据和决定绑定、研究凭证拒绝、独立评分、发布恢复、批准消费、并发采纳、CLI 入口和生产路径关闭。

`rsh/Programs/CLI/tests/profiles/native-sdk/rsh-p3-adoption.e2e.ts` 针对本地 HTTP OpenAI mock 验证真实的 `dsh --profile native-headless` 与 `dsh --profile native-sdk` 进程：默认关闭状态、单条 `TaskEvidence.v1` 导出、候选生成、受限批次执行、独立评分、人工采纳、`policy/applied` 与 HTTP 请求增量、重启持久化、回滚至 `g0001` 以及钉住 `g0002` 的历史会话恢复。
