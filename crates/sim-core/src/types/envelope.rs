//! The response envelope from `schemas/SIM_API.md`:
//!
//! ```json
//! { "ok": true, "value": ... }
//! { "ok": false, "error": { "code": "invalid_request", "message": "..." } }
//! ```

use std::fmt;

use serde::de::{self, Deserializer};
use serde::ser::Serializer;
use serde::{Deserialize, Serialize};

/// Error codes an export can return.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    /// Malformed JSON, a missing field, or a value of the wrong shape.
    InvalidRequest,
    /// A design failed validation. The message is the first validation error.
    InvalidDesign,
    InvalidTrack,
    InvalidRuleset,
    NotImplemented,
    Internal,
}

impl ErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            ErrorCode::InvalidRequest => "invalid_request",
            ErrorCode::InvalidDesign => "invalid_design",
            ErrorCode::InvalidTrack => "invalid_track",
            ErrorCode::InvalidRuleset => "invalid_ruleset",
            ErrorCode::NotImplemented => "not_implemented",
            ErrorCode::Internal => "internal",
        }
    }
}

impl fmt::Display for ErrorCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// The `error` object of a failed call.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct SimError {
    pub code: ErrorCode,
    pub message: String,
}

impl SimError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        SimError {
            code,
            message: message.into(),
        }
    }

    pub fn invalid_request(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidRequest, message)
    }

    pub fn invalid_design(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidDesign, message)
    }

    pub fn invalid_track(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidTrack, message)
    }

    pub fn invalid_ruleset(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidRuleset, message)
    }

    /// `not_implemented` for the named export.
    pub fn not_implemented(export: &str) -> Self {
        Self::new(
            ErrorCode::NotImplemented,
            format!("{export} is not implemented yet"),
        )
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Internal, message)
    }
}

impl fmt::Display for SimError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for SimError {}

/// What every JSON-returning export returns.
#[derive(Debug, Clone, PartialEq)]
pub enum Envelope<T> {
    Ok(T),
    Err(SimError),
}

impl<T> From<Result<T, SimError>> for Envelope<T> {
    fn from(result: Result<T, SimError>) -> Self {
        match result {
            Ok(value) => Envelope::Ok(value),
            Err(error) => Envelope::Err(error),
        }
    }
}

impl<T> From<Envelope<T>> for Result<T, SimError> {
    fn from(envelope: Envelope<T>) -> Self {
        match envelope {
            Envelope::Ok(value) => Ok(value),
            Envelope::Err(error) => Err(error),
        }
    }
}

impl<T: Serialize> Envelope<T> {
    /// Serializes the envelope. Never fails: if the value cannot be serialized, the result is
    /// an `internal` error envelope instead.
    pub fn to_json(&self) -> String {
        match serde_json::to_string(self) {
            Ok(json) => json,
            Err(err) => internal_error_json(&format!("failed to serialize response: {err}")),
        }
    }
}

/// An `internal` error envelope built without any fallible step.
pub fn internal_error_json(message: &str) -> String {
    let message = serde_json::Value::String(message.to_owned());
    format!(r#"{{"ok":false,"error":{{"code":"internal","message":{message}}}}}"#)
}

#[derive(Serialize)]
struct EnvelopeOut<'a, T> {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<&'a T>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<&'a SimError>,
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields, bound(deserialize = "T: Deserialize<'de>"))]
struct EnvelopeIn<T> {
    ok: bool,
    #[serde(default, deserialize_with = "super::non_null")]
    value: Option<T>,
    #[serde(default, deserialize_with = "super::non_null")]
    error: Option<SimError>,
}

json_object!(SimError, EnvelopeIn<T>);
json_string_enum!(ErrorCode);

impl<T: Serialize> Serialize for Envelope<T> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let out = match self {
            Envelope::Ok(value) => EnvelopeOut {
                ok: true,
                value: Some(value),
                error: None,
            },
            Envelope::Err(error) => EnvelopeOut {
                ok: false,
                value: None,
                error: Some(error),
            },
        };
        out.serialize(serializer)
    }
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Envelope<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = EnvelopeIn::<T>::deserialize(deserializer)?;
        match (raw.ok, raw.value, raw.error) {
            (true, Some(value), None) => Ok(Envelope::Ok(value)),
            (false, None, Some(error)) => Ok(Envelope::Err(error)),
            (true, _, _) => Err(de::Error::custom(
                "an ok envelope must have `value` and no `error`",
            )),
            (false, _, _) => Err(de::Error::custom(
                "a failed envelope must have `error` and no `value`",
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ok_envelope_shape() {
        let env: Envelope<u32> = Envelope::Ok(7);
        assert_eq!(
            serde_json::to_value(&env).unwrap(),
            json!({ "ok": true, "value": 7 })
        );
    }

    #[test]
    fn error_envelope_shape() {
        let env: Envelope<u32> = Envelope::Err(SimError::not_implemented("run_race"));
        assert_eq!(
            serde_json::to_value(&env).unwrap(),
            json!({
                "ok": false,
                "error": { "code": "not_implemented", "message": "run_race is not implemented yet" }
            })
        );
    }

    #[test]
    fn error_codes_use_schema_strings() {
        for code in [
            ErrorCode::InvalidRequest,
            ErrorCode::InvalidDesign,
            ErrorCode::InvalidTrack,
            ErrorCode::InvalidRuleset,
            ErrorCode::NotImplemented,
            ErrorCode::Internal,
        ] {
            assert_eq!(serde_json::to_value(code).unwrap(), json!(code.as_str()));
        }
    }

    #[test]
    fn round_trips_and_rejects_inconsistent_envelopes() {
        let env: Envelope<u32> = Envelope::Err(SimError::invalid_request("bad"));
        let back: Envelope<u32> = serde_json::from_str(&env.to_json()).unwrap();
        assert_eq!(back, env);

        for bad in [
            r#"{"ok":true}"#,
            r#"{"ok":false}"#,
            r#"{"ok":true,"value":1,"error":{"code":"internal","message":"x"}}"#,
            r#"{"ok":true,"value":1,"extra":1}"#,
        ] {
            assert!(serde_json::from_str::<Envelope<u32>>(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn internal_error_json_escapes_message() {
        let json = internal_error_json("quote \" and newline \n");
        let env: Envelope<u32> = serde_json::from_str(&json).unwrap();
        assert_eq!(
            env,
            Envelope::Err(SimError::internal("quote \" and newline \n"))
        );
    }
}
