---
description: "Sidebar shell plugin for the dsh web client: brand row, New Session action, collapse control, scroll-aware region seat, and bottom-pinned Settings seat."
kind: "package-reference"
---

# @redspark/rsh-client-ui-sidebar

English | [中文](README.zh.md)

## Summary

The dsh web client sidebar shows the active build, starts sessions, collapses navigation to a 56px rail, browses Workspaces and Sessions, and opens Settings. It preserves a bottom-pinned Settings entry and hides idle scrollbars without moving browser rows. New Session uses an explicitly selected Workspace, then the current Session's Workspace, then the most recently active Workspace; if none exists, it opens a blank New Session page. Deployments can replace the brand mark or name while retaining navigation controls and rail geometry. The native-web profile shares the shell, with native Session rows, a live scheduled-task manager, and compact appearance controls.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The Native sidebar installs through `./native`. It registers its Workspace and Session list in `sidebar.workspaces`. The Native application contributes the Settings entry through `sidebar.settings`.

The workspace section groups rows by registered `workspaceId`, follows Session activity and Workspace changes, supports recent-activity/manual ordering, grouped or flat views, Session search and archive, and Workspace creation, selection, rename, and deletion. When a Workspace path is outside configured roots, the sidebar asks whether to trust that path and retries the same operation after approval. Opening an existing Session from the roster or search first admits its Workspace, so a cold untrusted Workspace asks for trust before the Session loads. The sidebar recognizes trust and system-directory refusals by RPC code, not error class. Protected system directories remain forbidden and show a localized reason. The directory browser also opens from the collapsed rail. In manual ordering with Workspace grouping, up/down buttons persist Workspace and group-member order through the Host; controls disable during a write and failed writes leave the followed order intact. Workspace creation uses the shared in-app directory browser. The scheduled-tasks header action opens a panel for filtering plans, editing schedules, and reviewing runs; compact language and theme controls stay in the sidebar footer. The Native tree has one roving treeitem tab stop: Arrow Up/Down and Home/End move focus, Arrow Right expands a collapsed Workspace, Arrow Left collapses an expanded Workspace, and Enter/Space activates rows.

Opening a Session from a roster row or search result closes the active global panel and selects the Conversation tab. Selecting the current Session keeps its loaded history. Subagent Sessions appear under their parent in Workspace and are excluded from the sidebar roster and search.

### Brand and New Session

The expanded brand row renders `sidebar.brand.mark` and `sidebar.brand.name` as independent single slots; the collapsed rail renders the same mark slot. Without occupants, the shell uses the fish mark and a localized local-build label. A complete build stacks a code badge below the label as `version[-commit][-dirty]`, using `RSH_CLIENT_VERSION`, the optional 7-character `RSH_CLIENT_COMMIT_HASH`, and `RSH_CLIENT_GIT_DIRTY=true`; missing version metadata omits the badge. New Session targets the explicit Workspace used by a scoped action, otherwise the current Session's Workspace, otherwise the most recently active Workspace; when none exists it clears into the blank New Session page.

### Global panel entries

Plugins add an icon component to the root-scoped `sidebar.panellist` list with an `id`, optional `order`, and a string or locale-aware `label`. The same id addresses the component registered in the layout's root-scoped `main` keyed slot; selecting a missing main entry throws without changing the current selection. The label supplies plain visible text, the accessible name, and the collapsed tooltip. Each row reads its own selected state through `usePanelInfo`; moving DOM focus to search or a directory picker does not change the displayed panel or its selected row. With no registrations, neither the list nor spacing for it is rendered. The shipped composition registers no example panel.

### Collapse behavior

During a live collapse, the expanded content fades out at its current width, the upper controls share one fade and leftward translation into the 56px rail, and the layout's column slide ends the motion. A page that starts collapsed renders the rail statically, and reduced-motion mode disables both transitions. The bottom-pinned `sidebar.settings` control shares the fade timing but has no horizontal translation.

### Scrollbars

Scrollbars in the column are a pointer affordance: the shell rebinds the scrollbar indirection to `transparent` whenever the pointer is outside the column and keeps the thumb drawn for 2s after the pointer leaves, so a list nobody is pointing at carries no bar. The reservation that keeps rows from moving belongs to the scrolling region, so revealing a thumb never reflows.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

SidebarRoot receives layout geometry, slot render callbacks, and injected navigation actions. The layout provides observable panel selection. The sidebar derives panel metadata from list registrations and locale changes.

### Slot discipline

The Settings entry receives the column state `wide` through the declared `sidebar.settings` slot. The `./native` export exposes the plugin and the two brand owner types. Row components and tree derivation stay inside the sidebar package.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the surfaces that fill the shell's seats and the composition model.

- [Native Sidebar entry](src/native.ts) provides the Workspace and Session browser.
- [Native application](../native-application/README.md) provides the Settings entry and panel.
- [ui-layout](../ui-layout/README.md) — the layout owner whose rail and column state the collapse uses.
- [ui-theme](../ui-theme/README.md) — the scrollbar token indirection the shell rebinds.
- [Slot system standard](../../../../../.agents/notes/implemented/architecture/2026-07-22-slot-type-chain-implementation.md) — the composition model behind the seats.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side UI plugin layer that registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define what the shell owns versus what its occupants own; they are current package constraints.

- Sessions can be reordered within their own Workspace.
- **Native Session search shows one Host page** — additional pages are not presented.
- Task management requires an available owning conversation.
- **"New task completed" unread marking is local viewing state** — completion-time > last-seen never reaches the host.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published. Panel metadata is a read-only presentation projection of the Slot registry and locale, with no independent write API. The registry owns entry identity and disposal; this package's assembly tests assert the projection after registration and locale notifications settle. The shell owns no separate navigation state to reconcile with those sources.
