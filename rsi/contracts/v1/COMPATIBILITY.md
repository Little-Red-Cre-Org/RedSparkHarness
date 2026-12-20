# 契约 v1 兼容约定（草案，2026-12-16）

内部评测记录和产品装载格式是两套文件，名字不能混用。`rsi/contracts/v1` 与 `rsi.contracts` 只描述评测记录。这些内部记录仅供研究筛选，与 P1 导出互验相互隔离。内部 HMAC 通过不能代替导出根上的 Ed25519 互验，导出互验通过也不能把内部记录当成产品装载许可。RSH 不读取 `evidence/generation-manifest.json`、`evidence/attestation.json`，也不读取研究库的 `refs/stable.json`。产品只读取独立导出根里的 protocol v1 文件。内部记录不能授权装载。

## 内部评测记录

| 文档 | 路径 |
|---|---|
| 兼容约定 | `rsi/contracts/v1/COMPATIBILITY.md` |
| PolicyBundle JSON Schema | `rsi/contracts/v1/policy-bundle.schema.json` |
| GenerationManifest JSON Schema | `rsi/contracts/v1/generation-manifest.schema.json` |
| TrialSpec JSON Schema | `rsi/contracts/v1/trial-spec.schema.json` |
| ExecutionReceipt JSON Schema | `rsi/contracts/v1/execution-receipt.schema.json` |
| ScoreReceipt JSON Schema | `rsi/contracts/v1/score-receipt.schema.json` |
| TaskEvidence JSON Schema | `rsi/contracts/v1/task-evidence.schema.json` |
| ReplayReceipt JSON Schema | `rsi/contracts/v1/replay-receipt.schema.json` |
| Python 构造与校验 | `rsi/src/rsi/contracts.py`、`rsi/src/rsi/task_evidence.py` |
| 已签认代际里的证明 | `<research-store>/generations/<id>/evidence/attestation.json` |
| 已签认代际里的清单正文 | `<research-store>/generations/<id>/evidence/generation-manifest.json` |
| 研究库 stable 指针 | `<research-store>/refs/stable.json` |
| 研究代际历史索引 | `<research-store>/generations/<id>/manifest.json` |

`evidence/generation-manifest.json` 与仓库原有的 `manifest.json`（id、parent、content_hash）不是同一份文件，也不是产品的 `manifest.v1.json`。不要把 RSH 的 JSONL 会话写成这两份文件，也不要整份重写 profile。

## 产品导出

只有 `payload_kind=policy-bundle` 可以写入独立导出根。`harness-tree` 一律拒绝，不导入系统提示。导出根必须在研究库和候选工作区之外，路径中不能有符号链接。

| 文件 | 路径 |
|---|---|
| 导出实现 | `rsi/src/rsi/export_v1.py` |
| 签认清单 | `<export>/generations/<id>/manifest.v1.json` |
| 策略快照 | `<export>/generations/<id>/policy.json` |
| 经验快照，可省略 | `<export>/generations/<id>/experience.json` |
| stable 指针 | `<export>/refs/stable.json` |
| 撤销表，可省略 | `<export>/refs/revoked.json` |

`schemaVersion` 为 1。签认元数据只使用固定 ASCII 键，未知字段拒绝。策略正文只允许 `checklist`、`contextPreferences`、`toolGuidance`。摘要是原始快照文件的完整 SHA-256。签名是 Ed25519，分域前缀为 `rsh-rsi-manifest-v1`、`rsh-rsi-ref-v1`、`rsh-rsi-revoked-v1`。`revision` 必须严格递增。同一 revision 的重放、降低 revision，以及从撤销表删掉已撤销项，都拒绝。`experience.json` 的根摘要是 0 到 4096 个 Unicode 码点。条目最多 64 条。每条的 `id` 是 1 到 128 个码点，可选 `title` 是 1 到 256 个码点，`summary` 是 1 到 2048 个码点，可选 `sourceGenerationId` 必须是 `g` 加至少四位 ASCII 数字，全角数字不能通过。超出这些边界的条目不能导出。

`rsi.contracts.rsh_session_policy_ok` 对任何文档都返回 false。它只声明内部记录仅供研究筛选，并与 P1 导出互验隔离，不是产品装载许可。

## 摘要和签名

- 16 位 SHA-1 `content_hash` 只保留为历史索引，用来对齐已有代际。缓存目录、执行证据和采用还必须绑定完整 SHA-256：试次上的 `tree_sha256` 与 `parent_sha256`，批次上的 `candidate_sha256`、`baseline_sha256` 与 `parent_sha256`。只有 16 位相同不能复用答案，也不能晋升。
- 试次绑定、批次、执行凭证、评分凭证的正文摘要是 canonical JSON 的 SHA-256 全长十六进制。
- canonical JSON：UTF-8，`sort_keys`，分隔符 `(',', ':')`，`ensure_ascii=false`。
- 内部签名是 HMAC-SHA256，十六进制，签的是去掉 `signature` 字段之后的 canonical JSON。角色只有 `orchestrator`、`execution`、`scorer`。校验发生在可信边界内。评分进程只拿 scorer 密钥，拿不到 orchestrator 密钥，也拿不到 execution 密钥。父进程在拉起评分进程之前核对执行凭证。候选运行在独立的用户与挂载命名空间里，信任库、签名密钥、原始凭证和任务源码被空挂载挡住；这个边界建不起来就拒绝运行，不退回父进程。fork 会复制父进程已经导入的内存，所以隐藏答案不能放进候选调用的参数。密钥不写入导出，不交给 RSH，也不放进候选工作区。
- 执行凭证的签名覆盖冻结试次身份、已登记清单的 `checklist_sha256`，以及该试次的 TrialSpec 绑定摘要。执行授权另外签这份清单摘要和每一条 TrialSpec 摘要。评分签名同时覆盖执行文件摘要 `execution_sha256`、同一份答案字节的 `answer_sha256`，以及评分正文自身的 `score_sha256`。本地清单、检查点、试次行和产物都保持有效时，只换入另一批次合法签过的执行凭证和评分，续跑和采用都拒绝。`execution_sha256` 是 canonical `execution.json` 文件字节的 SHA-256。重新缩进后的执行凭证在第一次评分前就被拒绝。`score_sha256` 是去掉 `signature` 和 `score_sha256` 之后的 canonical JSON，schema 里它是必填字段；HMAC 在写入该字段之后计算，因此签名覆盖它。独立评分文件必须等于含签名的 canonical 字节。只替换该文件而执行凭证不动时，续跑和采用都拒绝。没有签名的缺失诊断写在 `diagnostics/`，不占用签名评分路径，随后的正常封存可以重新评分。升级前留在 `scores/` 里、且正文是 canonical 的无签名缺失行，会迁到 `diagnostics/` 后再评分。带有签名但验不过、或不是 canonical 的评分文件仍然拒绝。续跑校验使用调用方传入的 Ledger，不另读适配器默认账本。
- 产品签名只用 Ed25519 SPKI 公钥。导出目录不包含私钥，也不包含 HMAC 密钥。
- P2 的合成重放回执不能代替 `ScoreReceipt`。采用只接受 scorer 角色签过的独立评分凭证。

## 指针和失败

- 产品读会话时只解析导出根里的 `refs/stable.json` 和它指向的 `manifest.v1.json`。研究库指针不是这份文件。
- 研究库切换和回滚仍是对研究库 `refs/stable.json` 的 `os.replace`。失败时指针保持原样。基线清单补 `content_sha256` 时只在同目录原子替换 `manifest.json`，替换完成才登记，世代目录权限保持原样。替换中断时旧清单还在，可以再补。本版本新写的清单带 `digest_format` `sha256-v1`，并在清单落盘后把世代记入 `generations/.digest-format`。完整摘要和 `.sha256-enrolled` 同时丢失时，只要这份格式依据还在，就不能按旧清单补录。`digest_format` 不是 `sha256-v1`，或 `content_sha256` 键在但为空，都算来源不明，拒绝时 `stable.json` 和 `stable.journal` 的字节不动。
- 生产库（`<store>/library.json` 里 `library = production`）拒绝研究用的 `promote`、`commit(ref=stable)`、CLI `promote`、HTTP `/adopt` 和 smoke `gate_and_promote`。调用方传入的 channel、hidden 和审批字符串都不是隔离证明或批准。生产采用只使用 `library.json` 记录的信任根来验签和签发 attestation，调用方另给的信任目录不能代替它。`declare_library` 与 stable 提交共用同一把指针锁。提交前再次核对这份信任根仍是本次验签用的根，变了就拒绝，不移动 stable。锁内再核对库类型与验签时一致，从 research 变成 production 就拒绝。生产准入也在这把锁里再做一次。AdoptionApproval 签署前比较调用方给出的注册正文和账本里已验签的正文，同 ID、同候选树但试次不同则拒绝。验签、评分和执行授权核对使用同一份已读的封存字节，并逐条比对 `execution_sha256` 与 `answer_sha256`。AdoptionApproval 除了批次和候选 SHA-256，还签已注册批次全文的 `batch_sha256`。评分还要带上同一 `batch_id` 和该试次的 `tree_sha256`。`attested()` 只允许把 stable 移到这次验过的世代。
- 研究库仍保留手动 promote。它写出的是 harness-tree 内部清单，不能导出成产品策略。
- 回滚不撤销用户代码、历史消息或已经发生的外部操作。生产库的初始化、采用、CLI 与 HTTP 回退共用同一把指针锁。研究库 `ensure_ready`、CLI `init` 和 `commit(ref=...)` 也在这把锁里写世代并发布指针。发布前核对世代清单上的 16 位 `content_hash`。基线清单没有 `content_sha256` 键、没有 `digest_format` 键、且该世代不在 `generations/.sha256-enrolled` 和 `generations/.digest-format` 里时，16 位摘要与落盘树一致就用同目录原子替换补上完整摘要和 `digest_format` `sha256-v1`，替换完成才登记这两份依据，世代目录权限保持原样；替换中断后可以再补。升级后仍能回到原世代。本版本写出的世代仍必须同时有两份摘要，并带有上述格式依据。缺完整摘要、格式依据还在，或与落盘树不符，都不移动指针，也不按旧清单补录。已经记在 `generations/.sha256-enrolled` 里的世代，即使没有 `digest_format` 和 `generations/.digest-format`，缺完整摘要也拒绝。verify 会报告。rollback、set_ref 和恢复都不补写清单，也不移动 `stable.json` 或 `stable.journal`。`.sha256-enrolled` 或 `.digest-format` 因权限错误或其他读取错误打不开时，不等于文件不存在：verify 报告读取失败，rollback、set_ref、recover_ref 和更新登记的路径都在改写前拒绝，清单、完整登记表、`stable.json` 和 `stable.journal` 的字节不变，世代目录权限不变。新世代在写入任一份登记前先读完这两份；读失败则不追加登记，世代集合保持不变。已经有完整摘要的世代，在恢复目录模式、删除模式标记和收紧清单权限之前先完成这两次读取。`commit(ref=stable)`、`set_ref`、rollback 和 `recover_ref` 都在指针锁内先读完，随后写入沿用读到的结果，不再重读。刚写入的世代从一次读取的原字节同时得到 id 集合和回滚快照，完成核对和发布，不再为同一份登记做第二次读取。文件不存在和空文件不同：缺失不产生字节，空文件的回滚快照是空字节。共享登记的读写在库级锁内串行。锁顺序是先引用锁，再按世代区分的发布锁，再登记锁；同一线程可以重入。持有后面的锁时不再拿前面的锁。旧清单补录，以及已有完整摘要但缺登记行的世代，都在任何清单替换、目录模式或清单权限变更之前，于同一登记临界区读完两份当前快照，再按这份当前内容合并本 id，不逐份重读，也不用锁外旧集合覆盖。这一次读取若失败，清单字节、清单权限、目录模式、模式标记、两份登记及其存在性、指针和日志都保持原样。同一世代的发布和删除互斥；不同世代仍可同时核对。发布失败时从登记的当前内容里去掉这个世代的 id，其他引用已经写入的 id 保留；两份登记回写失败则两份都回到回写前的字节，世代目录保留，调用方同时看到原来的核对错误和回写失败。另一引用已通过核对但尚未写日志时，失败清理会等到该发布结束：日志和指针落下后目录保留且引用可读；若清理先完成，随后的发布在写日志前拒绝。指针文件的原子替换失败时，新日志、登记和世代目录保留，旧指针保留，已被其他引用指向的世代不删除。`recover_ref` 在判定当前世代和日志世代之前只读一次两份登记，先只读选出目标，再修改被选中的世代。登记读取错误拒绝指针，不从日志替换 `stable.json`，也不改目录模式、清单权限或目录模式标记。摘要不符的世代不被选中，其目录权限和模式标记保持原样。读取恢复后，提交和回滚仍可完成。只有确认文件不存在，才继续旧库迁移。目录模式标记打不开时同样拒绝，不把它当成没有标记。来源不明时 `stable.json` 和 `stable.journal` 的字节不动。补录前先把新清单设成只读并核对，替换后再核对一次。核对失败不登记、不移动指针；下一次核对可以补上只读权限后再登记。世代目录原本是 `0555` 时，先把原来的模式记在 `generations/` 里、进程重启后仍能读到的标记，再只在这次替换期间临时加上属主写位。恢复并确认原来的模式之后才删掉标记。恢复失败时不登记、不移动指针。下一次重试先按标记恢复并确认原来的模式，然后才登记发布。不把目录放宽到 `0777`。采用在移动指针前核对落盘树，摘要不符时删掉未发布的世代，同一候选可以再试。失配期间 `stable.json` 和 `stable.journal` 的字节保持不动。回退只接受当前谱系上的祖先、唯一的可信初始版本，或 orchestrator HMAC 验过内容与父代的 attestation。64 位十六进制占位不是签名。信任根只记在 `library.json` 的 `trust` 字段。CLI 和 HTTP 都不接受调用方另给的信任目录。attestation 必须是 canonical 字节，并且 `generation` 等于目标世代。`by=init` 只能发布唯一的无父代 base。生产库在没有 stable、且已经有这个 base 和子代时，`ensure_ready` 与 `init --from-dir` 都把指针放在这个 base 上，不选最新子代，也不先导入一个新子代。
- 导出的策略发布和吊销共用 `refs/.publish.lock`，从读到的修订号一直锁到指针替换。这把锁在 Linux 上是 `flock`，在 Windows 上是 `msvcrt` 对偏移 0 的一字节锁，空文件也能锁，加锁前不写首字节。发布的可信根来自必备的 `ExportTrust`：目的地必须等于该根，并给出工作区范围。锁内用 `ExportTrust` 里的公钥和 keyId 核对父代世代的实际文件，再核对父代清单摘要、范围、revision 和撤销。父代策略正文损坏而声明摘要未变时，发布拒绝，不移动 stable。调用方另给的密钥和 keyId 与这份配置不一致就拒绝。世代先写到同一卷的 `.staging/`，用配置的公钥验过整棵树和新指针签名，再改名进 `generations/`，然后才替换 `refs/stable.json`。签名对不上就不替换指针。吊销也在替换 `revoked.json` 之前用配置公钥验新签名，验不过就留下原来可验证的导出。失败时删掉暂存和未发布世代，旧 stable 字节保持不动。测试导出只能用 `signer-restricted-export`，生产导出拒绝这把测试密钥。`write-test-export` 必须给出 `--workspace`。`manifest.v1.json` 的字段没有变。当前签名者的 keyId 已在 `revokedSignerKeyIds` 里时，发布拒绝，旧指针保持不动。
- `run_batch` 和已登记批次的单次 `execute` 按已签清单里的 `retry_limit` 和该条试次自己的 `budget` 执行。同一清单可以同时有 30 秒和 45 秒的试次，各自按自己的预算成功。调用方另给的重试次数或超时与该条已签值不同就拒绝，也不会借一份更长的超时签出登记身份。省略 `retry_limit` 时继承已签上限；明确传入 `0` 必须与已签上限相同，并不等于省略。已签预算必须是正数秒。`0` 不会被当成 120 秒。续跑、评分和采用会核对历史签名回执里的实际尝试次数；已签上限是 0 但回执里有两次尝试的，不能复用，也不能进入评分或采用。候选从新的 Python 解释器启动，工作目录是父进程控制的启动目录，并使用 `-P`，不把候选目录放进导入路径。然后进入用户命名空间和挂载命名空间，挂载完成后放下全部权能，候选再改挂载会被拒绝。进程只接收 prompt、输入、harness，以及父进程引擎家目录里 OpenHands 配置实际点名的环境变量。这个家目录由父进程解析成绝对路径，经作业通道交给运行端。试次工作区里的 `.rsi/engine-home` 不能改所传变量，也不能改运行端使用的配置。研究凭证和 ScriptedRunner 证据即使另签执行授权和采用批准，也不能移动生产 stable。本版本没有可信执行者，生产准入保持关闭。本地执行角色自己签发的隔离证明不能充当可信执行来源。`register_batch` 和 `authorize_execution` 都拒绝空试次。空列表、缺失的试次字段或不是列表，登记时不写批次文件；授权在读取执行回执之前拒绝，旧的空批次同样拒绝，并且不写入授权文件。ScriptedRunner 对同一批次连续调用 `run_independent_batch` 时，第二次仍返回原来的研究回执，`channel` 保持 `research`，`synthetic` 为真，不补隔离证明。

## 试次

- 出结果之前先把完整批次写入 `<adapter>/ledger/batches/<batch_id>.json` 并签认。批次里包含两边、每个任务、失败策略、重试上限，以及每个任务的冻结快照（prompt、输入文件、期望输出）。登记后的冷跑、续跑、评分和采用都使用这份快照，并在命中缓存之前核对 prompt 与输入文件的摘要。事后改活题库不会改变已登记试次；同一任务 ID 换成另一份内容，或换上另一批次的凭证对，都会拒绝。已登记批次的执行凭证必须带上这份清单摘要；缺字段或摘要不符时，续跑、执行授权和采用都拒绝。
- 运行目录是 `<adapter>/runs/<binding_digest>/`。绑定摘要覆盖任务、候选的 SHA-1 索引和完整 SHA-256、父代、环境、模型与判分版本，不是 `runs/<tag>-<task_id>/`。
- 断点续跑只接受同一绑定、签名有效、元数据齐全、答案非空、校验一致、`format_version = 1` 且状态为 `finished` 的目录。
- 空文件、缺元数据、校验不符、半截写入、旧版本、身份不符都不计分。
- 训练、晋升验证（代码参数名仍是 heldout）、盲测的任务集合互斥。盲测结果不能进入提案。
- 评分在独立进程里重放已封存的答案字节。候选工作区里的测试文件不能改变分数。

## 给 P1 的核对命令

公开向量在 `rsi/tests/fixtures/protocol-v1/`。其中没有私钥。在仓库根目录执行：

```sh
PYTHONPATH=rsi/src python -m rsi.export_v1 verify \
  --store rsi/tests/fixtures/protocol-v1/positive/store \
  --public-key rsi/tests/fixtures/protocol-v1/public-keys/signer-test-1.pub.json

PYTHONPATH=rsi/src python -m rsi.export_v1 verify \
  --store rsi/tests/fixtures/protocol-v1/restricted-export/store \
  --public-key rsi/tests/fixtures/protocol-v1/restricted-export/signer.pub.json

PYTHONPATH=rsi/src python -m rsi.export_v1 write-test-export \
  --dest /tmp/rsi-restricted-export \
  --workspace /tmp/rsi-restricted-workspace
```

第三条会另写一份只含公钥的测试导出。`write-test-export` 不把私钥落盘。负例目录 `negative/bad-signature`、`negative/disallowed-field`、`negative/legacy-unsigned` 以及 `negative/parser-anomalies` 必须拒绝。
