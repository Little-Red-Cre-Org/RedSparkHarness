# 契约 v1 兼容约定（草案，2026-12-16）

P0 冻结下面的路径和字段名。P1 只实现 `payload_kind = policy-bundle` 的只读装载。不把 `harness-tree` 清单当成 RSH 会话策略。版本不匹配或缺少必填字段时拒绝，不要猜测。未知字段忽略。

## 路径

| 文档 | 路径 |
|---|---|
| 兼容约定 | `rsi/contracts/v1/COMPATIBILITY.md` |
| PolicyBundle JSON Schema | `rsi/contracts/v1/policy-bundle.schema.json` |
| GenerationManifest JSON Schema | `rsi/contracts/v1/generation-manifest.schema.json` |
| TrialSpec JSON Schema | `rsi/contracts/v1/trial-spec.schema.json` |
| ExecutionReceipt JSON Schema | `rsi/contracts/v1/execution-receipt.schema.json` |
| ScoreReceipt JSON Schema | `rsi/contracts/v1/score-receipt.schema.json` |
| Python 构造与校验 | `rsi/src/rsi/contracts.py` |
| 已签认代际里的证明 | `<store>/generations/<id>/evidence/attestation.json` |
| 已签认代际里的清单正文 | `<store>/generations/<id>/evidence/generation-manifest.json` |
| stable 指针 | `<store>/refs/stable.json` |

`generation-manifest.json` 与仓库原有的 `manifest.json`（id、parent、content_hash）不是同一份文件。不要把 RSH 的 JSONL 会话写成这两份文件，也不要整份重写 profile。

## 谁可以装载

- `payload_kind = policy-bundle`：RSH 新会话可以只读装载的工作区策略。允许字段只有 `checklist.md`、`context_preferences.md`、`tool_guidance.md`。这三个名字对应方案第 6 节的检查清单、上下文选择偏好和工具使用建议，位于工作区策略根，不是 OpenCode 的 `tool_descriptions/tool_guidance.md`。
- `payload_kind = harness-tree`：RSI 研究用的 OpenCode harness 代际。P0 的评测晋升写的是这种清单。`rsh_session_policy_ok` 对它返回 false。P1 必须跳过，不能把其中的 system prompt 灌进用户会话。
- 其他 `payload_kind` 或 `version != 1`：拒绝。

`rsi.contracts.rsh_session_policy_ok` 是上述判断的参考实现。

## 摘要和签名

- 策略正文和代际树的 `content_digest` / `policy_digest` / `parent_digest` 使用 `rsi.store.content_hash`：sha1，16 位十六进制，与现有 generation 的 `content_hash` 相同。不要改成 sha256，否则和已有代际对不上。
- 试次绑定、批次、执行凭证、评分凭证的正文摘要是 canonical JSON 的 sha256 全长十六进制。
- canonical JSON：UTF-8，`sort_keys`，分隔符 `(',', ':')`，`ensure_ascii=false`。
- 签名是 HMAC-SHA256，十六进制，签的是去掉 `signature` 字段之后的 canonical JSON。角色只有 `orchestrator`、`execution`、`scorer`。密钥在候选工作区之外，不写入 answer、meta 或策略正文。
- 经验快照目前为空字符串。P0 不产出经验摘要。

## 指针和失败

- 读会话时只解析指针指向的那一份清单。指针文件和清单文件分开。
- 切换和回滚都是对 `refs/stable.json` 的 `os.replace`。失败时指针保持原样。
- 生产库（`<store>/library.json` 里 `library = production`）拒绝研究用的 `promote`、`commit(ref=stable)`、CLI `promote`、HTTP `/adopt` 和 smoke `gate_and_promote`。这些路径不能代替签认批次。
- 研究库仍保留手动 promote，但它写不出可被 `rsh_session_policy_ok` 接受的清单。
- 回滚不撤销用户代码、历史消息或已经发生的外部操作。生产库只允许回到当前谱系上的祖先，或一份已经签认的代际。

## 试次

- 出结果之前先把完整批次写入 `<adapter>/ledger/batches/<batch_id>.json` 并签认。批次里包含两边、每个任务、失败策略和重试上限。
- 运行目录是 `<adapter>/runs/<binding_digest>/`，不是 `runs/<tag>-<task_id>/`。标签相同不能复用另一份候选的答案。
- 断点续跑只接受同一绑定、签名有效、元数据齐全、答案非空、校验一致、`format_version = 1` 且状态为 `finished` 的目录。
- 空文件、缺元数据、校验不符、半截写入、旧版本、身份不符都不计分。
- 训练、晋升验证（代码参数名仍是 heldout）、盲测的任务集合互斥。盲测结果不能进入提案。
- 评分在独立进程里重放已封存的答案字节。候选工作区里的测试文件不能改变分数。
