# Agent Note: Native Context Insights

Status: implemented

English | [中文](2026-12-04-native-context-insights.zh.md)

## Problem

Users need to see what filled a model context, which requests account for usage, and how delegated Agents contributed. A Session transcript does not identify the context each request saw. A request header can also cover many requests, so counting headers alone understates activity.

## Decision

The [Context Insights client](../../../../rsh/Programs/Web/client/ui-context-insight/README.md) presents Session context, aggregate usage, and Agent families in the shared Native application. The Session controller supplies bounded summaries on demand and authorizes detailed reads through the existing Session and subagent routes. The durable log supplies the request sequence and collaboration records. Estimated composition and provider-reported usage answer different questions and keep independent units and labels.

Context groups window occupancy and category totals at the start of the inspection. Selecting a date, request, or Agent reveals the records behind that point. The chart labels, legends, and event detail follow the same interaction across the main view and sidebar. [Claude Code context window](https://code.claude.com/docs/en/how-claude-code-works#the-context-window) · [Grafana trace view](https://grafana.com/docs/grafana/latest/visualizations/explore/trace-integration/)

Overview dates use UTC and attribute model usage to the recorded start of the attempt. A selected day scopes totals, charts, and the Session list. The view identifies unreadable history alongside the reported totals. Summary requests finish their current page before reading newer revisions, so one active Session cannot cancel a pending read for another Session.

The Context Insights overview owns its scroll area inside the shared Native center column, so the application frame stays fixed. Activating a sidebar Session row asks the layout to show the Conversation before the sidebar checks whether a different Session needs admission. Returning to the current Session reuses its loaded history. The shared Native tab strip pairs the shipped views with icons while extension registrations supply their labels. Fleet’s Open session action selects Conversation directly. The Host authorizes a one-shot child through its parent and durable descriptor, so the shell can show its transcript without starting an interactive Session. A selected worker’s transcript refreshes at settlement through the same addressed read.

Prompt pages retain the selected log sequence. The Host formats and estimates the requested entries and uses the remaining entries to determine whether a next page exists. Cost applies the current saved quote for the recorded provider and model, falling back to its installed list price and recorded prompt-size tier. Models removed from the installed catalog can retain their last bundled prices for historical estimates without returning to the model picker. Viewing an estimate never fetches provider prices. A positively billed cache bucket needs a corresponding quote. On observing an adapter update, the Client stages replacement overview pages before displaying them. A pinned Context view keeps its displayed estimates and suspends historical paging until refresh. DeepSeek's documented legacy Flash names use the official Flash estimate. [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing/)

Fleet associates a workflow member with its parent Session and the workflow’s run and member identifiers. The parent journal supplies dispatch order and settlement, while each child retains its own context. Workflow activity goes through the same bounded activity pages as other Session evidence. The Client shares member snapshots between the Fleet tree and the evidence views so switching focus does not require another history read.

## Alternatives considered

- **Load the upstream plugin bundle.** [dsh-context](https://github.com/bowenliang123/dsh-context) uses Cordis installation, Session compatibility adapters, and Cordis client service identities. The Native application has its own request authority and client installation model.
- **Read every Session into the browser before summarizing it.** A summary requires counts and dates. Downloading prompts, tool arguments, and results would make its latency and memory use depend on the complete bodies of every Session.
- **Show a character-derived estimate as measured usage.** Model tokenization and cache behavior vary by provider and route. The estimate can explain composition while the recorded provider samples carry billing quantities.

## Consequences

Stored Sessions supply the same evidence as live Sessions and need no active Agent to be inspected. Context details can reproduce recorded content, so they use the same access checks as history. Unavailable provider measurements and collaboration records remain unavailable in the view.
