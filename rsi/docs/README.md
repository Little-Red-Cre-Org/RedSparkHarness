---
description: "Install the RSI engine and Harness², run their local checks, and find the design and benchmark guides."
kind: "guide"
---

# RSI Harness

English | [中文](README.zh.md)

## Summary

Use RSI to manage generations of an agent harness and serve ACP sessions. Harness² supplies the refinement method and a demo that runs without model credentials. The [RSI engine](../src/rsi/), [Harness² library](../src/harness2/), and [RSI tests](../tests/) live in this Python project.

## Table of Contents

- [Install and verify](#rsi-install)
- [Guides and reference](#rsi-reference)

<a id="rsi-install"></a>

## Install and verify

From the RedSpark Harness repository root, use [uv](https://docs.astral.sh/uv/) and Python 3.12 to install both packages in a dedicated environment. The [package configuration](../pyproject.toml) also supports Python 3.13.

```bash
uv venv --python 3.12 .venv-rsi
source .venv-rsi/bin/activate
uv pip install -e './rsi[desktop]' pytest
rsi --help
harness2-demo --output .probe/rsi-demo --k 1
python -m pytest -c rsi/pyproject.toml rsi/tests/test_acp_stdio.py rsi/tests/test_layers.py rsi/tests/test_sessions.py -q
```

The `desktop` extra provides Qt for the desktop client and its tests. The base install provides the RSI CLI and ACP over stdio; use the `acp` extra for ACP over WebSocket. Running tasks with OpenHands requires its SDK and a configured model. See [setup](SETUP.md) for benchmark dependencies and the working-directory rules.

The demo reports passed tasks and writes its results to the requested output directory. The focused tests check ACP subprocesses, import layering, and session storage. The repository's default pytest invocation selects the Python SDK suite instead.

<a id="rsi-reference"></a>

## Guides and reference

| Document | Subject |
|---|---|
| [Setup](SETUP.md) | Benchmark environments, model credentials, and the optional Codex executor |
| [Benchmarks](BENCHMARKS.md) | Benchmark inputs and run options |
| [Experiments](EXPERIMENTS.md) | Refinement, judging, and reproducibility |
| [RSI architecture](RSI-ARCHITECTURE.md) | Engine layers and data flow |
| [Harness² architecture](ARCHITECTURE.md) | Refinement method and adapter design |
| [RSI design](RSI-DESIGN.md) | Design trade-offs |
| [Provider interface](RSI-PROVIDERS-API.md) | Provider configuration |
| [ACP bridge](RSI-ACP-BRIDGE.md) | Goose connection and protocol checks |
| [ACP event matrix](RSI-ACP-EVENT-MATRIX.md) | Event mapping |
| [Windows measurements](RSI-WINDOWS.md) | Platform experiments |
| [Roadmap](RSI-ROADMAP.md) | Project plan and delivery records |
| [OpenBitFun review](RSI-OPENBITFUN-VERDICT.md) | Evaluation of an alternative client |
| [Legacy agent proposal](RSI-LEGACY-AGENT-CLEANUP.md) | Proposed executor changes |
| [Notice](NOTICE) | Copyright attribution |
