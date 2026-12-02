//! Instinct driver contract types (SIM_API.md "The instinct driver", `schemas/replay.schema.json`).

use serde::{Deserialize, Serialize};

/// `$defs/command` in `replay.schema.json`. `balanced` holds until the first call.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum Command {
    Push,
    #[default]
    Balanced,
    SaveTires,
    Defend,
}

impl Command {
    /// Contract order.
    pub const ALL: [Command; 4] = [
        Command::Push,
        Command::Balanced,
        Command::SaveTires,
        Command::Defend,
    ];
}

/// Takes effect at the first step starting at or after `t_s`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct RadioCall {
    pub t_s: f64,
    pub command: Command,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum DriverKind {
    #[default]
    Instinct,
}

/// `RaceCar.driver`. `radio` times are strictly increasing and at least 0.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct CarDriver {
    pub kind: DriverKind,
    pub radio: Vec<RadioCall>,
}

impl CarDriver {
    pub fn instinct() -> Self {
        CarDriver {
            kind: DriverKind::Instinct,
            radio: Vec::new(),
        }
    }

    pub fn with_radio(radio: Vec<RadioCall>) -> Self {
        CarDriver {
            kind: DriverKind::Instinct,
            radio,
        }
    }

    /// The error starts with the offending field below `driver`.
    pub fn check(&self) -> Result<(), String> {
        let mut last: Option<f64> = None;
        for (j, call) in self.radio.iter().enumerate() {
            let t = call.t_s;
            if !(t.is_finite() && t >= 0.0) {
                return Err(format!(
                    "radio[{j}].t_s must be a finite number of at least 0, got {t}"
                ));
            }
            if let Some(prev) = last
                && t <= prev
            {
                return Err(format!(
                    "radio[{j}].t_s must be greater than radio[{}].t_s ({prev}): calls are strictly increasing in time, got {t}",
                    j - 1
                ));
            }
            last = Some(t);
        }
        Ok(())
    }
}

/// `run_race` with `stop_at_s`: `{ "status": RaceStatus }`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct RaceStatusResponse {
    pub status: RaceStatus,
}

/// Cars in grid order.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct RaceStatus {
    /// Start of the first step not run, s, or the end of the run if the race ended first.
    pub t_s: f64,
    pub cars: Vec<RaceStatusCar>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct RaceStatusCar {
    pub car_id: String,
    pub position: u32,
    pub lap: u32,
    /// Laps times length plus distance into the lap, m.
    pub progress_m: f64,
    /// To the car ahead, s; null for the leader or while undefined.
    pub gap_ahead_s: Option<f64>,
    /// To the car behind, s; null for the last car or while undefined.
    pub gap_behind_s: Option<f64>,
    pub last_lap_s: Option<f64>,
    pub best_lap_s: Option<f64>,
    pub tire_wear_pct: AxleWear,
    pub finished: bool,
    pub retired: bool,
    pub incidents: StatusIncidents,
    /// Instinct car only.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub command: Option<Command>,
}

/// Mean of each axle's two tires, 0-100.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct AxleWear {
    pub front: f64,
    pub rear: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct StatusIncidents {
    pub contact: u32,
    pub spin: u32,
    pub off_track: u32,
    pub penalty: u32,
}

/// `Replay.instinct`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ReplayInstinct {
    pub car: u32,
    pub layer_size: u32,
    /// `balanced` at 0, then each change at the step it took effect.
    pub commands: Vec<RadioCall>,
    /// Per frame: `layer_size` hidden units, then steer, throttle, brake, each in -127..=127.
    pub trace: Vec<i8>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum RaceOutput {
    Result(Box<super::RaceResponse>),
    Status(RaceStatusResponse),
}

impl RaceOutput {
    pub fn into_response(self) -> Option<super::RaceResponse> {
        match self {
            RaceOutput::Result(r) => Some(*r),
            RaceOutput::Status(_) => None,
        }
    }

    pub fn into_status(self) -> Option<RaceStatus> {
        match self {
            RaceOutput::Result(_) => None,
            RaceOutput::Status(s) => Some(s.status),
        }
    }
}

impl Serialize for RaceOutput {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            RaceOutput::Result(r) => r.serialize(serializer),
            RaceOutput::Status(s) => s.serialize(serializer),
        }
    }
}

impl<'de> Deserialize<'de> for RaceOutput {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = serde_json::Value::deserialize(deserializer)?;
        let status = value.get("status").is_some();
        if status {
            serde_json::from_value(value)
                .map(RaceOutput::Status)
                .map_err(serde::de::Error::custom)
        } else {
            serde_json::from_value(value)
                .map(|r| RaceOutput::Result(Box::new(r)))
                .map_err(serde::de::Error::custom)
        }
    }
}

json_object!(
    RadioCall,
    CarDriver,
    RaceStatusResponse,
    RaceStatus,
    RaceStatusCar,
    AxleWear,
    StatusIncidents,
    ReplayInstinct,
);
json_string_enum!(Command, DriverKind);
