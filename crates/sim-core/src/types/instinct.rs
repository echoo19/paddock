//! The instinct driver's contract types (SIM_API.md "The instinct driver"): the radio, the
//! `driver` block of a race car, the race status returned with `stop_at_s`, and the replay's
//! `instinct` block (`schemas/replay.schema.json`).

use serde::{Deserialize, Serialize};

/// A radio command to the instinct driver, `$defs/command` in `replay.schema.json`.
/// `balanced` is in force from the start of a race until the first call.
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
    /// Every command, in the contract's order.
    pub const ALL: [Command; 4] = [
        Command::Push,
        Command::Balanced,
        Command::SaveTires,
        Command::Defend,
    ];
}

/// One radio call: `command` takes effect at the first step whose start time is at or after
/// `t_s`. In the replay's `instinct.commands` the same shape gives the command in force from
/// `t_s` on.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct RadioCall {
    pub t_s: f64,
    pub command: Command,
}

/// The only driver kind a race car can name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum DriverKind {
    #[default]
    Instinct,
}

/// `RaceCar.driver` (SIM_API.md `InstinctDriver`): the car is driven by the instinct network,
/// with the radio log `radio` (`t_s` strictly increasing, at least 0).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct CarDriver {
    pub kind: DriverKind,
    pub radio: Vec<RadioCall>,
}

impl CarDriver {
    /// The instinct with no radio: the network alone.
    pub fn instinct() -> Self {
        CarDriver {
            kind: DriverKind::Instinct,
            radio: Vec::new(),
        }
    }

    /// The instinct with a radio log.
    pub fn with_radio(radio: Vec<RadioCall>) -> Self {
        CarDriver {
            kind: DriverKind::Instinct,
            radio,
        }
    }

    /// Finiteness and order of the radio log. The error starts with the offending field
    /// below `driver`.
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

/// What `run_race` returns with `stop_at_s`: `{ "status": RaceStatus }`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct RaceStatusResponse {
    pub status: RaceStatus,
}

/// The race at a moment, for every car in grid order.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct RaceStatus {
    /// The start time of the first step not run, s: the first step at or after `stop_at_s`,
    /// or the end of the run if the race was over before then.
    pub t_s: f64,
    pub cars: Vec<RaceStatusCar>,
}

/// One car in a [`RaceStatus`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct RaceStatusCar {
    pub car_id: String,
    /// 1-based, by progress.
    pub position: u32,
    /// Laps completed.
    pub lap: u32,
    /// Timing progress: laps times length plus distance into the lap, m.
    pub progress_m: f64,
    /// To the car one place ahead, s; null for the leader (and while undefined).
    pub gap_ahead_s: Option<f64>,
    /// To the car one place behind, s; null for the last car (and while undefined).
    pub gap_behind_s: Option<f64>,
    pub last_lap_s: Option<f64>,
    pub best_lap_s: Option<f64>,
    pub tire_wear_pct: AxleWear,
    pub finished: bool,
    pub retired: bool,
    pub incidents: StatusIncidents,
    /// The command in force: the instinct car only.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub command: Option<Command>,
}

/// Tire wear by axle, 0-100: the mean of the axle's two tires.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct AxleWear {
    pub front: f64,
    pub rear: f64,
}

/// A car's incidents so far, by kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct StatusIncidents {
    pub contact: u32,
    pub spin: u32,
    pub off_track: u32,
    pub penalty: u32,
}

/// `Replay.instinct`: the instinct car's network trace.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ReplayInstinct {
    /// Index of the instinct car in `cars`.
    pub car: u32,
    /// Units in the network's last hidden layer.
    pub layer_size: u32,
    /// The command in force from each `t_s` on, in time order: `balanced` at 0, then each
    /// change at the step it took effect.
    pub commands: Vec<RadioCall>,
    /// One sample per frame: `layer_size` hidden units, then steer, throttle, brake, each in
    /// -127..=127. Length `frame_count * (layer_size + 3)`.
    pub trace: Vec<i8>,
}

/// Value returned by `run_race`: a result (and replay), or with `stop_at_s` a status.
#[derive(Debug, Clone, PartialEq)]
pub enum RaceOutput {
    Result(Box<super::RaceResponse>),
    Status(RaceStatusResponse),
}

impl RaceOutput {
    /// The result, when the race was run to the end.
    pub fn into_response(self) -> Option<super::RaceResponse> {
        match self {
            RaceOutput::Result(r) => Some(*r),
            RaceOutput::Status(_) => None,
        }
    }

    /// The status, when the race was stopped early.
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
