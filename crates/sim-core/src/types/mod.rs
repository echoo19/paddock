//! Serde types that mirror `schemas/*.schema.json` one to one.
//!
//! Conventions:
//! - Every object in the schemas has `additionalProperties: false`, so every struct here
//!   uses `deny_unknown_fields`.
//! - Optional schema properties are `Option<T>` and are omitted when `None`.
//! - Enum variants serialize to the exact schema strings.
//! - Schema `integer` maps to a Rust integer type, schema `number` to `f64`.
//! - Fixed-length arrays (`minItems == maxItems`) are Rust arrays and serialize as JSON arrays.
//!
//! Serde enforces shape: required fields, types, enums, constants, unknown fields, and fixed
//! array lengths. Numeric ranges, string patterns, and variable array lengths are rules for
//! `validate_design` and the request checks, not for deserialization.
//!
//! Plain serde derives are looser than the schemas in three ways, and these types close them:
//! a struct also deserializes from a positional JSON array, a unit enum also deserializes from
//! `{"variant": null}`, and an optional field also accepts an explicit `null`. Structs and
//! enums therefore derive with `#[serde(remote = "Self")]` and get their trait impls from
//! [`json_object!`] (objects only) and [`json_string_enum!`] (strings only), and optional
//! fields use `deserialize_with = "non_null"`.

use serde::{Deserialize, Deserializer, Serialize};

/// Implements `Serialize` and `Deserialize` for structs declared with
/// `#[derive(Serialize, Deserialize)] #[serde(remote = "Self")]`, accepting only a JSON object.
/// Use `Name<T>` for a struct with one type parameter.
macro_rules! json_object {
    ($($ty:ident $(<$param:ident>)?),* $(,)?) => {$(
        impl$(<$param: ::serde::Serialize>)? ::serde::Serialize for $ty$(<$param>)? {
            fn serialize<S: ::serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                $ty::serialize(self, serializer)
            }
        }

        impl<'de $(, $param: ::serde::Deserialize<'de>)?> ::serde::Deserialize<'de>
            for $ty$(<$param>)?
        {
            fn deserialize<D: ::serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                struct ObjectVisitor$(<$param>(::std::marker::PhantomData<$param>))?;

                impl<'de $(, $param: ::serde::Deserialize<'de>)?> ::serde::de::Visitor<'de>
                    for ObjectVisitor$(<$param>)?
                {
                    type Value = $ty$(<$param>)?;

                    fn expecting(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
                        f.write_str(concat!("a JSON object (", stringify!($ty), ")"))
                    }

                    fn visit_map<A: ::serde::de::MapAccess<'de>>(
                        self,
                        map: A,
                    ) -> Result<Self::Value, A::Error> {
                        $ty::deserialize(::serde::de::value::MapAccessDeserializer::new(map))
                    }
                }

                deserializer.deserialize_map(ObjectVisitor$((::std::marker::PhantomData::<$param>))?)
            }
        }
    )*};
}

/// Implements `Serialize` and `Deserialize` for unit enums declared with
/// `#[derive(Serialize, Deserialize)] #[serde(remote = "Self")]`, accepting only a JSON string.
macro_rules! json_string_enum {
    ($($ty:ident),* $(,)?) => {$(
        impl ::serde::Serialize for $ty {
            fn serialize<S: ::serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                $ty::serialize(self, serializer)
            }
        }

        impl<'de> ::serde::Deserialize<'de> for $ty {
            fn deserialize<D: ::serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                struct StringVisitor;

                impl<'de> ::serde::de::Visitor<'de> for StringVisitor {
                    type Value = $ty;

                    fn expecting(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
                        f.write_str(concat!("a string (", stringify!($ty), ")"))
                    }

                    fn visit_str<E: ::serde::de::Error>(self, value: &str) -> Result<$ty, E> {
                        $ty::deserialize(::serde::de::IntoDeserializer::<E>::into_deserializer(value))
                    }
                }

                deserializer.deserialize_str(StringVisitor)
            }
        }
    )*};
}

/// `deserialize_with` for optional fields: absent means `None` (via `#[serde(default)]`), and an
/// explicit `null` is rejected like any other wrong type, as the schemas require.
fn non_null<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

/// `deserialize_with` for optional fields kept as raw JSON whose schema is an object: like
/// [`non_null`], so absent is `None` and the value is kept as received, but `null` is rejected
/// rather than read as `Some(Value::Null)`.
fn non_null_value<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<serde_json::Value>, D::Error> {
    match serde_json::Value::deserialize(deserializer)? {
        serde_json::Value::Null => Err(serde::de::Error::custom(
            "invalid type: null, expected a JSON object",
        )),
        value => Ok(Some(value)),
    }
}

/// `deserialize_with` for schema `integer` fields: accepts a JSON integer, or a number with no
/// fractional part such as `3.0` (the same value in JSON Schema), if it fits the target type.
/// Fractions and out-of-range values are rejected.
fn integral<'de, D: Deserializer<'de>, T: TryFrom<u64>>(deserializer: D) -> Result<T, D::Error> {
    struct IntegralVisitor;

    impl serde::de::Visitor<'_> for IntegralVisitor {
        type Value = u64;

        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("a non-negative integer")
        }

        fn visit_u64<E: serde::de::Error>(self, v: u64) -> Result<u64, E> {
            Ok(v)
        }

        fn visit_i64<E: serde::de::Error>(self, v: i64) -> Result<u64, E> {
            u64::try_from(v).map_err(|_| E::invalid_value(serde::de::Unexpected::Signed(v), &self))
        }

        fn visit_f64<E: serde::de::Error>(self, v: f64) -> Result<u64, E> {
            // 2^64 is exactly representable; anything below it with no fraction converts exactly.
            if v.is_finite() && v.fract() == 0.0 && (0.0..18_446_744_073_709_551_616.0).contains(&v)
            {
                Ok(v as u64)
            } else {
                Err(E::invalid_value(serde::de::Unexpected::Float(v), &self))
            }
        }
    }

    let value = deserializer.deserialize_any(IntegralVisitor)?;
    T::try_from(value).map_err(|_| {
        serde::de::Error::invalid_value(
            serde::de::Unexpected::Unsigned(value),
            &"an integer in range for this field",
        )
    })
}

/// [`integral`] for an optional field (absent means `None`; `null` is rejected).
fn integral_opt<'de, D: Deserializer<'de>, T: TryFrom<u64>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    integral(deserializer).map(Some)
}

mod design;
mod entry;
mod envelope;
mod instinct;
mod race_result;
mod replay;
mod requests;
mod ruleset;
mod telemetry;
mod track;
mod track_geometry;
mod validation;

pub use design::*;
pub use entry::*;
pub use envelope::*;
pub use instinct::*;
pub use race_result::*;
pub use replay::*;
pub use requests::*;
pub use ruleset::*;
pub use telemetry::*;
pub use track::*;
pub use track_geometry::*;
pub use validation::*;

/// An `[x, y]` point in meters. x is right, y is down (screen coordinates).
pub type Point = [f64; 2];

/// Outcome of a run for one car.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    Finished,
    Dnf,
}

json_string_enum!(RunStatus);
