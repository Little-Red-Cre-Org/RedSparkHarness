---
description: "Inspect the context, model usage, and Agent activity recorded by RedSpark Harness Sessions."
kind: "package-reference"
---

# Context Insights

English | [中文](README.zh.md)

## Summary

Use Context Insights in the Web UI or Desktop to see what fills a model's context window, which requests changed it, and how usage is distributed across Sessions. Use Fleet to follow a Session's delegated Agents and inspect their recorded activity.

## Table of Contents

- [Inspect a Session](#inspect-a-session)
- [Compare Sessions](#compare-sessions)
- [Follow delegated Agents](#follow-delegated-agents)
- [Enable on an existing profile](#enable-on-an-existing-profile)
- [Composition](#composition)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

## Inspect a Session

Open a conversation and choose **Context** to see its latest context and the history of its model requests. The composition chart shows estimated input by category. Switch the request timeline between turns and steps, or between total size and change. Select a request and choose **Browse prompt** to inspect the recorded inputs. Open **Session details → Context** in the right sidebar while reading the transcript. Submit `/context` in the composer to open the context view in a dialog.

Provider-reported usage measures settled requests. Context composition estimates the size of individual inputs. A percentage requires a recorded model window, and a monetary estimate requires pricing for the request's model route.

Fit or zoom the timeline to inspect its requests. Switch the request browser to **Prompt order** to inspect items in sequence. Load older requests or events from the corresponding section. Selecting a request also scopes the activity panels to that attempt. File activity shows recorded line changes and opens supported paths in the workspace preview. A selected request shows input changes and the recorded response. The prompt browser shows attachment metadata beside the text sent to the model.

## Compare Sessions

Open **Context Insights** from the left sidebar. Choose a time range or select a day in the activity heatmap to inspect its token, cost, and cache trends, estimated composition, and Sessions. Overview dates use UTC. Open a Session from its row to inspect the events behind its totals. Choose **Context settings** in Settings to save the default range and timeline display, select where Context appears, and control the visibility of Fleet and the overview. The overview separates root and delegated Sessions, shows the share of reported prompt tokens served from the cache, and sums completed step durations across Sessions. Each step contributes its elapsed time to the UTC dates it overlaps. Cost estimates apply the current saved provider quote, the installed list price and prompt-size tier, or the last bundled price for a retired model on the exact recorded route. Open views refresh estimates for existing Sessions when the Client receives a provider update. The overview replaces its displayed summaries after the refreshed pages load. A Context view displaying older requests keeps its pinned history and estimates after a price change. Select **Refresh context** to use the updated prices and load more pages.

Scroll the overview with the pointer or focus it with Tab and use Page Up or Page Down.

Prompt prefix and suffix belong to the [Native persona settings](../../../../Engine/preset/native-persona/README.md#configuration) of each Agent preset. Context Insights lets you inspect the resulting system messages in the request browser.

Context settings also select a DeepSeek Account or DeepSeek API balance. The balance appears when the selected account or official API credential can supply it.

## Follow delegated Agents

Open **Fleet** in the conversation or under **Workspace → Session details**. The lead Agent shows the recorded objective. Each child branch shows what its parent assigned and what the child sent back, using records for that pair. A child’s own recorded output has a separate label when delivery to its parent is unconfirmed. Recent exchanges and swimlanes show the wider activity. Select a node to inspect its work. **Open session** opens the parent’s read-only Workspace viewer for a subagent. Available messages and tasks depend on the capabilities selected by the Agent preset. Members that share a title receive distinct labels. When a member’s latest activity is unavailable, Fleet keeps the last recorded view and lets you retry the failed reads.

Choose **Settings → Agent Fleet** for the defaults and **Fleet → Agent Fleet** for one root Session. Maximum layers includes the root Agent, so 1 leaves it alone. Maximum child Agents counts in-progress and continuable children across the whole tree. Use **Use global defaults** to clear a Session override. Lower limits govern new starts. A closed and archived child remains available to read from its branch.

## Enable on an existing profile

New Native Web and Desktop profiles include Context Insights. For an existing profile, use a release that includes the packages and add the following missing rows to the `installations` arrays in its profile directory. The Host rows use the shipped root scope id. Restart the profile after editing the files.

| File | Installation rows |
| --- | --- |
| `rsh.profile.json` | `{"id":"session-projections","plugin":"@redspark/rsh-session-projection","scope":"root"}` and `{"id":"context-insight","plugin":"@redspark/rsh-context-insight","scope":"root"}` |
| `rsh.client.json` | `{"id":"context-insight-ui","plugin":"@redspark/rsh-client-ui-context-insight"}` |

## Composition

The Native Client uses the [Session controller](../../api/native-web-session-controller/README.md) to load cross-Session summaries when the overview is open and to read individual requests on demand. The controller folds durable Session events and authorizes subagent reads through the existing history operation. The Client registers its views through Native Slots and uses the same presentation in the browser and Desktop.

No runtime invariant companion is published because the package presents Host-owned observations without maintaining a second source of execution state.

## Model Experience

### Context inspection

#### What the model sees

The views and `/context` read Session history outside model requests.

#### Token effect

The context views report recorded usage and contribute zero tokens to provider requests.

#### KV Cache effect

Opening a context view preserves the model request prefix and its existing cache eligibility.

## Known Limitations and Deferred Work

- **Log availability.** The views report the facts available in the Session log. A Session with a missing or unreadable history may appear in the Session list with its usage data marked unavailable.

<a id="dev-note"></a>

### Dev Note

None.
