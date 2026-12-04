---
description: "Scoped human questions for tools and authenticated application answerers."
kind: "package-reference"
---

# @redspark/rsh-user-questions

English | [中文](README.zh.md)

## Summary

`userQuestions.ask(request)` suspends the caller until an application answerer accepts the question and returns an answer. The request identifies the exact executing Agent and Session. A Session with historical delegation can ask if it resumes as a runtime root.

## Table of Contents

- [Composition](#composition)
- [Protocol](#protocol)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="composition"></a>
## Composition

Install the Native plugin with the selected `agents` and `activeSessions` services. The registry chooses visible scoped answerers in order. An answerer may delegate once through `next()`. Caller, Agent and registry cancellation propagate to the accepted answerer. Removing an answerer cancels its requests and waits for it to release pending resources.

Install [`@redspark/rsh-user-question-broker`](../user-question-broker/README.md) to expose questions to an authenticated application. Its `userQuestionBroker` service matches answers by Agent identity and opaque request id. It rejects malformed and late answers. Disconnecting the last recipient cancels the question.

<a id="protocol"></a>
## Protocol

The `./protocol` and `./types` entries expose portable question and answer values. The [user interaction reference](../../../../Docs/subsystems/user-questions.md) covers batch answers, custom text, plan review, and error codes. `parseUserQuestionAnswer` validates an application response against the exact presented batch.

<a id="model-experience"></a>
## Model Experience

Indirectly, through [`ask_user_question`](../tool-ask-user/README.md), which returns compact JSON with the chosen labels and custom answers or returns the domain failure to the model.

#### KV Cache effect

No direct invalidation.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Applications must supply their answer transport.
- The protocol supports choices and optional custom text.

No invariant companion is published because the answerer owns the lifetime of each question and the Program durably accepts its results.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The registry returns the selected answer directly and publishes no independently observable request or answer history.

</details>
