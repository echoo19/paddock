//! Transcendentals through pure-Rust `libm`. The `std` methods use the platform libm on native
//! builds and can differ from WASM in the last bit, so `clippy.toml` bans them. `sqrt`, `abs`,
//! `floor`, `round`, `min`, `max`, and arithmetic are exact IEEE and fine to use directly.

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

#[inline]
pub fn hypot(x: f64, y: f64) -> f64 {
    (x * x + y * y).sqrt()
}

/// NaN maps to `lo`, so a NaN never leaks through a clamp.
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

/// To `(-pi, pi]`.
pub fn wrap_angle(a: f64) -> f64 {
    if !a.is_finite() {
        return 0.0;
    }
    let two_pi = 2.0 * PI;
    let mut w = a - two_pi * ((a + PI) / two_pi).floor();
    if w <= -PI {
        w += two_pi;
    }
    if w > PI {
        w -= two_pi;
    }
    w
}

/// Half away from zero. For published JSON values.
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

/// Saturating. NaN maps to 0.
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
