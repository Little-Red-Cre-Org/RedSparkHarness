# Plan Mode

English | [中文](plan.zh.md)

The [plan-mode plugin](../../Modules/Official/plan/plan-mode/README.md) owns the collaboration state of each active Session. Plan mode gives the model guidance. Sandboxing and approval policy govern tool permissions independently.

## Logged state and recovery

`plan/mode` is a whole-value Session event with a boolean `active`. Replay uses the last value and starts inactive when the log has no such event. A malformed `active` in a durable event refuses Session recovery.

A selection between turns commits immediately. A selection within a turn waits for an accepted step. When the model needs to learn that mode changed, the plugin writes its notice as a durable `user/message` before committing the corresponding `plan/mode`. If the notice arrives before step commit, the application recaptures candidate input. An approved exit is silent because the tool result tells the model.

<a id="configuration"></a>

## Configuration

```ts type-equiv
/** Deployment-owned plan guidance. */
interface PlanModeConfig {
  /** Guidance included in the logged notice when entering plan mode. */
  section: string
}
```

The required `section` is a nonblank guidance string carried in the entry notice. Unknown fields fail at load.

## The exit tool and /plan command

[`exit_plan_mode`](../generated/tool-catalog.md#redsparkrsh-plan-mode) stays registered and accepts execution during plan mode. It sends Markdown starting with a level-one heading to the [user question service](user-questions.md) for review. Approval records the silent exit at the next accepted step.

With `commands` installed, `/plan` enters, `/plan off` exits, and other arguments submit a user message for the next step. Web controls use `planMode.state(owner)` and `planMode.select(owner, active, signal)` to read and select mode for the exact active Session owner.
