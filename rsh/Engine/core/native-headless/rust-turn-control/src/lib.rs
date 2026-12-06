//! Node-API face for the RedSpark Harness turn controller.
//!
//! The decisions come from OpenAI Codex rust-v0.130.0 commit
//! 58573da43ab697e8b79f152c53df4b42230395a8, Apache-2.0. See NOTICE.

mod machine;

use machine::{Command, Machine, Outcome, TurnConfig};
use napi::bindgen_prelude::*;
use napi_derive::napi;

#[napi]
pub struct TurnController {
    machine: Machine,
}

#[napi]
impl TurnController {
    #[napi(constructor)]
    pub fn new(config_json: String) -> Result<Self> {
        let config: TurnConfig = serde_json::from_str(&config_json)
            .map_err(|error| Error::from_reason(format!("turn config is invalid: {error}")))?;
        let machine = Machine::new(config).map_err(Error::from_reason)?;
        Ok(Self { machine })
    }

    /// Advance one decision. `outcome_json` is null only for the first call.
    #[napi]
    pub fn next(&mut self, outcome_json: Option<String>) -> Result<String> {
        let outcome = match outcome_json {
            None => None,
            Some(json) => Some(serde_json::from_str::<Outcome>(&json).map_err(|error| {
                Error::from_reason(format!("turn outcome is invalid: {error}"))
            })?),
        };
        let command: Command = self.machine.next(outcome).map_err(Error::from_reason)?;
        serde_json::to_string(&command)
            .map_err(|error| Error::from_reason(format!("turn command encoding failed: {error}")))
    }
}
