# Agent Note: Read-only Stage-1 RSI policy loading

Status: implemented

English | [中文](2026-12-19-rsi-stage1-readonly-policy-loader.zh.md)

## Problem

Production Headless and SDK runs need a fail-closed, cross-language path to apply reviewed Stage-1 RSI policy improvements without coupling Node runtimes to Python processes, trusting unverified repository stores, mutating pinned active Sessions on pointer flips, or enabling self-modification in shipped defaults.

## Decision

The [RSI policy package](../../../../rsh/Engine/context/rsi-policy/README.md) reads only registered stores in user-controlled directories strictly outside the canonical workspace root and rejects symlinks across the full verified directory chain. Signed `manifest.v1.json`, `refs/stable.json`, and `refs/revoked.json` artifacts use Ed25519 SPKI verification over domain-separated UTF-8 canonical payloads parsed under strict RFC 8259 rules without duplicate decoded keys, lone surrogates, non-ASCII metadata keys, unsafe integers, or prototype keys. Persistent watermark state under `$RSH_HOME/rsi/state` prevents pointer rollback, replay, and revocation resurrection across restarts.

Root Sessions pin their verified `manifestDigest`, `policyDigest`, and optional `experienceDigest` through the `policy/applied` Session event. Resumed and forked or delegated child Sessions re-verify trusted lineage against current trust and revocation state while refusing silent pointer fallback or tool privilege escalation. Headless and SDK recompute advisory `toolGuidance` per child session against its filtered tool set and admit only bounded `checklist`, `contextPreferences`, and `toolGuidance` fields without auto-injecting `experience.json` into prompts. Shipped profiles register the plugin disabled by default.

## Alternatives considered

**Load artifacts directly from repository paths or legacy research manifests.** Repository stores sit inside untrusted workspaces, and legacy unsigned or HMAC-bound manifests rely on research-only structures and shared secrets.

**Re-read the active stable pointer on Session resume and child inheritance.** Switching generations mid-session breaks prompt reproducibility and can silently reintroduce or bypass pinned policy constraints.

## Consequences

Both `native-sdk` and `native-headless` keep Stage-1 policy loading disabled until explicitly opted in with a valid trusted registry and signed store outside the repository. Production adoption remains disabled in Stage 1.

## Verification

Unit, lifecycle, native-profile, instruction-boundary, and real-entry mock HTTP E2E suites cover positive and negative protocol fixtures, symlink/parent-chain rejection, child tool filtering, rollback/revocation refusal, Unicode code-point and ASCII digit bounds, and raw parent JSONL log immutability.
