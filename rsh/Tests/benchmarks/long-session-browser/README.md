# Long-session browser benchmark

English | [中文](README.zh.md)

[long-session.bench.ts](long-session.bench.ts) measures opening a synthetic 240-turn Session, scrolling to its oldest turn, switching to Trajectory, and typing a draft during a paced reply. Three fresh Chromium processes visit built Client assets served by isolated Native Hosts. Each Host boots through the built CLI with a reduced test profile, a temporary home and workspace, and a local replay adapter.

## Run

`pnpm run test:bench` builds the workspace libraries, workers, and Web assets before running the serial benchmark inventory. With artifacts and Chromium already installed, run `pnpm exec vitest run --config vitest.bench.config.ts rsh/Tests/benchmarks/long-session-browser`.

Set `RSH_LONG_CHAT_STRESS=1` and run `pnpm exec vitest run --config vitest.bench.config.ts rsh/Tests/benchmarks/long-session-browser/long-session-switch.bench.ts` to measure one cold opening and three returns to a 1,800-turn Session. The same run probes a distinct 8,640-turn Session with a 1.14 GB JSONL log. It reports the first visible result or failure for that log. The scaffold removes the temporary logs when the tests finish.

## Measurements

The benchmark reports all three samples and the median. Open waits for the latest historical turn and a ready composer. Scroll uses a Chromium wheel event and waits for the oldest turn in the viewport. Trajectory waits for a virtualized row. Open, scroll, and Trajectory include two animation frames for a rendering opportunity.

The focused composer submits with Enter. The stream measurement records the first visible reply marker, draft typing duration, settled final answer, and Chromium main-thread task duration. Draft typing starts as soon as the first marker appears. The first real input event must observe an unfinished reply, and a keystroke after settlement must fail the same overlap check. Heap is sampled after forced GC. The benchmark reports heap, DOM counts, and timings as the Native Chromium baseline. Timing budgets require calibration on hosted CI because the Native transcript loads the complete history during open.

The synthetic fixture includes mixed-language prompts, prose, reasoning, 20 code fences, and 40 tool results. Historical Assistant messages carry compact streams built by the production accumulator. The live reply feeds 120 text deltas at 16 ms pacing through the composer, Native agent loop, transport, and persistence. All data comes from the test fixture and local replay.

The [performance decision record](../../../../.agents/notes/implemented/testing/2026-09-06-frontend-performance-budgets.md) documents the budget methodology and original Cordis workload.
