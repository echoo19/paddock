//! Serde types that mirror `schemas/*.schema.json` one to one. Serde checks shape only;
//! ranges and patterns are checked by `validate_design` and the request checks.
//!
//! Plain derives would accept a struct as a JSON array, a unit enum as `{"variant": null}`,
//! and `null` for an optional field. The schemas reject all three, hence `remote = "Self"`
//! with [`json_object!`] / [`json_string_enum!`] and `deserialize_with = "non_null"`.

use serde::{Deserialize, Deserializer, Serialize};

/// Serde impls for a `remote = "Self"` struct that accept only a JSON object.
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

/// Serde impls for a `remote = "Self"` unit enum that accept only a JSON string.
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

/// Optional field: absent is `None` (with `#[serde(default)]`), `null` is rejected.
fn non_null<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

/// [`non_null`] for a field kept as raw JSON, so `null` is not read as `Some(Value::Null)`.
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

/// Schema `integer`: accepts `3` or `3.0` (equal in JSON Schema) if it fits the target type.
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

/// [`integral`] for an optional field.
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
