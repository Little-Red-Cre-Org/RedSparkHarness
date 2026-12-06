# Agent Note: Native workspace tools and side chat

Status: implemented

English | [中文](2026-12-06-native-workspace-tools.zh.md)

## Problem

Users need to inspect workspace files and changes while a main Session runs. A follow-up question about those changes needs its own transcript and draft.

## Decision

[Workspace tools](../../../../rsh/Programs/Web/client/ui-sidebar-right/README.md#native-session-details) adds optional files, Git changes and side chat to the Native right panel. A central document or diff uses a separate main panel key so it can occupy the middle column without changing the main Session selection. File and change requests use the main Session's workspace.

[Native Application](../../../../rsh/Programs/Web/client/native-application/README.md) attaches a second conversation controller to a fresh Host Session in the same Workspace. The Client remembers the side chat list under the parent Session id in browser storage. First entry into a parent’s visible Side chat tab creates its first side Session when a workspace is available. Only an explicit send admits the prepared selection to a side Session's durable transcript.

The conversation header opens Workspace, which offers the side chat alongside file tools. Closing Workspace retains the file and diff views so readers can resume inspection after using the main chat. The active tab owns its reads. The Changes tab identifies a diff by its change fields so a status refresh with the same fields does not restart the patch read. Workspace places a resizable list beside a file or diff preview so readers can inspect changes alongside the main chat. Files and Changes give their lists the full width before a preview opens. With a preview open, readers can give it the full width or promote it to the center. Side chat uses the shared transcript and composer controls. Workspace uses one navigation row with an active label at compact widths and gives each browsing pane its own scroll area. The Workspace child viewer addresses each subagent transcript with the parent and child ids. Reading a child does not attach the conversation controller to the child turn. Fleet draws the delegation topology from Session lineage. The objective and each branch’s instructions come from owned requests or parent assignments. Each branch matches replies to the exact parent and child Session ids. The child’s own output can provide context when a delivered reply is absent. The selected Program reserves capacity for the root’s entire delegated tree before starting a child, so parallel workflow calls and nested delegation share the same slots. Archival closes direct child admission before releasing capacity and retains the Session log.

## Alternatives considered

Moving the main conversation into the right panel would allow reading files beside chat. It would provide a single transcript and a single running turn. Using an independent Session lets the right panel ask a separate question during the main turn.

## Consequences

The shared Native file and Session clients serve the Desktop and Web assemblies. The change list starts with read-only Git operations. Side chat history is durable on the Host, and the browser retains the parent-to-side association locally.
