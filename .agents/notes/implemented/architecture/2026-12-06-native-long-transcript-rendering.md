# Agent Note: Defer offscreen Native transcript bodies

Status: implemented

English | [中文](2026-12-06-native-long-transcript-rendering.zh.md)

## Problem

Opening a long conversation parsed and mounted Markdown and tools for every turn. Attaching to an idle Session also fetched a second complete copy of the legal history to cover a turn that settled just before attach.

## Decision

Native transcripts retain ordered turn groups with estimated space for unseen bodies. The most recent turns render immediately. IntersectionObserver mounts older bodies as their placeholders come into view. A mounted body stays in the DOM for the current Session to retain its local disclosure state. The shared transcript also supplies the side chat and read-only child viewer. The trajectory ledger initializes on first activation because folding a hidden ledger consumes work during conversation open. The transcript reuses its locale formatters and keeps historical rows separate from changing reply text.

The controller's settlement read uses the last confirmed durable sequence. The Host validates the sequence against the complete accepted history and returns only its successors. The controller retains the existing event array when that suffix is empty. A weak reference to the last Session allows a direct return to reuse the prefix without keeping it alive.

## Alternatives considered

Evicting every offscreen turn would require retaining disclosure state across unmounts and preserving scroll position through repeated size changes. Browser content visibility alone would still construct every Markdown and tool component during the first React render.

## Consequences

The first view only builds the near-viewport message bodies, and a visit to old history mounts those bodies during scrolling. A cold history RPC reads and encodes the complete log. Gigabyte-sized replies exceed the JSON string limit of the Host runtime. The opt-in [browser stress benchmark](../../../../rsh/Tests/benchmarks/long-session-browser/README.md) exercises turn count separately from the size of that complete reply.
