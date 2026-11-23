//! Deterministic math helpers.
//!
//! Every transcendental function in the simulator goes through this module, which calls the
//! pure-Rust `libm` crate. The `f64` methods in `std` (`sin`, `atan2`, `hypot`, ...) call the
//! platform's C library on native targets and may differ in the last bit from the WASM build,
//! so they are banned in this crate by `clippy.toml`. Basic arithmetic, `sqrt`, `abs`,
//! `floor`, `round`, `min`, and `max` are exact IEEE operations and are fine to use directly.

use std::f64::consts::PI;

#[inline]
pub fn sin(x: f64) -> f64 {
    libm::sin(x)
}

#[inline]
pub fn cos(x: f64) -> f64 {
    libm::cos(x)
}

#[inline]
pub fn tan(x: f64) -> f64 {
    libm::tan(x)
}

#[inline]
pub fn atan(x: f64) -> f64 {
    libm::atan(x)
}

#[inline]
pub fn atan2(y: f64, x: f64) -> f64 {
    libm::atan2(y, x)
}

#[inline]
pub fn asin(x: f64) -> f64 {
    libm::asin(x)
}

/// `sqrt(x*x + y*y)` without the platform `hypot`.
#[inline]
pub fn hypot(x: f64, y: f64) -> f64 {
    (x * x + y * y).sqrt()
}

/// `x` clamped to `[lo, hi]`. NaN maps to `lo`, so a NaN can never leak through a clamp.
#[inline]
pub fn clamp(x: f64, lo: f64, hi: f64) -> f64 {
    if x.is_nan() || x < lo {
        lo
    } else if x > hi {
        hi
    } else {
        x
    }
}

/// Wraps an angle to `(-pi, pi]`.
pub fn wrap_angle(a: f64) -> f64 {
    if !a.is_finite() {
        return 0.0;
    }
    let two_pi = 2.0 * PI;
    let mut w = a - two_pi * ((a + PI) / two_pi).floor();
    // Now in [-pi, pi). Move -pi to pi so the interval is (-pi, pi].
    if w <= -PI {
        w += two_pi;
    }
    if w > PI {
        w -= two_pi;
    }
    w
}

/// Rounds to `decimals` decimal places (half away from zero). Used for published JSON values.
pub fn round_to(x: f64, decimals: i32) -> f64 {
    let scale = pow10(decimals);
    let r = (x * scale).round() / scale;
    // Never publish negative zero.
    if r == 0.0 { 0.0 } else { r }
}

fn pow10(decimals: i32) -> f64 {
    let mut scale = 1.0;
    for _ in 0..decimals.max(0) {
        scale *= 10.0;
    }
    scale
}

/// Rounds to the nearest `i32`, saturating at the `i32` range. NaN maps to 0.
pub fn round_i32(x: f64) -> i32 {
    if x.is_nan() {
        return 0;
    }
    let r = x.round();
    if r >= f64::from(i32::MAX) {
        i32::MAX
    } else if r <= f64::from(i32::MIN) {
        i32::MIN
    } else {
        // In range and integral, so the cast is exact.
        r as i32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wrap_angle_range() {
        for k in -20..=20 {
            let a = f64::from(k) * 0.7;
            let w = wrap_angle(a);
            assert!(w > -PI && w <= PI, "{a} -> {w}");
            assert!((sin(w) - sin(a)).abs() < 1e-9);
            assert!((cos(w) - cos(a)).abs() < 1e-9);
        }
        assert_eq!(wrap_angle(PI), PI);
        assert_eq!(wrap_angle(-PI), PI);
        assert_eq!(wrap_angle(f64::NAN), 0.0);
    }

    #[test]
    fn rounding() {
        assert_eq!(round_to(1.23456, 3), 1.235);
        assert_eq!(round_to(-0.0001, 2), 0.0);
        assert!(round_to(-0.0001, 2).is_sign_positive());
        assert_eq!(round_i32(2.5), 3);
        assert_eq!(round_i32(-2.5), -3);
        assert_eq!(round_i32(f64::NAN), 0);
        assert_eq!(round_i32(1e20), i32::MAX);
        assert_eq!(clamp(f64::NAN, -1.0, 1.0), -1.0);
    }
}
