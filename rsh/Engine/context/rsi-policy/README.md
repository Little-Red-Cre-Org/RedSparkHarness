---
description: "Read-only signed RSI policy snapshot loader for Native Headless and SDK sessions, for profile maintainers and runtime authors."
kind: "package-reference"
---

# @redspark/rsh-rsi-policy

English | [中文](README.zh.md)

## Summary

`@redspark/rsh-rsi-policy` provides the `rsiPolicy` Native Host service for loading verified, user-approved Stage-1 workspace policy snapshots (`checklist`, `contextPreferences`, and `toolGuidance`) at Session admission. Loading is disabled by default (`enabled: false`), reads only from a user-controlled trusted registry under `$RSH_HOME` (never from repository-local `.rsi/` directories), verifies Ed25519 signatures and SHA-256 digests on `refs/stable.json` and `generations/<id>/manifest.v1.json`, checks revocations before use, pins policy and experience digests in `policy/applied` for child inheritance and session resume, and refuses resume instead of silently replacing revoked, missing, or disabled snapshots. Experience snapshots are verified by digest and pinned for lineage, never auto-injected into conversation prompts.

## Table of Contents

- [Use this package](#use-this-package)
- [Dev Note](#dev-note)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Install the Provider in a native Headless or SDK profile. Default profile templates keep `enabled: false`; enable loading explicitly through a profile patch when a user opts into verified workspace policy snapshots.

```json
{
  "id": "rsi-policy",
  "plugin": "@redspark/rsh-rsi-policy",
  "scope": "root",
  "config": {
    "enabled": false
  }
}
```

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `false` | Master switch; `false` keeps new Sessions on the built-in baseline |
| `rshHome` | `$RSH_HOME` or `~/.redspark` | User-controlled root hosting `rsi/trusted-workspaces.json` and `rsi/stores/` |
| `registryPath` | `<rshHome>/rsi/trusted-workspaces.json` | Explicit registry file override inside a controlled user directory |
| `trustedStoreRoots` | `[<rshHome>/rsi/stores]` | Additional user-controlled directories allowed to contain `storeRoot` |
| `maxManifestBytes` | `65536` | UTF-8 byte ceiling for `manifest.v1.json` |
| `maxPolicyBytes` | `32768` | UTF-8 byte ceiling for `policy.json` |
| `maxExperienceBytes` | `32768` | UTF-8 byte ceiling for `experience.json` |

Configuration is validated with strict Zod schemas at plugin load. Unknown fields or invalid limits fail boot immediately. See [the Stage-1 protocol specification](PROTOCOL-V1.md) for registry, manifest, signature, and revocation schemas.

<a id="dev-note"></a>
## Dev Note

No invariant companion is published: the service is stateless and read-only over user-controlled registry/store files and consumer-supplied Session events, with no mutable in-memory projection that can diverge from storage.

## Model Experience

### Stage-1 policy snapshot injection

#### What the model sees

On step 1 of an enabled Session (or an inherited child Session), `native-headless` appends one bounded durable `user/message` (`source.kind = 'plugin'`, `form = 'snapshot'`) containing only `checklist`, `contextPreferences`, and `toolGuidance` filtered to currently available `allowedTools`. `experience.json` content never enters model messages; only its SHA-256 digest is verified and pinned in `policy/applied`.

#### Token effect

At most one bounded snapshot message (capped by `maxPolicyBytes`, 32,768 bytes by default) is added to history per Session when enabled and policy sections are non-empty; disabled sessions add zero tokens.

#### KV Cache effect

The policy message is written once at Session initialization and never rewritten across subsequent turns or session resumes, preserving the existing prompt prefix cache.

## Known Limitations and Deferred Work

- Stage 1 does not grant production promotion authority or run Python processes at runtime; store updates remain external to RSH.
- Desktop and TUI integrations belong to P4; this package targets Headless and SDK first.
- Subprocess-isolated child profiles (`native-sdk-dsh-child`, `native-acp-dsh-child`) do not yet transfer in-memory parent policy state across process boundaries.
