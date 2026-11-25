//! Per-car incidents in a race: the same kinds and episode rules as a time trial (lockup,
//! wheelspin, off track, missed gate, spin, stall, track limits), plus a note on each off-track,
//! spin, or track-limits incident that began soon after contact, naming the other car.

use crate::math::round_to;
use crate::time_trial::{Episode, STALL_SPEED_MS, STALL_TIME_S, wheel_list};
use crate::vehicle::StepOutput;
use crate::{Incident, IncidentType};

/// An off-track, spin, or track-limits incident this soon after contact is noted as following
/// it, s.
pub const AFTER_CONTACT_S: f64 = 3.0;

/// One car's incidents.
#[derive(Debug, Clone)]
pub(crate) struct CarIncidents {
    car_id: String,
    length: f64,
    pub(crate) list: Vec<Incident>,
    lockup: Episode,
    lockup_wheels: [bool; 4],
    wheelspin: Episode,
    spin_wheels: [bool; 4],
    off_track: Episode,
    off_wheels: usize,
    /// The contact note of the open off-track incident, fixed when it started.
    off_note: Option<String>,
    missed_gate: Option<(u32, usize)>,
    stall_since: Option<f64>,
    stall_reported: bool,
    /// The last contact: time and the other car's id.
    pub(crate) last_contact: Option<(f64, String)>,
}

impl CarIncidents {
    pub(crate) fn new(car_id: &str, length: f64) -> Self {
        CarIncidents {
            car_id: car_id.to_owned(),
            length,
            list: Vec::new(),
            lockup: Episode::default(),
            lockup_wheels: [false; 4],
            wheelspin: Episode::default(),
            spin_wheels: [false; 4],
            off_track: Episode::default(),
            off_wheels: 0,
            off_note: None,
            missed_gate: None,
            stall_since: None,
            stall_reported: false,
            last_contact: None,
        }
    }

    /// The 1-based lap in progress at timing progress `p` (the run from the grid is lap 1).
    pub(crate) fn lap_at(&self, p: f64) -> u32 {
        let lap = (p / self.length).floor() + 1.0;
        if lap < 1.0 { 1 } else { lap as u32 }
    }

    /// Distance into the lap at timing progress `p`, m.
    pub(crate) fn s_at(&self, p: f64) -> f64 {
        (p - (p / self.length).floor() * self.length).max(0.0)
    }

    /// The note for an incident starting at `t`: the last contact at or before `t`, if it was
    /// within [`AFTER_CONTACT_S`].
    fn contact_note(&self, t: f64) -> Option<String> {
        self.last_contact
            .as_ref()
            .filter(|(at, _)| (0.0..=AFTER_CONTACT_S).contains(&(t - at)))
            .map(|(at, other)| format!("after contact with {other} at {at:.2} s"))
    }

    fn push(
        &mut self,
        t: f64,
        lap: u32,
        s: f64,
        kind: IncidentType,
        detail: Option<String>,
    ) -> usize {
        self.list.push(Incident {
            t_s: round_to(t, 3),
            lap,
            s_m: round_to(s.max(0.0), 2),
            kind,
            car_id: Some(self.car_id.clone()),
            other_car_id: None,
            detail,
        });
        self.list.len() - 1
    }

    fn at_progress(&mut self, t: f64, p: f64, kind: IncidentType, detail: Option<String>) -> usize {
        let (lap, s) = (self.lap_at(p), self.s_at(p));
        self.push(t, lap, s, kind, detail)
    }

    fn set_detail(&mut self, index: Option<usize>, detail: String) {
        if let Some(incident) = index.and_then(|i| self.list.get_mut(i)) {
            incident.detail = Some(detail);
        }
    }

    /// A track-limits excursion that started at `t` at gate distance `gate_s` on `lap`.
    pub(crate) fn track_limits(&mut self, t: f64, lap: u32, gate_s: f64, penalty_s: f64) {
        let mut detail = format!(
            "all four wheels beyond the track edge at {gate_s:.1} m: a {penalty_s:.1} s penalty \
             when the excursion ends, and lap {lap} cannot be the best lap"
        );
        if let Some(note) = self.contact_note(t) {
            detail = format!("{detail}; {note}");
        }
        self.push(t, lap, gate_s, IncidentType::TrackLimits, Some(detail));
    }

    /// Accounts for one step ending at `t` with timing progress `p`.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn after_step(
        &mut self,
        out: &StepOutput,
        t: f64,
        p: f64,
        speed: f64,
        cg_off_track: bool,
        missed: Option<(usize, f64)>,
        spun: bool,
    ) {
        if self.lockup.update(out.lockup, t) {
            self.lockup_wheels = [false; 4];
            let index = self.at_progress(t, p, IncidentType::Lockup, None);
            self.lockup.open = Some(index);
        }
        if out.lockup {
            for (seen, wheel) in self.lockup_wheels.iter_mut().zip(&out.wheels) {
                *seen |= wheel.locked;
            }
            let detail = wheel_list(self.lockup_wheels);
            self.set_detail(self.lockup.open, detail);
        }
        if self.wheelspin.update(out.wheelspin, t) {
            self.spin_wheels = [false; 4];
            let index = self.at_progress(t, p, IncidentType::Wheelspin, None);
            self.wheelspin.open = Some(index);
        }
        if out.wheelspin {
            for (seen, wheel) in self.spin_wheels.iter_mut().zip(&out.wheels) {
                *seen |= wheel.spinning;
            }
            let detail = wheel_list(self.spin_wheels);
            self.set_detail(self.wheelspin.open, detail);
        }
        if self.off_track.update(cg_off_track, t) {
            self.off_wheels = 0;
            // Who it followed contact with is decided when it starts.
            self.off_note = self.contact_note(t);
            let index = self.at_progress(t, p, IncidentType::OffTrack, None);
            self.off_track.open = Some(index);
        }
        if cg_off_track {
            let off = out.wheels.iter().filter(|w| !w.on_track).count();
            self.off_wheels = self.off_wheels.max(off);
            let mut detail = format!("{} wheels off the track", self.off_wheels);
            if let Some(note) = &self.off_note {
                detail = format!("{detail}; {note}");
            }
            self.set_detail(self.off_track.open, detail);
        }
        let lap_now = self.lap_at(p);
        if let Some((gate, gate_s)) = missed
            && self.missed_gate != Some((lap_now, gate))
        {
            self.missed_gate = Some((lap_now, gate));
            self.at_progress(
                t,
                p,
                IncidentType::OffTrack,
                Some(format!(
                    "missed timing gate {gate} at {gate_s:.1} m: no timing progress until the car \
                     comes back and crosses it"
                )),
            );
        }
        if spun {
            let note = self.contact_note(t);
            self.at_progress(t, p, IncidentType::Spin, note);
        }
        if speed < STALL_SPEED_MS {
            let since = *self.stall_since.get_or_insert(t);
            if !self.stall_reported && t - since >= STALL_TIME_S {
                self.stall_reported = true;
                self.at_progress(
                    since,
                    p,
                    IncidentType::Stall,
                    Some(format!("below {STALL_SPEED_MS} m/s for {STALL_TIME_S} s")),
                );
            }
        } else {
            self.stall_since = None;
            self.stall_reported = false;
        }
    }
}
