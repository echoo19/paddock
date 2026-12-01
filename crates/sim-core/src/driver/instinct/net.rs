//! The network as data: its shape (the input groups it reads and its hidden layers), its
//! weights, its evaluation, and its weights files (`gt3-instinct-1` and `gt3-instinct-2`).
//!
//! **Inputs.** [`features`](super::features) writes all [`INPUTS`] features every step. Each
//! feature belongs to one input group ([`InputGroup`], the schema's enum) or to the part every
//! network reads (the car's own speed and the command in force, one-hot). A network reads the
//! features of the always-read part and of its groups, in the order of the feature list
//! ([`feature_group`]); with every group that is the whole list, so the committed network reads
//! exactly what it read before groups existed and evaluates to the same bits.
//!
//! **Layers.** One or two hidden layers of [`MIN_WIDTH`] to [`MAX_WIDTH`] units with the
//! softsign activation, then a linear output layer of [`OUTPUTS`] units, all in f64. Each unit's
//! sum starts from its bias and adds `weight * input` in input order.
//!
//! **Weights files.** `gt3-instinct-2`: the format line, `inputs` and the groups read (in the
//! enum's order), `hidden` and the widths, optional `#` comment lines, then every parameter on
//! its own line, layer by layer, the weights (row-major, one row per unit) then the biases, each
//! in the shortest decimal form that reads back to the same bits. `gt3-instinct-1` is the
//! committed shape only: the format line, `78 64 32 3`, comments, the same parameters.

use super::{HIDDEN_1, LAYER_SIZE};

/// Features written every step; the inputs of a network that reads every group.
pub const INPUTS: usize = 78;
/// Outputs: steer, throttle, brake.
pub const OUTPUTS: usize = 3;
/// Fewest and most units in a hidden layer.
pub const MIN_WIDTH: usize = 4;
pub const MAX_WIDTH: usize = 64;
/// Most hidden layers.
pub const MAX_HIDDEN_LAYERS: usize = 2;
/// Most weights and biases in a network.
pub const MAX_PARAMETERS: usize = 10_000;

/// The format line of the committed shape's weights file.
pub const FORMAT_1: &str = "gt3-instinct-1";
/// The format line of a weights file of any shape.
pub const FORMAT_2: &str = "gt3-instinct-2";

/// The activation: softsign, `x / (1 + |x|)`, in (-1, 1).
#[inline]
pub fn softsign(x: f64) -> f64 {
    x / (1.0 + x.abs())
}

/// A group of inputs a network may read (`schemas/lab-train-config.schema.json`, `inputs`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum InputGroup {
    /// Sideslip, yaw rate, accelerations, the grip each axle has and uses, lock, spin and a
    /// shift in progress, wheels off the road and where the car is across it.
    CarDynamics,
    /// The lateral, heading and course error against the planned racing line, and its curvature
    /// ahead as the steering it needs.
    Line,
    /// The planned speed and the acceleration it asks for ahead, as pedal travel too, and the
    /// braking envelope.
    Profile,
    /// The next timing gate (passed or not, where it is, which way it runs), the heading
    /// against the track, and the next corner and braking zone.
    Landmarks,
    /// The nearest cars: two ahead, one behind.
    Cars,
    /// The tire wear and the grip it has cost.
    Tires,
}

impl InputGroup {
    /// Every group, in the schema's order (the order a weights file names them in).
    pub const ALL: [InputGroup; 6] = [
        InputGroup::CarDynamics,
        InputGroup::Line,
        InputGroup::Profile,
        InputGroup::Landmarks,
        InputGroup::Cars,
        InputGroup::Tires,
    ];

    /// The group's name in the schema and in weights files.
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

    /// The group named `name`.
    pub fn parse(name: &str) -> Option<InputGroup> {
        InputGroup::ALL.into_iter().find(|g| g.as_str() == name)
    }

    fn bit(self) -> u8 {
        1 << (self as u8)
    }
}

/// The group of feature `i` (in the order [`features`](super::features) writes them), or
/// `None` for the part every network reads: the car's speed (0) and the command one-hot
/// (47 to 50).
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

/// Weights and biases of a network with `inputs` inputs and these hidden widths.
pub fn parameter_count(inputs: usize, hidden: &[usize]) -> usize {
    let mut n = 0;
    let mut fan_in = inputs;
    for &w in hidden.iter().chain(&[OUTPUTS]) {
        n += fan_in * w + w;
        fan_in = w;
    }
    n
}

/// A network's shape: the input groups it reads and its hidden widths, within the limits.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Shape {
    groups: u8,
    hidden: Vec<usize>,
}

impl Shape {
    /// The committed instinct's shape: every group, hidden layers of 64 and 32.
    pub fn committed() -> Shape {
        Shape {
            groups: InputGroup::ALL.iter().fold(0, |m, g| m | g.bit()),
            hidden: vec![HIDDEN_1, LAYER_SIZE],
        }
    }

    /// A shape, checked: each group at most once (in any order), one or two hidden layers of
    /// [`MIN_WIDTH`] to [`MAX_WIDTH`] units, at most [`MAX_PARAMETERS`] parameters.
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

    /// The groups read, in the schema's order.
    pub fn groups(&self) -> Vec<InputGroup> {
        InputGroup::ALL
            .into_iter()
            .filter(|g| self.reads(*g))
            .collect()
    }

    /// Whether the network reads group `g`.
    pub fn reads(&self, g: InputGroup) -> bool {
        self.groups & g.bit() != 0
    }

    /// The hidden widths, first to last.
    pub fn hidden(&self) -> &[usize] {
        &self.hidden
    }

    /// Units in the last hidden layer: the layer the replay's trace shows.
    pub fn last_width(&self) -> usize {
        self.hidden.last().copied().unwrap_or(0)
    }

    /// The features read, in feature order.
    pub fn features(&self) -> Vec<usize> {
        (0..INPUTS)
            .filter(|&i| feature_group(i).is_none_or(|g| self.reads(g)))
            .collect()
    }

    /// Inputs of the network.
    pub fn inputs(&self) -> usize {
        self.features().len()
    }

    /// Weights and biases.
    pub fn parameters(&self) -> usize {
        parameter_count(self.inputs(), &self.hidden)
    }

    /// The `inputs` and `hidden` header lines of a `gt3-instinct-2` file.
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

/// Why a shape is outside the limits.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShapeError {
    /// A group named twice.
    Group(String),
    /// No hidden layer, or more than two.
    Layers(String),
    /// Hidden layer `k` (0-based) is too narrow or too wide.
    Width(usize, String),
    /// More than [`MAX_PARAMETERS`] parameters.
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

/// The parameter cap. Under the width limits it cannot bind today: the largest legal network
/// (every group, two layers of 64) has 9,411 parameters.
pub fn check_parameters(n: usize) -> Result<(), ShapeError> {
    if n > MAX_PARAMETERS {
        Err(ShapeError::Parameters(format!(
            "the network has {n} parameters; at most {MAX_PARAMETERS}"
        )))
    } else {
        Ok(())
    }
}

/// One layer: `w[j * inputs + i]` is the weight from input `i` to unit `j`.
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

    /// Unit `j`'s pre-activation on `x`: the bias, then each weight times its input in order.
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

/// A network: its shape, the features it reads, and its layers (the hidden ones, then the
/// output layer).
#[derive(Debug, Clone, PartialEq)]
pub struct Net {
    shape: Shape,
    read: Vec<usize>,
    layers: Vec<Layer>,
    /// The committed shape, evaluated by the fixed-size path.
    committed: bool,
}

/// One evaluation's activations.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Activations {
    /// The features the network reads (unused when it reads them all).
    input: Vec<f64>,
    /// Each hidden layer's outputs, first to last.
    pub hidden: Vec<Vec<f64>>,
    pub y: [f64; OUTPUTS],
}

impl Activations {
    /// All zero, sized for `net`.
    pub fn for_net(net: &Net) -> Activations {
        Activations {
            input: Vec::with_capacity(net.read.len()),
            hidden: net.shape.hidden.iter().map(|&w| vec![0.0; w]).collect(),
            y: [0.0; OUTPUTS],
        }
    }

    /// The last hidden layer's outputs.
    pub fn last_hidden(&self) -> &[f64] {
        self.hidden.last().map_or(&[], Vec::as_slice)
    }
}

impl Net {
    /// A network of `shape` with every weight zero.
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

    /// The network's shape.
    pub fn shape(&self) -> &Shape {
        &self.shape
    }

    /// The features it reads, in feature order.
    pub fn features(&self) -> &[usize] {
        &self.read
    }

    /// The layers: the hidden ones, then the output layer.
    pub fn layers(&self) -> &[Layer] {
        &self.layers
    }

    /// The layers, mutably (training). Their sizes must not change.
    pub fn layers_mut(&mut self) -> &mut [Layer] {
        &mut self.layers
    }

    /// Every parameter in file order: each layer's weights, then its biases.
    pub fn params(&self) -> impl Iterator<Item = &f64> {
        self.layers.iter().flat_map(|l| l.w.iter().chain(&l.b))
    }

    /// Every parameter in file order, mutably.
    pub fn params_mut(&mut self) -> impl Iterator<Item = &mut f64> {
        self.layers
            .iter_mut()
            .flat_map(|l| l.w.iter_mut().chain(l.b.iter_mut()))
    }

    /// Number of parameters.
    pub fn len(&self) -> usize {
        self.layers.iter().map(|l| l.w.len() + l.b.len()).sum()
    }

    /// Whether the network has no parameters (never, for a well-formed one).
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Evaluates the network on this step's features `x`.
    pub fn forward(&self, x: &[f64; INPUTS], act: &mut Activations) {
        if !(self.committed && self.forward_committed(x, act)) {
            self.forward_general(x, act);
        }
    }

    /// The committed shape's evaluation with every length known at compile time: the same
    /// sums in the same order as [`Net::forward_general`], so the same bits. False (and nothing
    /// written) if the layers or activations are not of that shape.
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

    /// Evaluates a network of any shape.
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

    /// The `gt3-instinct-2` weights file, with `comments` as `#` lines after the header.
    pub fn to_text(&self, comments: &[String]) -> String {
        let mut out = String::with_capacity(self.len() * 24 + 256);
        out.push_str(FORMAT_2);
        out.push('\n');
        out.push_str(&self.shape.header());
        self.write_body(comments, &mut out);
        out
    }

    /// The `gt3-instinct-1` weights file: only for the committed shape.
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
            // Never write a negative zero (it reads back as zero only by value).
            let p = if *p == 0.0 { 0.0 } else { *p };
            out.push_str(&format!("{p:?}\n"));
        }
    }

    /// Reads a network given as data in a request (SIM_API.md `InstinctDriver.network`): a
    /// `gt3-instinct-2` file. The error says what is wrong.
    pub fn parse_given(text: &str) -> Result<Net, String> {
        let first = text.lines().map(str::trim).find(|l| !l.is_empty());
        if first != Some(FORMAT_2) {
            return Err(format!(
                "a network is given in the format {FORMAT_2}: its first line is \"{FORMAT_2}\""
            ));
        }
        Net::parse(text)
    }

    /// Reads a weights file in either format. The error says what is wrong.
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

/// The shape from the `inputs` and `hidden` lines of a `gt3-instinct-2` file.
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
