//! Turn decisions ported from OpenAI Codex `codex-rs/core/src/session/turn.rs`
//! (`run_turn`, `try_run_sampling_request`) and `tools/parallel.rs` at
//! 58573da43ab697e8b79f152c53df4b42230395a8.
//!
//! Codex awaits sampling, compaction, and tool tasks inline and may start tools
//! while a stream is still open. This machine yields the same decision points
//! and waits until the host has accepted the sampled message before the first
//! tool runs. The host marks each call `parallel` from the captured registration
//! and approval capability. A call the registry classifies as exclusive stays
//! serial even when its name is `read_file`. Settlement must match the exact
//! dispatched set. Cancellation of an outstanding dispatch drains that set
//! before the turn ends, and does not dispatch the calls that were not sent.
//! A skipped compact does not consume context-window recovery. A compact that
//! does not advance generation and usage cannot be retried. Reaching `maxSteps`
//! does not compact only to serve another sample. The next-turn inbox stays on
//! the following turn. Tool follow-up continues the turn and may request
//! pressure compaction before the next sample. A text stop or a concluding
//! tool runs the stop hook first. The host reports any queued next step only
//! after that hook. Context-overflow recovery is not a second sample: the
//! host's model execution owns that attempt.

use serde::{Deserialize, Serialize};

/// Host-supplied limits. Token fields are absent when the host has no meter yet.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnConfig {
    pub max_steps: u64,
    /// Additional samples after a retryable provider failure.
    /// The host keeps this at 0 so provider retries are not counted twice.
    pub stream_max_retries: u32,
    pub auto_compact_tokens: Option<i64>,
    pub usage_tokens: i64,
    pub context_window: Option<i64>,
    pub previous_context_window: Option<i64>,
    pub model_downshift: bool,
    pub compact_generation: u64,
    /// When true, a step boundary that can sample again asks the host to run its
    /// compaction provider. The provider owns the threshold. Numeric
    /// `auto_compact_tokens` still applies when this is false.
    #[serde(default)]
    pub pressure_checks: bool,
    /// True when `usage_tokens` came from a meter. Zero alone is not a measurement.
    #[serde(default)]
    pub usage_observed: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallFact {
    pub call_id: String,
    pub name: String,
    /// True only when the host's captured registration and approval capability allow overlap.
    pub parallel: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Outcome {
    Compacted {
        #[serde(rename = "usageTokens")]
        usage_tokens: i64,
        generation: u64,
    },
    CompactSkipped,
    CompactFailed {
        message: String,
    },
    Admitted,
    AdmissionRejected,
    AdmissionRetry,
    Accepted,
    AcceptRejected {
        #[serde(rename = "candidateChanged")]
        candidate_changed: bool,
        invalidated: bool,
    },
    Sampled {
        finish: SampleFinish,
        #[serde(rename = "toolCalls")]
        tool_calls: Vec<ToolCallFact>,
        #[serde(rename = "usageTokens")]
        usage_tokens: Option<i64>,
        /// Host-supplied pressure limit learned after model preparation. Absent leaves the open limit unchanged.
        #[serde(default, rename = "autoCompactTokens")]
        auto_compact_tokens: Option<i64>,
    },
    SampleError {
        code: SampleErrorCode,
        message: String,
    },
    ToolSettled {
        #[serde(rename = "callId")]
        call_id: String,
        #[serde(rename = "isError")]
        is_error: bool,
        #[serde(rename = "concludesTurn")]
        concludes_turn: bool,
    },
    ToolsSettled {
        results: Vec<ToolSettled>,
    },
    StepClosed {},
    StopHook {
        #[serde(rename = "nextStep")]
        next_step: u64,
    },
    Cancelled,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolSettled {
    pub call_id: String,
    pub is_error: bool,
    pub concludes_turn: bool,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum SampleFinish {
    Stop,
    ToolCalls,
    MaxTokens,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum SampleErrorCode {
    Retryable,
    ContextWindow,
    UsageLimit,
    Fatal,
    Aborted,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "op", rename_all = "kebab-case")]
pub enum Command {
    PreCompact {
        reason: CompactReason,
    },
    Admit {
        step: u64,
    },
    Accept {
        step: u64,
    },
    Sample {
        step: u64,
        attempt: u32,
    },
    ExecuteTool {
        step: u64,
        index: usize,
        #[serde(rename = "callId")]
        call_id: String,
        name: String,
        parallel: bool,
    },
    ExecuteTools {
        step: u64,
        calls: Vec<BatchCall>,
    },
    /// The outstanding dispatch must be settled. No later call is dispatched.
    DrainDispatch {
        step: u64,
        calls: Vec<BatchCall>,
    },
    CloseStep {
        step: u64,
    },
    MidCompact {
        reason: CompactReason,
    },
    StopHook {
        step: u64,
    },
    Done {
        reason: DoneReason,
        #[serde(rename = "exitCode")]
        exit_code: i32,
        #[serde(rename = "captureAnswer")]
        capture_answer: bool,
        message: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BatchCall {
    pub index: usize,
    pub call_id: String,
    pub name: String,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum CompactReason {
    ContextLimit,
    ModelDownshift,
    ContextWindow,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum DoneReason {
    Completed,
    Blocked,
    Aborted,
    MaxTokens,
    Error,
    StepLimit,
    UsageLimit,
    Fatal,
    Truncated,
}

#[derive(Debug)]
enum Phase {
    Start,
    AfterPreCompact,
    Admit {
        step: u64,
    },
    Accept {
        step: u64,
    },
    Sample {
        step: u64,
        attempt: u32,
    },
    Tools {
        step: u64,
        start: usize,
        len: usize,
    },
    Draining {
        step: u64,
        start: usize,
        len: usize,
    },
    AfterTools {
        step: u64,
        follow_up: bool,
        max_tokens: bool,
    },
    AfterCompact {
        step: u64,
        resume_same_sample: bool,
    },
    Stop {
        step: u64,
        max_tokens: bool,
    },
    Done,
}

#[derive(Debug)]
pub struct Machine {
    config: TurnConfig,
    phase: Phase,
    calls: Vec<ToolCallFact>,
    /// A sample or the opening config supplied a comparable usage total.
    usage_observed: bool,
    /// Usage and limit already checked without provider progress.
    checked_without_progress: Option<(i64, Option<i64>)>,
    /// A context-window compact failed to progress. Pressure compaction does not set this.
    overflow_blocked: bool,
    compact_generation: u64,
    /// The downshift compact must be followed by the current window policy.
    recheck_current_window: bool,
    /// A MaxTokens finish remains the turn result through later ordinary samples.
    output_limited: bool,
    /// True after any non-error concludes_turn in this step's sampled calls.
    step_concluded: bool,
}

pub const MAX_SAFE_STEPS: u64 = (1 << 53) - 1;

impl Machine {
    pub fn new(config: TurnConfig) -> Result<Self, String> {
        if config.max_steps == 0 || config.max_steps > MAX_SAFE_STEPS {
            return Err("maxSteps must be a positive safe integer".into());
        }
        non_negative("usageTokens", config.usage_tokens)?;
        if let Some(limit) = config.auto_compact_tokens {
            non_negative("autoCompactTokens", limit)?;
        }
        if let Some(window) = config.context_window {
            non_negative("contextWindow", window)?;
        }
        if let Some(window) = config.previous_context_window {
            non_negative("previousContextWindow", window)?;
        }
        let compact_generation = config.compact_generation;
        let usage_observed = config.usage_observed || config.usage_tokens > 0;
        Ok(Self {
            config,
            phase: Phase::Start,
            calls: Vec::new(),
            usage_observed,
            checked_without_progress: None,
            overflow_blocked: false,
            compact_generation,
            recheck_current_window: false,
            output_limited: false,
            step_concluded: false,
        })
    }

    pub fn next(&mut self, outcome: Option<Outcome>) -> Result<Command, String> {
        if matches!(self.phase, Phase::Done) {
            return Err("turn controller already finished".into());
        }
        if matches!(outcome, Some(Outcome::Cancelled)) {
            return self.cancel();
        }
        match self.phase {
            Phase::Start => self.start(outcome),
            Phase::AfterPreCompact => self.after_pre_compact(outcome),
            Phase::Admit { step } => self.after_admit(step, outcome),
            Phase::Accept { step } => self.after_accept(step, outcome),
            Phase::Sample { step, attempt } => self.after_sample(step, attempt, outcome),
            Phase::Tools { step, start, len } => self.after_tools(step, start, len, outcome, false),
            Phase::Draining { step, start, len } => {
                self.after_tools(step, start, len, outcome, true)
            }
            Phase::AfterTools {
                step,
                follow_up,
                max_tokens,
            } => self.after_close_request(step, follow_up, max_tokens, outcome),
            Phase::AfterCompact {
                step,
                resume_same_sample,
            } => self.after_mid_compact(step, resume_same_sample, outcome),
            Phase::Stop { step, max_tokens } => self.after_stop(step, max_tokens, outcome),
            Phase::Done => Err("turn controller already finished".into()),
        }
    }

    fn cancel(&mut self) -> Result<Command, String> {
        match self.phase {
            Phase::Tools { step, start, len } => {
                self.phase = Phase::Draining { step, start, len };
                Ok(self.dispatch_command(step, start, len, true))
            }
            Phase::Draining { .. } => {
                Err("cancelled tool dispatch still needs its settlement".into())
            }
            _ => {
                self.phase = Phase::Done;
                Ok(done(DoneReason::Aborted, 1, false, None))
            }
        }
    }

    fn start(&mut self, outcome: Option<Outcome>) -> Result<Command, String> {
        if outcome.is_some() {
            return Err("the first turn decision takes no outcome".into());
        }
        if self.downshift() {
            self.recheck_current_window = true;
            self.phase = Phase::AfterPreCompact;
            return Ok(Command::PreCompact {
                reason: CompactReason::ModelDownshift,
            });
        }
        if self.pressure_due() {
            self.phase = Phase::AfterPreCompact;
            return Ok(Command::PreCompact {
                reason: CompactReason::ContextLimit,
            });
        }
        self.begin_step(1)
    }

    fn after_pre_compact(&mut self, outcome: Option<Outcome>) -> Result<Command, String> {
        match outcome {
            Some(Outcome::CompactFailed { message }) => Ok(self.fail(message)),
            Some(Outcome::Compacted {
                usage_tokens,
                generation,
            }) => {
                let recheck = self.recheck_current_window;
                self.recheck_current_window = false;
                self.note_progress(usage_tokens, generation)?;
                if recheck
                    && self.over_limit()
                    && self.checked_without_progress != Some(self.observation())
                {
                    self.phase = Phase::AfterPreCompact;
                    return Ok(Command::PreCompact {
                        reason: CompactReason::ContextLimit,
                    });
                }
                self.begin_step(1)
            }
            Some(Outcome::CompactSkipped) => {
                self.recheck_current_window = false;
                self.note_skipped();
                self.begin_step(1)
            }
            _ => Err("pre-turn compact requires a compact outcome".into()),
        }
    }

    fn after_admit(&mut self, step: u64, outcome: Option<Outcome>) -> Result<Command, String> {
        match outcome {
            Some(Outcome::AdmissionRejected) => {
                self.phase = Phase::Done;
                Ok(done(DoneReason::Blocked, 0, false, None))
            }
            Some(Outcome::AdmissionRetry) => {
                self.phase = Phase::Admit { step };
                Ok(Command::Admit { step })
            }
            Some(Outcome::Admitted) => {
                self.phase = Phase::Accept { step };
                Ok(Command::Accept { step })
            }
            _ => Err("admit requires an admission outcome".into()),
        }
    }

    fn after_accept(&mut self, step: u64, outcome: Option<Outcome>) -> Result<Command, String> {
        match outcome {
            Some(Outcome::AcceptRejected {
                candidate_changed,
                invalidated,
            }) => {
                // Invalidation closes the turn. A changed candidate alone admits the same step again.
                if invalidated {
                    self.phase = Phase::Done;
                    return Ok(done(DoneReason::Blocked, 0, false, None));
                }
                if candidate_changed {
                    self.phase = Phase::Admit { step };
                    return Ok(Command::Admit { step });
                }
                Err(
                    "accept rejection requires a changed candidate or an invalidated admission"
                        .into(),
                )
            }
            Some(Outcome::Accepted) => {
                self.phase = Phase::Sample { step, attempt: 0 };
                Ok(Command::Sample { step, attempt: 0 })
            }
            _ => Err("accept requires an accept outcome".into()),
        }
    }

    fn after_sample(
        &mut self,
        step: u64,
        attempt: u32,
        outcome: Option<Outcome>,
    ) -> Result<Command, String> {
        match outcome {
            Some(Outcome::SampleError { code, message }) => match code {
                SampleErrorCode::Aborted => {
                    self.phase = Phase::Done;
                    Ok(done(DoneReason::Aborted, 1, false, None))
                }
                SampleErrorCode::Retryable if attempt < self.config.stream_max_retries => {
                    let next = attempt + 1;
                    self.phase = Phase::Sample {
                        step,
                        attempt: next,
                    };
                    Ok(Command::Sample {
                        step,
                        attempt: next,
                    })
                }
                SampleErrorCode::ContextWindow if !self.overflow_blocked => {
                    self.phase = Phase::AfterCompact {
                        step,
                        resume_same_sample: true,
                    };
                    Ok(Command::MidCompact {
                        reason: CompactReason::ContextWindow,
                    })
                }
                SampleErrorCode::UsageLimit => Ok(self.terminal(DoneReason::UsageLimit, message)),
                SampleErrorCode::Fatal => Ok(self.terminal(DoneReason::Fatal, message)),
                _ => Ok(self.fail(message)),
            },
            Some(Outcome::Sampled {
                finish,
                tool_calls,
                usage_tokens,
                auto_compact_tokens,
            }) => {
                if let Some(limit) = auto_compact_tokens {
                    non_negative("autoCompactTokens", limit)?;
                    self.config.auto_compact_tokens = Some(limit);
                }
                if let Some(tokens) = usage_tokens {
                    non_negative("usageTokens", tokens)?;
                    self.config.usage_tokens = tokens;
                    self.usage_observed = true;
                }
                if finish == SampleFinish::MaxTokens {
                    self.output_limited = true;
                }
                if finish == SampleFinish::ToolCalls && tool_calls.is_empty() {
                    return Ok(self.terminal(
                        DoneReason::Fatal,
                        "native-headless: tool-calls finish contained no calls".into(),
                    ));
                }
                if finish == SampleFinish::MaxTokens && !tool_calls.is_empty() {
                    return Ok(self.terminal(
                        DoneReason::Truncated,
                        "native-headless: truncated tool call".into(),
                    ));
                }
                self.step_concluded = false;
                self.calls = tool_calls;
                if self.calls.is_empty() {
                    self.phase = Phase::AfterTools {
                        step,
                        follow_up: false,
                        max_tokens: finish == SampleFinish::MaxTokens,
                    };
                    return Ok(Command::CloseStep { step });
                }
                self.dispatch(step, 0)
            }
            _ => Err("sample requires a sampled or sample-error outcome".into()),
        }
    }

    fn after_tools(
        &mut self,
        step: u64,
        start: usize,
        len: usize,
        outcome: Option<Outcome>,
        draining: bool,
    ) -> Result<Command, String> {
        let settled = match outcome {
            Some(Outcome::ToolSettled {
                call_id,
                is_error,
                concludes_turn,
            }) if len == 1 => {
                vec![ToolSettled {
                    call_id,
                    is_error,
                    concludes_turn,
                }]
            }
            Some(Outcome::ToolSettled { .. }) => {
                return Err("a single tool settlement cannot answer a dispatched batch".into());
            }
            Some(Outcome::ToolsSettled { results }) => results,
            _ => return Err("tool execution requires the exact dispatched settlement".into()),
        };
        if settled.len() != len {
            return Err(format!(
                "tool settlement count {} does not match the dispatched set {len}",
                settled.len()
            ));
        }
        for (offset, result) in settled.iter().enumerate() {
            let expected = self
                .calls
                .get(start + offset)
                .ok_or("tool settlement exceeded the sampled calls")?;
            if result.call_id != expected.call_id {
                return Err(format!(
                    "tool settlement {} does not match {}",
                    result.call_id, expected.call_id
                ));
            }
        }
        for result in &settled {
            if result.concludes_turn && !result.is_error {
                self.step_concluded = true;
            }
        }
        if draining {
            self.phase = Phase::Done;
            return Ok(done(DoneReason::Aborted, 1, false, None));
        }
        let next = start + len;
        if next < self.calls.len() {
            return self.dispatch(step, next);
        }
        self.phase = Phase::AfterTools {
            step,
            follow_up: !self.step_concluded,
            max_tokens: false,
        };
        Ok(Command::CloseStep { step })
    }

    fn after_close_request(
        &mut self,
        step: u64,
        follow_up: bool,
        max_tokens: bool,
        outcome: Option<Outcome>,
    ) -> Result<Command, String> {
        let Some(Outcome::StepClosed {}) = outcome else {
            return Err("close-step requires a step-closed outcome".into());
        };
        // Tool follow-up stays on the next sample. A text stop or a concluding
        // tool runs the stop hook first, including when steering is already queued.
        if follow_up {
            return self.continue_after_step(step);
        }
        self.phase = Phase::Stop { step, max_tokens };
        Ok(Command::StopHook { step })
    }

    fn after_mid_compact(
        &mut self,
        step: u64,
        resume_same_sample: bool,
        outcome: Option<Outcome>,
    ) -> Result<Command, String> {
        match outcome {
            Some(Outcome::CompactFailed { message }) => Ok(self.fail(message)),
            Some(Outcome::Compacted {
                usage_tokens,
                generation,
            }) => {
                let progressed = self.note_progress(usage_tokens, generation)?;
                if !progressed && resume_same_sample {
                    self.overflow_blocked = true;
                    return Ok(self.fail(
                        "native-headless: context window exceeded without compact progress".into(),
                    ));
                }
                if resume_same_sample && progressed {
                    self.phase = Phase::Sample { step, attempt: 0 };
                    return Ok(Command::Sample { step, attempt: 0 });
                }
                self.begin_step(step + 1)
            }
            Some(Outcome::CompactSkipped) if resume_same_sample => {
                self.overflow_blocked = true;
                Ok(self.fail(
                    "native-headless: context window exceeded without compact progress".into(),
                ))
            }
            Some(Outcome::CompactSkipped) => {
                self.note_skipped();
                self.begin_step(step + 1)
            }
            _ => Err("mid-turn compact requires a compact outcome".into()),
        }
    }

    fn after_stop(
        &mut self,
        step: u64,
        max_tokens: bool,
        outcome: Option<Outcome>,
    ) -> Result<Command, String> {
        let _ = max_tokens;
        match outcome {
            Some(Outcome::StopHook { next_step }) if next_step > 0 => {
                self.continue_after_step(step)
            }
            Some(Outcome::StopHook { .. }) => Ok(self.end_completed()),
            _ => Err("stop-hook requires a stop-hook outcome".into()),
        }
    }

    /// The next model sample is reachable, so a context-limit compact may run first.
    fn continue_after_step(&mut self, step: u64) -> Result<Command, String> {
        if step >= self.config.max_steps {
            return Ok(self.step_limit());
        }
        if self.pressure_due() {
            self.phase = Phase::AfterCompact {
                step,
                resume_same_sample: false,
            };
            return Ok(Command::MidCompact {
                reason: CompactReason::ContextLimit,
            });
        }
        self.begin_step(step + 1)
    }

    fn begin_step(&mut self, step: u64) -> Result<Command, String> {
        if step == 0 || step > self.config.max_steps {
            return Ok(self.step_limit());
        }
        self.phase = Phase::Admit { step };
        Ok(Command::Admit { step })
    }

    fn step_limit(&mut self) -> Command {
        if self.output_limited {
            return self.end_max_tokens();
        }
        self.phase = Phase::Done;
        done(
            DoneReason::StepLimit,
            1,
            false,
            Some("native-headless: model step limit reached".into()),
        )
    }

    fn end_completed(&mut self) -> Command {
        if self.output_limited {
            return self.end_max_tokens();
        }
        self.phase = Phase::Done;
        done(DoneReason::Completed, 0, true, None)
    }

    fn end_max_tokens(&mut self) -> Command {
        self.phase = Phase::Done;
        done(
            DoneReason::MaxTokens,
            1,
            true,
            Some("native-headless: model output token budget reached".into()),
        )
    }

    fn dispatch(&mut self, step: u64, index: usize) -> Result<Command, String> {
        let len = self.dispatch_len(index);
        self.phase = Phase::Tools {
            step,
            start: index,
            len,
        };
        Ok(self.dispatch_command(step, index, len, false))
    }

    fn dispatch_len(&self, index: usize) -> usize {
        let rest = &self.calls[index..];
        let Some(first) = rest.first() else { return 1 };
        if !first.parallel {
            return 1;
        }
        let parallel = rest.iter().take_while(|call| call.parallel).count();
        if parallel > 1 {
            parallel
        } else {
            1
        }
    }

    fn dispatch_command(&self, step: u64, index: usize, len: usize, drain: bool) -> Command {
        let calls: Vec<BatchCall> = self.calls[index..index + len]
            .iter()
            .enumerate()
            .map(|(offset, call)| BatchCall {
                index: index + offset,
                call_id: call.call_id.clone(),
                name: call.name.clone(),
            })
            .collect();
        if drain {
            return Command::DrainDispatch { step, calls };
        }
        if calls.len() > 1 {
            return Command::ExecuteTools { step, calls };
        }
        let call = &self.calls[index];
        Command::ExecuteTool {
            step,
            index,
            call_id: call.call_id.clone(),
            name: call.name.clone(),
            parallel: call.parallel,
        }
    }

    fn observation(&self) -> (i64, Option<i64>) {
        (self.config.usage_tokens, self.config.auto_compact_tokens)
    }

    fn note_skipped(&mut self) {
        self.checked_without_progress = Some(self.observation());
    }

    fn note_progress(&mut self, usage_tokens: i64, generation: u64) -> Result<bool, String> {
        non_negative("usageTokens", usage_tokens)?;
        let generation_advanced = generation > self.compact_generation;
        let usage_reduced = self.usage_observed && usage_tokens < self.config.usage_tokens;
        let progressed = generation_advanced && (!self.usage_observed || usage_reduced);
        if progressed {
            self.usage_observed = true;
            self.config.usage_tokens = usage_tokens;
            self.compact_generation = generation;
            self.checked_without_progress = None;
            return Ok(true);
        }
        self.note_skipped();
        Ok(false)
    }

    fn over_limit(&self) -> bool {
        match self.config.auto_compact_tokens {
            Some(limit) => self.config.usage_tokens >= limit,
            None => false,
        }
    }

    /// Another sample is reachable and this usage/limit pair has not already failed to progress.
    fn pressure_due(&self) -> bool {
        let wants = self.config.pressure_checks || self.over_limit();
        wants && self.checked_without_progress != Some(self.observation())
    }

    fn downshift(&self) -> bool {
        let (Some(previous), Some(current)) = (
            self.config.previous_context_window,
            self.config.context_window,
        ) else {
            return false;
        };
        let Some(limit) = self.config.auto_compact_tokens else {
            return false;
        };
        self.config.model_downshift && previous > current && self.config.usage_tokens > limit
    }

    fn fail(&mut self, message: String) -> Command {
        self.terminal(DoneReason::Error, message)
    }

    fn terminal(&mut self, reason: DoneReason, message: String) -> Command {
        self.phase = Phase::Done;
        done(reason, 1, false, Some(message))
    }
}

fn non_negative(name: &str, value: i64) -> Result<(), String> {
    if value < 0 {
        Err(format!("{name} must be non-negative"))
    } else {
        Ok(())
    }
}

fn done(
    reason: DoneReason,
    exit_code: i32,
    capture_answer: bool,
    message: Option<String>,
) -> Command {
    Command::Done {
        reason,
        exit_code,
        capture_answer,
        message,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(max_steps: u64) -> TurnConfig {
        TurnConfig {
            max_steps,
            stream_max_retries: 0,
            auto_compact_tokens: Some(100),
            usage_tokens: 0,
            context_window: Some(200),
            previous_context_window: None,
            model_downshift: false,
            compact_generation: 0,
            pressure_checks: false,
            usage_observed: false,
        }
    }

    fn machine(max_steps: u64) -> Machine {
        Machine::new(config(max_steps)).unwrap()
    }

    fn call(id: &str, name: &str, parallel: bool) -> ToolCallFact {
        ToolCallFact {
            call_id: id.into(),
            name: name.into(),
            parallel,
        }
    }

    fn admit(turn: &mut Machine) {
        assert!(matches!(
            turn.next(None).unwrap(),
            Command::Admit { step: 1 }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::Admitted)).unwrap(),
            Command::Accept { step: 1 }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::Accepted)).unwrap(),
            Command::Sample {
                step: 1,
                attempt: 0
            }
        ));
    }

    fn sample(turn: &mut Machine, calls: Vec<ToolCallFact>, usage: i64) -> Command {
        turn.next(Some(Outcome::Sampled {
            finish: SampleFinish::ToolCalls,
            tool_calls: calls,
            usage_tokens: Some(usage),
            auto_compact_tokens: None,
        }))
        .unwrap()
    }

    #[test]
    fn serial_tool_then_answer_matches_one_step_follow_up() {
        let mut turn = machine(4);
        admit(&mut turn);
        let command = sample(&mut turn, vec![call("c1", "edit", false)], 10);
        assert!(matches!(
            command,
            Command::ExecuteTool {
                index: 0,
                parallel: false,
                ..
            }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::ToolSettled {
                call_id: "c1".into(),
                is_error: false,
                concludes_turn: false
            }))
            .unwrap(),
            Command::CloseStep { step: 1 }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::StepClosed {})).unwrap(),
            Command::Admit { step: 2 }
        ));
    }

    #[test]
    fn parallel_batch_uses_the_host_capability_not_the_name() {
        let mut turn = machine(2);
        admit(&mut turn);
        let command = sample(
            &mut turn,
            vec![call("a", "read_file", true), call("b", "custom_read", true)],
            1,
        );
        match command {
            Command::ExecuteTools { calls, .. } => {
                assert_eq!(
                    calls
                        .iter()
                        .map(|call| call.call_id.as_str())
                        .collect::<Vec<_>>(),
                    ["a", "b"]
                );
            }
            other => panic!("expected batch, got {other:?}"),
        }
    }

    #[test]
    fn registry_can_force_read_file_serial() {
        let mut turn = machine(2);
        admit(&mut turn);
        let command = sample(
            &mut turn,
            vec![call("a", "read_file", false), call("b", "read_file", false)],
            1,
        );
        assert!(
            matches!(command, Command::ExecuteTool { call_id, parallel: false, .. } if call_id == "a")
        );
    }

    #[test]
    fn single_settlement_rejects_a_larger_set() {
        let mut turn = machine(2);
        admit(&mut turn);
        sample(
            &mut turn,
            vec![call("a", "edit", false), call("b", "edit", false)],
            1,
        );
        let error = turn
            .next(Some(Outcome::ToolsSettled {
                results: vec![
                    ToolSettled {
                        call_id: "a".into(),
                        is_error: false,
                        concludes_turn: false,
                    },
                    ToolSettled {
                        call_id: "b".into(),
                        is_error: false,
                        concludes_turn: false,
                    },
                ],
            }))
            .unwrap_err();
        assert!(error.contains("does not match"));
        let next = turn
            .next(Some(Outcome::ToolSettled {
                call_id: "a".into(),
                is_error: false,
                concludes_turn: false,
            }))
            .unwrap();
        assert!(matches!(next, Command::ExecuteTool { call_id, .. } if call_id == "b"));
    }

    #[test]
    fn short_batch_does_not_redispatch_the_missing_call() {
        let mut turn = machine(2);
        admit(&mut turn);
        let command = sample(
            &mut turn,
            vec![call("a", "read_file", true), call("b", "read_file", true)],
            1,
        );
        assert!(matches!(command, Command::ExecuteTools { .. }));
        let error = turn
            .next(Some(Outcome::ToolsSettled {
                results: vec![ToolSettled {
                    call_id: "a".into(),
                    is_error: false,
                    concludes_turn: false,
                }],
            }))
            .unwrap_err();
        assert!(error.contains("does not match"));
        let error = turn
            .next(Some(Outcome::ToolSettled {
                call_id: "b".into(),
                is_error: false,
                concludes_turn: false,
            }))
            .unwrap_err();
        assert!(error.contains("cannot answer a dispatched batch"));
    }

    #[test]
    fn cancel_drains_the_outstanding_dispatch_before_done() {
        let mut turn = machine(3);
        admit(&mut turn);
        sample(
            &mut turn,
            vec![call("a", "edit", false), call("b", "edit", false)],
            1,
        );
        let drain = turn.next(Some(Outcome::Cancelled)).unwrap();
        match drain {
            Command::DrainDispatch { calls, .. } => {
                assert_eq!(
                    calls
                        .iter()
                        .map(|call| call.call_id.as_str())
                        .collect::<Vec<_>>(),
                    ["a"]
                );
            }
            other => panic!("expected drain, got {other:?}"),
        }
        let done = turn
            .next(Some(Outcome::ToolSettled {
                call_id: "a".into(),
                is_error: true,
                concludes_turn: false,
            }))
            .unwrap();
        assert!(matches!(
            done,
            Command::Done {
                reason: DoneReason::Aborted,
                exit_code: 1,
                ..
            }
        ));
        assert!(turn
            .next(Some(Outcome::ToolSettled {
                call_id: "b".into(),
                is_error: false,
                concludes_turn: false
            }))
            .is_err());
    }

    #[test]
    fn invalidated_admission_blocks_even_when_the_candidate_changed() {
        let mut turn = machine(2);
        assert!(matches!(
            turn.next(None).unwrap(),
            Command::Admit { step: 1 }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::Admitted)).unwrap(),
            Command::Accept { step: 1 }
        ));
        let blocked = turn
            .next(Some(Outcome::AcceptRejected {
                candidate_changed: true,
                invalidated: true,
            }))
            .unwrap();
        assert!(matches!(
            blocked,
            Command::Done {
                reason: DoneReason::Blocked,
                exit_code: 0,
                ..
            }
        ));
        let mut retry = machine(2);
        assert!(matches!(
            retry.next(None).unwrap(),
            Command::Admit { step: 1 }
        ));
        assert!(matches!(
            retry.next(Some(Outcome::Admitted)).unwrap(),
            Command::Accept { step: 1 }
        ));
        assert!(matches!(
            retry
                .next(Some(Outcome::AcceptRejected {
                    candidate_changed: true,
                    invalidated: false
                }))
                .unwrap(),
            Command::Admit { step: 1 }
        ));
    }

    #[test]
    fn context_limit_compacts_before_the_next_admit_only_with_progress() {
        let mut turn = machine(3);
        admit(&mut turn);
        sample(&mut turn, vec![call("a", "bash", false)], 100);
        turn.next(Some(Outcome::ToolSettled {
            call_id: "a".into(),
            is_error: false,
            concludes_turn: false,
        }))
        .unwrap();
        let compact = turn.next(Some(Outcome::StepClosed {})).unwrap();
        assert!(matches!(
            compact,
            Command::MidCompact {
                reason: CompactReason::ContextLimit
            }
        ));
        let admit = turn
            .next(Some(Outcome::Compacted {
                usage_tokens: 40,
                generation: 1,
            }))
            .unwrap();
        assert!(matches!(admit, Command::Admit { step: 2 }));
    }

    #[test]
    fn skipped_context_limit_does_not_consume_context_window_recovery() {
        let mut turn = machine(3);
        admit(&mut turn);
        sample(&mut turn, vec![call("a", "bash", false)], 100);
        turn.next(Some(Outcome::ToolSettled {
            call_id: "a".into(),
            is_error: false,
            concludes_turn: false,
        }))
        .unwrap();
        assert!(matches!(
            turn.next(Some(Outcome::StepClosed {})).unwrap(),
            Command::MidCompact {
                reason: CompactReason::ContextLimit
            }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::CompactSkipped)).unwrap(),
            Command::Admit { step: 2 }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::Admitted)).unwrap(),
            Command::Accept { step: 2 }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::Accepted)).unwrap(),
            Command::Sample {
                step: 2,
                attempt: 0
            }
        ));
        let compact = turn
            .next(Some(Outcome::SampleError {
                code: SampleErrorCode::ContextWindow,
                message: "window".into(),
            }))
            .unwrap();
        assert!(matches!(
            compact,
            Command::MidCompact {
                reason: CompactReason::ContextWindow
            }
        ));
    }

    #[test]
    fn compact_without_progress_is_not_retried() {
        let mut turn = machine(3);
        admit(&mut turn);
        let compact = turn
            .next(Some(Outcome::SampleError {
                code: SampleErrorCode::ContextWindow,
                message: "window".into(),
            }))
            .unwrap();
        assert!(matches!(
            compact,
            Command::MidCompact {
                reason: CompactReason::ContextWindow
            }
        ));
        let done = turn
            .next(Some(Outcome::Compacted {
                usage_tokens: 10,
                generation: 0,
            }))
            .unwrap();
        assert!(matches!(
            done,
            Command::Done {
                reason: DoneReason::Error,
                ..
            }
        ));
    }

    #[test]
    fn concludes_turn_still_settles_later_calls_then_stops() {
        let mut turn = machine(3);
        admit(&mut turn);
        sample(
            &mut turn,
            vec![call("a", "edit", false), call("b", "bash", false)],
            1,
        );
        let next = turn
            .next(Some(Outcome::ToolSettled {
                call_id: "a".into(),
                is_error: false,
                concludes_turn: true,
            }))
            .unwrap();
        assert!(matches!(next, Command::ExecuteTool { call_id, .. } if call_id == "b"));
        let close = turn
            .next(Some(Outcome::ToolSettled {
                call_id: "b".into(),
                is_error: false,
                concludes_turn: false,
            }))
            .unwrap();
        assert!(matches!(close, Command::CloseStep { step: 1 }));
        let stop = turn.next(Some(Outcome::StepClosed {})).unwrap();
        assert!(matches!(stop, Command::StopHook { step: 1 }));
        let next = turn.next(Some(Outcome::StopHook { next_step: 2 })).unwrap();
        assert!(matches!(next, Command::Admit { step: 2 }));
    }

    #[test]
    fn no_tool_follow_up_and_no_steering_runs_the_stop_hook() {
        let mut turn = machine(3);
        admit(&mut turn);
        let close = turn
            .next(Some(Outcome::Sampled {
                finish: SampleFinish::Stop,
                tool_calls: vec![],
                usage_tokens: Some(1),
                auto_compact_tokens: None,
            }))
            .unwrap();
        assert!(matches!(close, Command::CloseStep { step: 1 }));
        let stop = turn.next(Some(Outcome::StepClosed {})).unwrap();
        assert!(matches!(stop, Command::StopHook { step: 1 }));
        let done = turn.next(Some(Outcome::StopHook { next_step: 0 })).unwrap();
        assert!(matches!(
            done,
            Command::Done {
                reason: DoneReason::Completed,
                ..
            }
        ));
    }

    #[test]
    fn text_stop_at_the_step_limit_runs_the_stop_hook() {
        let mut turn = machine(1);
        admit(&mut turn);
        turn.next(Some(Outcome::Sampled {
            finish: SampleFinish::Stop,
            tool_calls: vec![],
            usage_tokens: Some(100),
            auto_compact_tokens: None,
        }))
        .unwrap();
        let stop = turn.next(Some(Outcome::StepClosed {})).unwrap();
        assert!(matches!(stop, Command::StopHook { step: 1 }));
    }

    #[test]
    fn host_pressure_check_runs_only_when_another_sample_can_start() {
        let mut limits = config(1);
        limits.pressure_checks = true;
        limits.auto_compact_tokens = None;
        let mut turn = Machine::new(limits).unwrap();
        assert!(matches!(
            turn.next(None).unwrap(),
            Command::PreCompact {
                reason: CompactReason::ContextLimit
            }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::CompactSkipped)).unwrap(),
            Command::Admit { step: 1 }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::Admitted)).unwrap(),
            Command::Accept { step: 1 }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::Accepted)).unwrap(),
            Command::Sample {
                step: 1,
                attempt: 0
            }
        ));
        sample(&mut turn, vec![call("a", "bash", false)], 1);
        turn.next(Some(Outcome::ToolSettled {
            call_id: "a".into(),
            is_error: false,
            concludes_turn: false,
        }))
        .unwrap();
        let done = turn.next(Some(Outcome::StepClosed {})).unwrap();
        assert!(matches!(
            done,
            Command::Done {
                reason: DoneReason::StepLimit,
                ..
            }
        ));
    }

    #[test]
    fn context_window_without_compact_progress_fails() {
        let mut turn = machine(2);
        admit(&mut turn);
        let compact = turn
            .next(Some(Outcome::SampleError {
                code: SampleErrorCode::ContextWindow,
                message: "window".into(),
            }))
            .unwrap();
        assert!(matches!(
            compact,
            Command::MidCompact {
                reason: CompactReason::ContextWindow
            }
        ));
        let done = turn.next(Some(Outcome::CompactSkipped)).unwrap();
        assert!(matches!(
            done,
            Command::Done {
                reason: DoneReason::Error,
                ..
            }
        ));
    }

    #[test]
    fn max_tokens_is_not_a_successful_exit() {
        let mut turn = machine(1);
        admit(&mut turn);
        turn.next(Some(Outcome::Sampled {
            finish: SampleFinish::MaxTokens,
            tool_calls: vec![],
            usage_tokens: Some(1),
            auto_compact_tokens: None,
        }))
        .unwrap();
        let stop = turn.next(Some(Outcome::StepClosed {})).unwrap();
        assert!(matches!(stop, Command::StopHook { .. }));
        let done = turn.next(Some(Outcome::StopHook { next_step: 0 })).unwrap();
        assert!(matches!(
            done,
            Command::Done {
                reason: DoneReason::MaxTokens,
                exit_code: 1,
                capture_answer: true,
                ..
            }
        ));
    }

    #[test]
    fn step_limit_does_not_compact_for_an_unreachable_sample() {
        let mut turn = machine(1);
        admit(&mut turn);
        sample(&mut turn, vec![call("a", "bash", false)], 100);
        turn.next(Some(Outcome::ToolSettled {
            call_id: "a".into(),
            is_error: false,
            concludes_turn: false,
        }))
        .unwrap();
        let done = turn.next(Some(Outcome::StepClosed {})).unwrap();
        assert!(matches!(
            done,
            Command::Done {
                reason: DoneReason::StepLimit,
                exit_code: 1,
                ..
            }
        ));
    }

    #[test]
    fn usage_limit_fatal_and_truncated_keep_distinct_reasons() {
        let mut usage = machine(2);
        admit(&mut usage);
        let done = usage
            .next(Some(Outcome::SampleError {
                code: SampleErrorCode::UsageLimit,
                message: "quota".into(),
            }))
            .unwrap();
        assert!(matches!(
            done,
            Command::Done {
                reason: DoneReason::UsageLimit,
                exit_code: 1,
                ..
            }
        ));

        let mut fatal = machine(2);
        admit(&mut fatal);
        let done = fatal
            .next(Some(Outcome::SampleError {
                code: SampleErrorCode::Fatal,
                message: "provider".into(),
            }))
            .unwrap();
        assert!(matches!(
            done,
            Command::Done {
                reason: DoneReason::Fatal,
                ..
            }
        ));

        let mut truncated = machine(2);
        admit(&mut truncated);
        let done = truncated
            .next(Some(Outcome::Sampled {
                finish: SampleFinish::MaxTokens,
                tool_calls: vec![call("a", "edit", false)],
                usage_tokens: Some(1),
                auto_compact_tokens: None,
            }))
            .unwrap();
        assert!(matches!(
            done,
            Command::Done {
                reason: DoneReason::Truncated,
                ..
            }
        ));
    }

    #[test]
    fn configured_controller_retry_is_one_extra_sample() {
        let mut limits = config(2);
        limits.stream_max_retries = 1;
        let mut turn = Machine::new(limits).unwrap();
        admit(&mut turn);
        let again = turn
            .next(Some(Outcome::SampleError {
                code: SampleErrorCode::Retryable,
                message: "again".into(),
            }))
            .unwrap();
        assert!(matches!(again, Command::Sample { attempt: 1, .. }));
        let done = turn
            .next(Some(Outcome::SampleError {
                code: SampleErrorCode::Retryable,
                message: "again".into(),
            }))
            .unwrap();
        assert!(matches!(
            done,
            Command::Done {
                reason: DoneReason::Error,
                ..
            }
        ));
    }

    #[test]
    fn provider_retry_is_not_repeated_when_the_host_owns_attempts() {
        let mut turn = machine(2);
        admit(&mut turn);
        let done = turn
            .next(Some(Outcome::SampleError {
                code: SampleErrorCode::Retryable,
                message: "again".into(),
            }))
            .unwrap();
        assert!(matches!(
            done,
            Command::Done {
                reason: DoneReason::Error,
                ..
            }
        ));
    }

    #[test]
    fn rejected_batch_does_not_keep_a_concluding_prefix() {
        let mut turn = machine(3);
        admit(&mut turn);
        let command = sample(
            &mut turn,
            vec![call("a", "edit", true), call("b", "edit", true)],
            10,
        );
        assert!(matches!(command, Command::ExecuteTools { .. }));
        let error = turn
            .next(Some(Outcome::ToolsSettled {
                results: vec![
                    ToolSettled {
                        call_id: "a".into(),
                        is_error: false,
                        concludes_turn: true,
                    },
                    ToolSettled {
                        call_id: "wrong".into(),
                        is_error: false,
                        concludes_turn: false,
                    },
                ],
            }))
            .unwrap_err();
        assert!(error.contains("does not match"));
        let close = turn
            .next(Some(Outcome::ToolsSettled {
                results: vec![
                    ToolSettled {
                        call_id: "a".into(),
                        is_error: false,
                        concludes_turn: false,
                    },
                    ToolSettled {
                        call_id: "b".into(),
                        is_error: false,
                        concludes_turn: false,
                    },
                ],
            }))
            .unwrap();
        assert!(matches!(close, Command::CloseStep { step: 1 }));
        let next = turn.next(Some(Outcome::StepClosed {})).unwrap();
        assert!(matches!(next, Command::Admit { step: 2 }));
    }

    #[test]
    fn queued_next_step_compacts_after_the_stop_hook() {
        let mut turn = machine(4);
        admit(&mut turn);
        turn.next(Some(Outcome::Sampled {
            finish: SampleFinish::Stop,
            tool_calls: vec![],
            usage_tokens: Some(100),
            auto_compact_tokens: None,
        }))
        .unwrap();
        let stop = turn.next(Some(Outcome::StepClosed {})).unwrap();
        assert!(matches!(stop, Command::StopHook { step: 1 }));
        let compact = turn.next(Some(Outcome::StopHook { next_step: 2 })).unwrap();
        assert!(matches!(
            compact,
            Command::MidCompact {
                reason: CompactReason::ContextLimit
            }
        ));
    }

    #[test]
    fn unmetered_zero_usage_accepts_a_newer_generation() {
        let mut turn = machine(3);
        admit(&mut turn);
        let compact = turn
            .next(Some(Outcome::SampleError {
                code: SampleErrorCode::ContextWindow,
                message: "window".into(),
            }))
            .unwrap();
        assert!(matches!(
            compact,
            Command::MidCompact {
                reason: CompactReason::ContextWindow
            }
        ));
        let sample = turn
            .next(Some(Outcome::Compacted {
                usage_tokens: 15,
                generation: 1,
            }))
            .unwrap();
        assert!(matches!(
            sample,
            Command::Sample {
                step: 1,
                attempt: 0
            }
        ));
    }

    #[test]
    fn pressure_progress_does_not_block_a_later_context_window() {
        let mut limits = config(3);
        limits.usage_tokens = 140;
        let mut turn = Machine::new(limits).unwrap();
        assert!(matches!(
            turn.next(None).unwrap(),
            Command::PreCompact {
                reason: CompactReason::ContextLimit
            }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::Compacted {
                usage_tokens: 40,
                generation: 1
            }))
            .unwrap(),
            Command::Admit { step: 1 }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::Admitted)).unwrap(),
            Command::Accept { step: 1 }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::Accepted)).unwrap(),
            Command::Sample {
                step: 1,
                attempt: 0
            }
        ));
        let compact = turn
            .next(Some(Outcome::SampleError {
                code: SampleErrorCode::ContextWindow,
                message: "window".into(),
            }))
            .unwrap();
        assert!(matches!(
            compact,
            Command::MidCompact {
                reason: CompactReason::ContextWindow
            }
        ));
    }

    #[test]
    fn downshift_rechecks_the_current_window_and_exact_limit_stays_current() {
        let mut over = config(3);
        over.usage_tokens = 150;
        over.context_window = Some(100);
        over.previous_context_window = Some(300);
        over.model_downshift = true;
        let mut turn = Machine::new(over).unwrap();
        assert!(matches!(
            turn.next(None).unwrap(),
            Command::PreCompact {
                reason: CompactReason::ModelDownshift
            }
        ));
        let current = turn
            .next(Some(Outcome::Compacted {
                usage_tokens: 100,
                generation: 1,
            }))
            .unwrap();
        assert!(matches!(
            current,
            Command::PreCompact {
                reason: CompactReason::ContextLimit
            }
        ));

        let mut exact = config(3);
        exact.usage_tokens = 100;
        exact.context_window = Some(100);
        exact.previous_context_window = Some(300);
        exact.model_downshift = true;
        let mut current_limit = Machine::new(exact).unwrap();
        assert!(matches!(
            current_limit.next(None).unwrap(),
            Command::PreCompact {
                reason: CompactReason::ContextLimit
            }
        ));
    }

    #[test]
    fn new_usage_rechecks_pressure_and_a_skipped_observation_does_not() {
        let mut turn = machine(4);
        admit(&mut turn);
        sample(&mut turn, vec![call("a", "bash", false)], 110);
        turn.next(Some(Outcome::ToolSettled {
            call_id: "a".into(),
            is_error: false,
            concludes_turn: false,
        }))
        .unwrap();
        assert!(matches!(
            turn.next(Some(Outcome::StepClosed {})).unwrap(),
            Command::MidCompact {
                reason: CompactReason::ContextLimit
            }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::Compacted {
                usage_tokens: 40,
                generation: 1
            }))
            .unwrap(),
            Command::Admit { step: 2 }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::Admitted)).unwrap(),
            Command::Accept { step: 2 }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::Accepted)).unwrap(),
            Command::Sample {
                step: 2,
                attempt: 0
            }
        ));
        sample(&mut turn, vec![call("b", "bash", false)], 130);
        turn.next(Some(Outcome::ToolSettled {
            call_id: "b".into(),
            is_error: false,
            concludes_turn: false,
        }))
        .unwrap();
        assert!(matches!(
            turn.next(Some(Outcome::StepClosed {})).unwrap(),
            Command::MidCompact {
                reason: CompactReason::ContextLimit
            }
        ));

        let mut skipped = machine(4);
        admit(&mut skipped);
        sample(&mut skipped, vec![call("a", "bash", false)], 110);
        skipped
            .next(Some(Outcome::ToolSettled {
                call_id: "a".into(),
                is_error: false,
                concludes_turn: false,
            }))
            .unwrap();
        assert!(matches!(
            skipped.next(Some(Outcome::StepClosed {})).unwrap(),
            Command::MidCompact { .. }
        ));
        assert!(matches!(
            skipped.next(Some(Outcome::CompactSkipped)).unwrap(),
            Command::Admit { step: 2 }
        ));
        assert!(matches!(
            skipped.next(Some(Outcome::Admitted)).unwrap(),
            Command::Accept { step: 2 }
        ));
        assert!(matches!(
            skipped.next(Some(Outcome::Accepted)).unwrap(),
            Command::Sample {
                step: 2,
                attempt: 0
            }
        ));
        let close = skipped
            .next(Some(Outcome::Sampled {
                finish: SampleFinish::ToolCalls,
                tool_calls: vec![call("b", "bash", false)],
                usage_tokens: None,
                auto_compact_tokens: None,
            }))
            .unwrap();
        assert!(matches!(close, Command::ExecuteTool { .. }));
        skipped
            .next(Some(Outcome::ToolSettled {
                call_id: "b".into(),
                is_error: false,
                concludes_turn: false,
            }))
            .unwrap();
        let next = skipped.next(Some(Outcome::StepClosed {})).unwrap();
        assert!(matches!(next, Command::Admit { step: 3 }));
    }

    #[test]
    fn max_tokens_survives_a_later_ordinary_sample_and_the_step_cap() {
        let mut turn = machine(2);
        admit(&mut turn);
        turn.next(Some(Outcome::Sampled {
            finish: SampleFinish::MaxTokens,
            tool_calls: vec![],
            usage_tokens: Some(10),
            auto_compact_tokens: None,
        }))
        .unwrap();
        assert!(matches!(
            turn.next(Some(Outcome::StepClosed {})).unwrap(),
            Command::StopHook { step: 1 }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::StopHook { next_step: 2 })).unwrap(),
            Command::Admit { step: 2 }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::Admitted)).unwrap(),
            Command::Accept { step: 2 }
        ));
        assert!(matches!(
            turn.next(Some(Outcome::Accepted)).unwrap(),
            Command::Sample {
                step: 2,
                attempt: 0
            }
        ));
        turn.next(Some(Outcome::Sampled {
            finish: SampleFinish::Stop,
            tool_calls: vec![],
            usage_tokens: Some(20),
            auto_compact_tokens: None,
        }))
        .unwrap();
        assert!(matches!(
            turn.next(Some(Outcome::StepClosed {})).unwrap(),
            Command::StopHook { step: 2 }
        ));
        let done = turn.next(Some(Outcome::StopHook { next_step: 0 })).unwrap();
        assert!(matches!(
            done,
            Command::Done {
                reason: DoneReason::MaxTokens,
                exit_code: 1,
                capture_answer: true,
                ..
            }
        ));

        let mut last = machine(1);
        admit(&mut last);
        last.next(Some(Outcome::Sampled {
            finish: SampleFinish::MaxTokens,
            tool_calls: vec![],
            usage_tokens: Some(100),
            auto_compact_tokens: None,
        }))
        .unwrap();
        assert!(matches!(
            last.next(Some(Outcome::StepClosed {})).unwrap(),
            Command::StopHook { .. }
        ));
        let capped = last.next(Some(Outcome::StopHook { next_step: 2 })).unwrap();
        assert!(matches!(
            capped,
            Command::Done {
                reason: DoneReason::MaxTokens,
                capture_answer: true,
                ..
            }
        ));
    }

    #[test]
    fn rejects_unsafe_max_steps_and_negative_tokens() {
        assert!(Machine::new(config(0)).is_err());
        assert!(Machine::new(config(1 << 53)).is_err());
        let mut negative = config(2);
        negative.usage_tokens = -1;
        assert!(Machine::new(negative).is_err());
    }
}
