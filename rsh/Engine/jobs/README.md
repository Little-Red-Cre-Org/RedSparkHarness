---
description: "The jobs group map: background-job control — the Native registry and the model-facing job tools — for users and maintainers navigating the group."
kind: "package-group"
---

# jobs/ — background-job capability family

English | [中文](README.zh.md)

## Summary

The [Native job registry](../core/native-jobs/README.md) owns background work by Agent. The selected `native-tool-jobs` installation exposes listing, waiting, and cancellation.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | Service |
|---|---|---|
| [`native-tool-jobs`](native-tool-jobs/README.md) | Exposes Agent-owned native jobs to the selected native tool registry | native `tools` |

-----

<a id="related-documentation"></a>
## Related documentation

- [Background task runtime subsystem](../../Docs/subsystems/jobs.md) — the job types, snapshot fields, and the Native registry API.
- [Generic long-running tool runtime Agent Note](../../../.agents/notes/implemented/architecture/2026-06-20-generic-long-running-tool-runtime.md) — the design behind the background-job runtime.
- [job-registry seam Agent Note](../../../.agents/notes/archived/architecture/2026-07-26-job-registry-seam.md) — the owner-fenced registry contract and its rationale.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
