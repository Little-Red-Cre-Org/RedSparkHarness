# Background Task Runtime

English | [中文](jobs.zh.md)

The [Native job registry](../../Engine/core/native-jobs/README.md) owns in-process background work. Shell, terminal and one-shot Subagent tools submit work under the exact live [Agent](core.md). [Native job controls](../../Engine/jobs/native-tool-jobs/README.md) expose the same records to the model, and the Web Host projects job status for the Session header.

## Identity and admission

The registry assigns a [branded id](core.md#branded-ids) in the form `<kind>-N`. Reads, waits and cancellation require the same registered Agent instance that started the job. The registry checks the live-job ceiling, kind and label before invoking the producer. Jobs in either `running` or `stopping` count toward the ceiling. Each record exposes its id, kind, label, owner, status and start time, plus finish time and any detail once available.

## Execution and output

The producer receives a cancellation signal and a callback for bounded UTF-8 output. A settled job is `completed`, `failed` or `cancelled`. A final output value replaces retained live text. When the runner omits final output, the retained text stays available. Repeated reads return the retained text and truncation flag without consuming it. The Job registry keeps these records in memory. The Program logs model-visible tool responses in the Session.

## Cancellation and lifetime

Cancellation moves a live job to `stopping` and signals its producer. The producer waits for its owned resources to finish and reports the terminal outcome. A wait uses its own timeout and cancellation signal. Releasing an Agent or shutting down the Host requests cancellation and waits for its live runners to finish. An Agent, including a replacement bound to the same Session, must hold the original registration to access a job.

Source: [NativeJobRegistry](../../Engine/core/native-jobs/src/index.ts)
