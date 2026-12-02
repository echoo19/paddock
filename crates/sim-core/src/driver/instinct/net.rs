//! The network as data: shape, weights, evaluation, and the `gt3-instinct-1`/`-2` weights files.
//! Softsign hidden layers and a linear output in f64. Each unit sums its bias first, then
//! `weight * input` in input order, so every build computes the same bits.
//!
//! Weights file: format line, header lines (`-2` only), optional `#` lines, then one parameter
//! per line, layer by layer, row-major weights then biases, in shortest round-trip form.

use super::{HIDDEN_1, LAYER_SIZE};

pub const INPUTS: usize = 78;
/// Steer, throttle, brake.
pub const OUTPUTS: usize = 3;
pub const MIN_WIDTH: usize = 4;
pub const MAX_WIDTH: usize = 64;
pub const MAX_HIDDEN_LAYERS: usize = 2;
pub const MAX_PARAMETERS: usize = 10_000;

pub const FORMAT_1: &str = "gt3-instinct-1";
pub const FORMAT_2: &str = "gt3-instinct-2";

/// `x / (1 + |x|)`. No transcendental function, so native and WASM agree.
#[inline]
pub fn softsign(x: f64) -> f64 {
    x / (1.0 + x.abs())
}

/// Mirrors `inputs` in `schemas/lab-train-config.schema.json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum InputGroup {
    CarDynamics,
    Line,
    Profile,
    Landmarks,
    /// Two cars ahead, one behind.
    Cars,
    Tires,
}

impl InputGroup {
    /// Schema order, which is also the order weights files list them in.
    pub const ALL: [InputGroup; 6] = [
        InputGroup::CarDynamics,
        InputGroup::Line,
        InputGroup::Profile,
        InputGroup::Landmarks,
        InputGroup::Cars,
        InputGroup::Tires,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            InputGroup::CarDynamics => "car_dynamics",
            InputGroup::Line => "line",
            InputGroup::Profile => "profile",
            InputGroup::Landmarks => "landmarks",
            InputGroup::Cars => "cars",
            InputGroup::Tires => "tires",
        }
    }

    pub fn parse(name: &str) -> Option<InputGroup> {
        InputGroup::ALL.into_iter().find(|g| g.as_str() == name)
    }

    fn bit(self) -> u8 {
        1 << (self as u8)
    }
}

/// `None` for features every network reads: speed (0) and the command one-hot (47 to 50).
pub const fn feature_group(i: usize) -> Option<InputGroup> {
    match i {
        0 | 47..=50 => None,
        1..=4 | 21..=34 => Some(InputGroup::CarDynamics),
        5..=12 => Some(InputGroup::Line),
        13..=20 => Some(InputGroup::Profile),
        35..=44 => Some(InputGroup::Landmarks),
        45..=46 => Some(InputGroup::Tires),
        _ => Some(InputGroup::Cars),
    }
}

pub fn parameter_count(inputs: usize, hidden: &[usize]) -> usize {
    let mut n = 0;
    let mut fan_in = inputs;
    for &w in hidden.iter().chain(&[OUTPUTS]) {
        n += fan_in * w + w;
        fan_in = w;
    }
    n
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Shape {
    groups: u8,
    hidden: Vec<usize>,
}

impl Shape {
    pub fn committed() -> Shape {
        Shape {
            groups: InputGroup::ALL.iter().fold(0, |m, g| m | g.bit()),
            hidden: vec![HIDDEN_1, LAYER_SIZE],
        }
    }

    /// Groups may come in any order but at most once each.
    pub fn new(groups: &[InputGroup], hidden: &[usize]) -> Result<Shape, ShapeError> {
        let mut mask = 0u8;
        for g in groups {
            if mask & g.bit() != 0 {
                return Err(ShapeError::Group(format!(
                    "the input group {} is named twice",
                    g.as_str()
                )));
            }
            mask |= g.bit();
        }
        if hidden.is_empty() || hidden.len() > MAX_HIDDEN_LAYERS {
            return Err(ShapeError::Layers(format!(
                "a network has one or two hidden layers, not {}",
                hidden.len()
            )));
        }
        for (k, &w) in hidden.iter().enumerate() {
            if !(MIN_WIDTH..=MAX_WIDTH).contains(&w) {
                return Err(ShapeError::Width(
                    k,
                    format!(
                        "hidden layer {} has {w} units; each has {MIN_WIDTH} to {MAX_WIDTH}",
                        k + 1
                    ),
                ));
            }
        }
        let shape = Shape {
            groups: mask,
            hidden: hidden.to_vec(),
        };
        check_parameters(shape.parameters())?;
        Ok(shape)
    }

    /// In schema order.
    pub fn groups(&self) -> Vec<InputGroup> {
        InputGroup::ALL
            .into_iter()
            .filter(|g| self.reads(*g))
            .collect()
    }

    pub fn reads(&self, g: InputGroup) -> bool {
        self.groups & g.bit() != 0
    }

    pub fn hidden(&self) -> &[usize] {
        &self.hidden
    }

    pub fn last_width(&self) -> usize {
        self.hidden.last().copied().unwrap_or(0)
    }

    pub fn features(&self) -> Vec<usize> {
        (0..INPUTS)
            .filter(|&i| feature_group(i).is_none_or(|g| self.reads(g)))
            .collect()
    }

    pub fn inputs(&self) -> usize {
        self.features().len()
    }

    pub fn parameters(&self) -> usize {
        parameter_count(self.inputs(), &self.hidden)
    }

    fn header(&self) -> String {
        let mut out = String::from("inputs");
        for g in self.groups() {
            out.push(' ');
            out.push_str(g.as_str());
        }
        out.push_str("\nhidden");
        for w in &self.hidden {
            out.push_str(&format!(" {w}"));
        }
        out.push('\n');
        out
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShapeError {
    Group(String),
    Layers(String),
    /// Layer index is 0-based.
    Width(usize, String),
    Parameters(String),
}

impl ShapeError {
    pub fn message(&self) -> &str {
        match self {
            ShapeError::Group(m)
            | ShapeError::Layers(m)
            | ShapeError::Width(_, m)
            | ShapeError::Parameters(m) => m,
        }
    }
}

/// Cannot bind under the width limits: the largest legal network has 9,411 parameters.
pub fn check_parameters(n: usize) -> Result<(), ShapeError> {
    if n > MAX_PARAMETERS {
        Err(ShapeError::Parameters(format!(
            "the network has {n} parameters; at most {MAX_PARAMETERS}"
        )))
    } else {
        Ok(())
    }
}

/// `w[j * inputs + i]` is the weight from input `i` to unit `j`.
#[derive(Debug, Clone, PartialEq)]
pub struct Layer {
    pub inputs: usize,
    pub units: usize,
    pub w: Vec<f64>,
    pub b: Vec<f64>,
}

impl Layer {
    fn zeros(inputs: usize, units: usize) -> Layer {
        Layer {
            inputs,
            units,
            w: vec![0.0; inputs * units],
            b: vec![0.0; units],
        }
    }

    /// Bias first, then each weight times its input, in order.
    #[inline]
    fn unit(&self, j: usize, x: &[f64]) -> f64 {
        let row = self
            .w
            .get(j * self.inputs..(j + 1) * self.inputs)
            .unwrap_or(&[]);
        let mut z = self.b.get(j).copied().unwrap_or(0.0);
        for (w, xi) in row.iter().zip(x) {
            z += w * xi;
        }
        z
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Net {
    shape: Shape,
    read: Vec<usize>,
    layers: Vec<Layer>,
    /// Evaluated by the fixed-size path.
    committed: bool,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Activations {
    /// Unused when the network reads every feature.
    input: Vec<f64>,
    pub hidden: Vec<Vec<f64>>,
    pub y: [f64; OUTPUTS],
}

impl Activations {
    pub fn for_net(net: &Net) -> Activations {
        Activations {
            input: Vec::with_capacity(net.read.len()),
            hidden: net.shape.hidden.iter().map(|&w| vec![0.0; w]).collect(),
            y: [0.0; OUTPUTS],
        }
    }

    pub fn last_hidden(&self) -> &[f64] {
        self.hidden.last().map_or(&[], Vec::as_slice)
    }
}

impl Net {
    pub fn zeros(shape: &Shape) -> Net {
        let read = shape.features();
        let mut layers = Vec::new();
        let mut fan_in = read.len();
        for &w in shape.hidden.iter().chain(&[OUTPUTS]) {
            layers.push(Layer::zeros(fan_in, w));
            fan_in = w;
        }
        Net {
            committed: *shape == Shape::committed(),
            shape: shape.clone(),
            read,
            layers,
        }
    }

    pub fn shape(&self) -> &Shape {
        &self.shape
    }

    pub fn features(&self) -> &[usize] {
        &self.read
    }

    /// Hidden layers, then the output layer.
    pub fn layers(&self) -> &[Layer] {
        &self.layers
    }

    /// Callers must not change the layer sizes.
    pub fn layers_mut(&mut self) -> &mut [Layer] {
        &mut self.layers
    }

    /// File order: each layer's weights, then its biases.
    pub fn params(&self) -> impl Iterator<Item = &f64> {
        self.layers.iter().flat_map(|l| l.w.iter().chain(&l.b))
    }

    pub fn params_mut(&mut self) -> impl Iterator<Item = &mut f64> {
        self.layers
            .iter_mut()
            .flat_map(|l| l.w.iter_mut().chain(l.b.iter_mut()))
    }

    pub fn len(&self) -> usize {
        self.layers.iter().map(|l| l.w.len() + l.b.len()).sum()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn forward(&self, x: &[f64; INPUTS], act: &mut Activations) {
        if !(self.committed && self.forward_committed(x, act)) {
            self.forward_general(x, act);
        }
    }

    /// Fixed-size path for the committed shape: the same sums in the same order as
    /// [`Net::forward_general`]. Returns false, writing nothing, for any other shape.
    fn forward_committed(&self, x: &[f64; INPUTS], act: &mut Activations) -> bool {
        let [l1, l2, l3] = self.layers.as_slice() else {
            return false;
        };
        let [h1, h2] = act.hidden.as_mut_slice() else {
            return false;
        };
        let (Ok(h1), Ok(h2)) = (
            <&mut [f64; HIDDEN_1]>::try_from(h1.as_mut_slice()),
            <&mut [f64; LAYER_SIZE]>::try_from(h2.as_mut_slice()),
        ) else {
            return false;
        };
        let (Some(w1), Some(w2), Some(w3)) = (
            l1.w.as_chunks::<INPUTS>().0.get(..HIDDEN_1),
            l2.w.as_chunks::<HIDDEN_1>().0.get(..LAYER_SIZE),
            l3.w.as_chunks::<LAYER_SIZE>().0.get(..OUTPUTS),
        ) else {
            return false;
        };
        for ((h, row), b) in h1.iter_mut().zip(w1).zip(&l1.b) {
            let mut z = *b;
            for (w, xi) in row.iter().zip(x) {
                z += w * xi;
            }
            *h = softsign(z);
        }
        for ((h, row), b) in h2.iter_mut().zip(w2).zip(&l2.b) {
            let mut z = *b;
            for (w, hi) in row.iter().zip(h1.iter()) {
                z += w * hi;
            }
            *h = softsign(z);
        }
        for ((y, row), b) in act.y.iter_mut().zip(w3).zip(&l3.b) {
            let mut z = *b;
            for (w, hi) in row.iter().zip(h2.iter()) {
                z += w * hi;
            }
            *y = z;
        }
        true
    }

    pub(crate) fn forward_general(&self, x: &[f64; INPUTS], act: &mut Activations) {
        let Activations { input, hidden, y } = act;
        let all = self.read.len() == INPUTS;
        if !all {
            input.clear();
            input.extend(self.read.iter().map(|&i| x.get(i).copied().unwrap_or(0.0)));
        }
        let first: &[f64] = if all { x } else { input };
        let last = self.layers.len().saturating_sub(1);
        let n_hidden = hidden.len();
        for (l, layer) in self.layers.iter().enumerate() {
            let (done, rest) = hidden.split_at_mut(l.min(n_hidden));
            let src: &[f64] = if l == 0 {
                first
            } else {
                done.last().map_or(&[], Vec::as_slice)
            };
            if l < last {
                if let Some(dst) = rest.first_mut() {
                    for (j, h) in dst.iter_mut().enumerate().take(layer.units) {
                        *h = softsign(layer.unit(j, src));
                    }
                }
            } else {
                for (j, out) in y.iter_mut().enumerate().take(layer.units) {
                    *out = layer.unit(j, src);
                }
            }
        }
    }

    /// `comments` become `#` lines after the header.
    pub fn to_text(&self, comments: &[String]) -> String {
        let mut out = String::with_capacity(self.len() * 24 + 256);
        out.push_str(FORMAT_2);
        out.push('\n');
        out.push_str(&self.shape.header());
        self.write_body(comments, &mut out);
        out
    }

    /// Committed shape only.
    pub fn to_text_v1(&self, comments: &[String]) -> Option<String> {
        if self.shape != Shape::committed() {
            return None;
        }
        let mut out = String::with_capacity(self.len() * 24 + 256);
        out.push_str(FORMAT_1);
        out.push('\n');
        out.push_str(&format!("{INPUTS} {HIDDEN_1} {LAYER_SIZE} {OUTPUTS}\n"));
        self.write_body(comments, &mut out);
        Some(out)
    }

    fn write_body(&self, comments: &[String], out: &mut String) {
        for c in comments {
            out.push_str("# ");
            out.push_str(c);
            out.push('\n');
        }
        for p in self.params() {
            // -0.0 equals 0.0 by value but not by bits.
            let p = if *p == 0.0 { 0.0 } else { *p };
            out.push_str(&format!("{p:?}\n"));
        }
    }

    /// A `gt3-instinct-2` network sent in a request (SIM_API.md `InstinctDriver.network`).
    pub fn parse_given(text: &str) -> Result<Net, String> {
        let first = text.lines().map(str::trim).find(|l| !l.is_empty());
        if first != Some(FORMAT_2) {
            return Err(format!(
                "a network is given in the format {FORMAT_2}: its first line is \"{FORMAT_2}\""
            ));
        }
        Net::parse(text)
    }

    pub fn parse(text: &str) -> Result<Net, String> {
        let mut lines = text.lines().map(str::trim).filter(|l| !l.is_empty());
        let shape = match lines.next() {
            Some(FORMAT_1) => {
                let sizes = format!("{INPUTS} {HIDDEN_1} {LAYER_SIZE} {OUTPUTS}");
                if lines.next() != Some(sizes.as_str()) {
                    return Err(format!(
                        "a {FORMAT_1} file has the layer sizes line \"{sizes}\""
                    ));
                }
                Shape::committed()
            }
            Some(FORMAT_2) => parse_header(lines.next(), lines.next())?,
            Some(other) => {
                return Err(format!(
                    "the first line is \"{}\", not the format {FORMAT_2}",
                    other.chars().take(40).collect::<String>()
                ));
            }
            None => return Err("the weights file is empty".to_string()),
        };
        let mut net = Net::zeros(&shape);
        let expected = net.len();
        let mut values = lines.filter(|l| !l.starts_with('#'));
        for (k, p) in net.params_mut().enumerate() {
            let line = values.next().ok_or_else(|| {
                format!("too few parameters: {k} of the {expected} this shape has")
            })?;
            let v: f64 = line
                .parse()
                .map_err(|_| format!("parameter {} is not a number: \"{line}\"", k + 1))?;
            if !v.is_finite() {
                return Err(format!("parameter {} is not finite", k + 1));
            }
            *p = v;
        }
        if values.next().is_some() {
            return Err(format!("too many parameters: this shape has {expected}"));
        }
        Ok(net)
    }
}

fn parse_header(inputs: Option<&str>, hidden: Option<&str>) -> Result<Shape, String> {
    let mut words = inputs.unwrap_or("").split_whitespace();
    if words.next() != Some("inputs") {
        return Err("the second line names the input groups: \"inputs\" and the groups".into());
    }
    let mut groups = Vec::new();
    for w in words {
        let g = InputGroup::parse(w).ok_or_else(|| {
            format!(
                "unknown input group \"{}\" (the groups are {})",
                w.chars().take(40).collect::<String>(),
                InputGroup::ALL.map(InputGroup::as_str).join(", ")
            )
        })?;
        if groups.last().is_some_and(|last| *last >= g) {
            return Err(format!(
                "the input groups are named once each, in the order {}",
                InputGroup::ALL.map(InputGroup::as_str).join(", ")
            ));
        }
        groups.push(g);
    }
    let mut words = hidden.unwrap_or("").split_whitespace();
    if words.next() != Some("hidden") {
        return Err(
            "the third line gives the hidden widths: \"hidden\" and one or two numbers".into(),
        );
    }
    let mut widths = Vec::new();
    for w in words {
        let n: usize = w.parse().map_err(|_| {
            format!(
                "hidden width \"{}\" is not a whole number",
                w.chars().take(20).collect::<String>()
            )
        })?;
        widths.push(n);
    }
    Shape::new(&groups, &widths).map_err(|e| e.message().to_string())
}
