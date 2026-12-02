use crate::arithmetic::{self, NumericType, ShiftType};
use crate::memory::{FlipFlopType, Sampling, Storage, StorageUpdate};
use crate::signal::Signal;
use serde::Deserialize;
use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(variant_identifier, rename_all = "UPPERCASE")]
pub(crate) enum Kind {
    #[serde(rename = "Input")]
    Input,
    #[serde(rename = "Output")]
    Output,
    #[serde(rename = "Probe")]
    Probe,
    Led,
    #[serde(rename = "Clock")]
    Clock,
    And,
    Or,
    Not,
    #[serde(rename = "Buffer")]
    Buffer,
    #[serde(rename = "Controlled Buffer")]
    ControlledBuffer,
    Nand,
    Nor,
    Xor,
    Xnor,
    #[serde(rename = "Splitter")]
    Splitter,
    #[serde(rename = "Joiner")]
    Joiner,
    #[serde(rename = "Bit Extender")]
    BitExtender,
    #[serde(rename = "Multiplexer")]
    Multiplexer,
    #[serde(rename = "Demultiplexer")]
    Demultiplexer,
    #[serde(rename = "Decoder")]
    Decoder,
    #[serde(rename = "Bit Selector")]
    BitSelector,
    #[serde(rename = "Adder")]
    Adder,
    #[serde(rename = "Subtractor")]
    Subtractor,
    #[serde(rename = "Multiplier")]
    Multiplier,
    #[serde(rename = "Divider")]
    Divider,
    #[serde(rename = "Negator")]
    Negator,
    #[serde(rename = "Comparator")]
    Comparator,
    #[serde(rename = "Shifter")]
    Shifter,
    #[serde(rename = "Absolute")]
    Absolute,
    #[serde(rename = "Transistor")]
    Transistor,
    #[serde(rename = "Resolved Net")]
    ResolvedNet,
    #[serde(rename = "Flip-Flop")]
    FlipFlop,
    #[serde(rename = "Register")]
    Register,
    Ram,
    Rom,
}

#[derive(Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(variant_identifier, rename_all = "lowercase")]
pub(crate) enum ExtensionType {
    Zero,
    One,
    #[default]
    Sign,
    Input,
}

#[derive(Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(variant_identifier, rename_all = "lowercase")]
pub(crate) enum TransistorType {
    #[default]
    P,
    N,
}

impl Kind {
    fn controlling_inputs(self, level: Signal) -> u128 {
        match self {
            Self::And | Self::Nand => level.zeros(),
            Self::Or | Self::Nor => level.ones(),
            _ => 0,
        }
    }

    pub(crate) fn is_observer(self) -> bool {
        matches!(self, Self::Output | Self::Probe | Self::Led)
    }

    pub(crate) fn is_wiring(self) -> bool {
        matches!(
            self,
            Self::ResolvedNet | Self::Splitter | Self::Joiner | Self::BitExtender
        )
    }

    fn has_interchangeable_inputs(self) -> bool {
        matches!(
            self,
            Self::And | Self::Or | Self::Nand | Self::Nor | Self::Xor | Self::Xnor
        )
    }

    pub(crate) fn is_gate(self) -> bool {
        self.has_interchangeable_inputs()
            || self.is_plexer()
            || self.is_arithmetic()
            || matches!(self, Self::Not | Self::Buffer | Self::ControlledBuffer)
    }

    pub(crate) fn is_arithmetic(self) -> bool {
        matches!(
            self,
            Self::Adder
                | Self::Subtractor
                | Self::Multiplier
                | Self::Divider
                | Self::Negator
                | Self::Absolute
                | Self::Comparator
                | Self::Shifter
        )
    }

    fn has_select_bits(self) -> bool {
        matches!(
            self,
            Self::Multiplexer | Self::Demultiplexer | Self::Decoder
        )
    }

    fn is_plexer(self) -> bool {
        self.has_select_bits() || self == Self::BitSelector
    }

    fn ram_write_pin(self, pin: usize) -> bool {
        self == Self::Ram && pin != 0
    }

    fn propagates_without_clock(self, pin: usize) -> bool {
        match self {
            Self::FlipFlop => pin == 2,
            Self::Register => pin == 3,
            Self::Ram => pin == 0,
            _ => true,
        }
    }

    fn has_no_new_feedback_inputs<T: Ord>(
        self,
        before: impl Iterator<Item = (usize, T)> + Clone,
        mut after: impl Iterator<Item = (usize, T)> + Clone,
    ) -> bool {
        if before.clone().eq(after.clone()) {
            return true;
        }
        if !self.has_interchangeable_inputs() && self != Self::ResolvedNet {
            let mut existing = before;
            return after.all(|edge| existing.any(|old| old == edge));
        }
        // Gate pins are interchangeable. A repeated driver is idempotent for
        // AND/OR. On XOR/XNOR an even number of copies cancels a known driver.
        // Leaving an odd number of copies introduces feedback if it used to cancel.
        let sorted = |mut drivers: Vec<T>| {
            drivers.sort_unstable();
            drivers
        };
        let before = sorted(before.map(|(_, driver)| driver).collect());
        let after = sorted(after.map(|(_, driver)| driver).collect());
        let mut existing = before.chunk_by(|a, b| a == b);
        after.chunk_by(|a, b| a == b).all(|drivers| {
            existing.any(|old| {
                old[0] == drivers[0]
                    && (!matches!(self, Self::Xor | Self::Xnor)
                        || drivers.len().is_multiple_of(2)
                        || !old.len().is_multiple_of(2))
            })
        })
    }

    fn inputs(
        self,
        width: u8,
        count: Option<usize>,
        extension: ExtensionType,
        flip_flop: FlipFlopType,
        select_bits: u8,
    ) -> Result<usize, &'static str> {
        if self == Self::ResolvedNet {
            return count
                .filter(|&n| n >= 2)
                .ok_or("A resolved net requires at least two driver pins");
        }
        if let Some(count) = count {
            if !self.has_interchangeable_inputs() {
                return Err("Input count is fixed for this component");
            }
            if !(2..=32).contains(&count) {
                return Err("Gate input count must be between 2 and 32");
            }
            return Ok(count);
        }
        Ok(match self {
            Self::Clock | Self::Input => 0,
            Self::Splitter | Self::Output | Self::Probe | Self::Led | Self::Not | Self::Buffer => 1,
            Self::FlipFlop => {
                3 + usize::from(matches!(flip_flop, FlipFlopType::Jk | FlipFlopType::Sr))
            }
            Self::Register | Self::Ram => 4,
            Self::Rom | Self::Decoder | Self::Absolute | Self::Negator => 1,
            Self::Adder | Self::Subtractor | Self::Multiplier | Self::Divider => 3,
            Self::Multiplexer => (1 << select_bits) + 1,
            Self::Joiner => width.into(),
            Self::BitExtender => 1 + usize::from(extension == ExtensionType::Input),
            _ => 2,
        })
    }
}

#[derive(Deserialize)]
struct CircuitSpec<'a> {
    nodes: Vec<NodeSpec>,
    #[serde(borrow)]
    wires: Vec<Wire<'a>>,
}

#[derive(Deserialize)]
struct NodeSpec {
    id: String,
    kind: Kind,
    width: u8,
    #[serde(default, deserialize_with = "present")]
    value: Option<String>,
    #[serde(default, rename = "inputCount", deserialize_with = "present")]
    input_count: Option<usize>,
    #[serde(default, rename = "inputWidth", deserialize_with = "present")]
    input_width: Option<u8>,
    #[serde(default, rename = "selectBits", deserialize_with = "present")]
    select_bits: Option<u8>,
    #[serde(default, rename = "outputBits", deserialize_with = "present")]
    output_bits: Option<u8>,
    #[serde(default, rename = "extensionType", deserialize_with = "present")]
    extension_type: Option<ExtensionType>,
    #[serde(default, rename = "transistorType", deserialize_with = "present")]
    transistor_type: Option<TransistorType>,
    #[serde(default, rename = "numericType", deserialize_with = "present")]
    numeric_type: Option<NumericType>,
    #[serde(default, rename = "shiftType", deserialize_with = "present")]
    shift_type: Option<ShiftType>,
    #[serde(default, rename = "flipFlopType", deserialize_with = "present")]
    flip_flop_type: Option<FlipFlopType>,
    #[serde(default, rename = "addressBits", deserialize_with = "present")]
    address_bits: Option<u8>,
    #[serde(default, deserialize_with = "present")]
    contents: Option<HashMap<String, String>>,
}

// Missing settings take their defaults; an explicit null is invalid.
fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Deserialize)]
struct Pin<'a> {
    #[serde(borrow)]
    node: Cow<'a, str>,
    pin: usize,
}

#[derive(Deserialize)]
struct Wire<'a> {
    #[serde(borrow)]
    from: Pin<'a>,
    #[serde(borrow)]
    to: Pin<'a>,
}

pub(crate) struct Node {
    pub(crate) id: String,
    pub(crate) kind: Kind,
    pub(crate) width: u8,
    /// Width of input pin zero, including the address bus on RAM and ROM.
    pub(crate) input_width: u8,
    select_bits: u8,
    pub(crate) extension_type: ExtensionType,
    transistor_type: TransistorType,
    numeric_type: NumericType,
    shift_type: ShiftType,
    pub(crate) flip_flop_type: FlipFlopType,
    pub(crate) storage: Option<Box<Storage>>,
    pub(crate) inputs: Box<[Option<usize>]>,
    pub(crate) first: usize,
    pub(crate) source: Signal,
}

enum FeedbackControl {
    Select(Signal),
    FixedCarries(u128),
}

impl Node {
    fn same_input_layout(&self, old: &Self) -> bool {
        self.input_width == old.input_width
            && self.select_bits == old.select_bits
            && self.extension_type == old.extension_type
            && self.transistor_type == old.transistor_type
            && self.flip_flop_type == old.flip_flop_type
            && self.numeric_type == old.numeric_type
            && self.shift_type == old.shift_type
    }

    fn cancels_known_driver(&self, slot: usize) -> bool {
        matches!(self.kind, Kind::Xor | Kind::Xnor)
            && self.inputs.iter().filter(|&&s| s == Some(slot)).count() % 2 == 0
    }

    fn latch_path_kind(&self) -> Kind {
        if matches!(self.kind, Kind::Nand | Kind::Nor)
            && self.inputs[0].is_some()
            && self.inputs.iter().all(|&slot| slot == self.inputs[0])
        {
            Kind::Not
        } else {
            self.kind
        }
    }

    pub(crate) fn evaluate(
        &self,
        read: impl Fn(usize) -> Signal,
        sampling: Sampling,
        mut emit: impl FnMut(usize, Signal),
    ) -> Option<StorageUpdate> {
        if let Some(storage) = &self.storage {
            return storage.evaluate(self, read, sampling, emit);
        }
        let input = |pin: usize| self.inputs[pin].map(&read).unwrap_or(Signal::X);
        let fold_inputs =
            |op: fn(Signal, Signal) -> Signal| (1..self.inputs.len()).map(input).fold(input(0), op);
        let out = match self.kind {
            Kind::Input | Kind::Clock => self.source,
            Kind::Output | Kind::Probe | Kind::Led => return None,
            Kind::FlipFlop | Kind::Register | Kind::Ram | Kind::Rom => unreachable!(),
            Kind::Adder
            | Kind::Subtractor
            | Kind::Multiplier
            | Kind::Divider
            | Kind::Negator
            | Kind::Absolute
            | Kind::Comparator
            | Kind::Shifter => {
                let outputs = arithmetic::evaluate(
                    self.kind,
                    self.width,
                    self.numeric_type,
                    self.shift_type,
                    |pin| self.arithmetic_input(pin, &read),
                );
                for (pin, value) in outputs.into_iter().take(self.outputs()).enumerate() {
                    emit(self.first + pin, value);
                }
                return None;
            }
            Kind::Not => input(0).invert(),
            Kind::Buffer => input(0).logic_value(),
            Kind::ControlledBuffer => match self.inputs[1].map(&read) {
                Some(enable) if enable.ones() != 0 => input(0).logic_value(),
                Some(Signal::X) => Signal::X,
                _ => Signal::floating(self.width),
            },
            Kind::And => fold_inputs(Signal::and),
            Kind::Nand => fold_inputs(Signal::and).invert(),
            Kind::Or => fold_inputs(Signal::or),
            Kind::Nor => fold_inputs(Signal::or).invert(),
            Kind::Xor => fold_inputs(Signal::xor),
            Kind::Xnor => fold_inputs(Signal::xor).invert(),
            Kind::Transistor => {
                let source = self.inputs[0]
                    .map(&read)
                    .unwrap_or_else(|| Signal::floating(self.width));
                let gate = input(1);
                if gate.known == 0 {
                    Signal {
                        known: 0,
                        bits: source.floating_bits(),
                    }
                } else if (gate.bits != 0) == (self.transistor_type == TransistorType::N) {
                    source
                } else {
                    Signal::floating(self.width)
                }
            }
            Kind::ResolvedNet => self
                .inputs
                .iter()
                .flatten()
                .map(|&slot| read(slot))
                .fold(Signal::floating(self.width), Signal::resolve),
            Kind::Multiplexer | Kind::BitSelector => {
                let control = input(self.select_pin());
                let data = |index| match self.kind {
                    Kind::BitSelector => input(0).group(index, self.input_width, self.width),
                    _ => input(index),
                };
                let base = control.ones() as usize;
                let unknown = (Signal::zero(self.select_bits).known & !control.known) as usize;
                let mut result = data(base);
                // Enumerate only the addresses compatible with the known select bits.
                let mut subset = unknown;
                while subset != 0 && result != Signal::X {
                    result = result.consensus(data(base | subset));
                    subset = (subset - 1) & unknown;
                }
                result
            }
            Kind::Demultiplexer | Kind::Decoder => {
                let control = input(self.select_pin());
                let data = if self.kind == Kind::Decoder {
                    Signal::ZERO.invert()
                } else {
                    input(0)
                };
                let zero = Signal::zero(self.width);
                let selected = if control.known == Signal::zero(self.select_bits).known {
                    data
                } else {
                    data.consensus(zero)
                };
                for pin in 0..self.outputs() {
                    let possible = (pin as u128 & control.known) == control.ones();
                    emit(self.first + pin, if possible { selected } else { zero });
                }
                return None;
            }
            Kind::BitExtender => {
                let data = input(0);
                let fill = match self.extension_type {
                    ExtensionType::Zero => Signal::ZERO,
                    ExtensionType::One => Signal::ZERO.invert(),
                    ExtensionType::Sign => data.bit(usize::from(self.input_width - 1)),
                    ExtensionType::Input => input(1),
                };
                data.resize(self.input_width, self.width, fill)
            }
            Kind::Splitter => {
                let bus = input(0);
                for i in 0..self.outputs() {
                    emit(self.first + i, bus.bit(i));
                }
                return None;
            }
            Kind::Joiner => {
                let mut bus = Signal::X;
                for i in 0..usize::from(self.width) {
                    let bit = input(i);
                    bus.bits |= bit.bits << i;
                    bus.known |= bit.known << i;
                }
                bus
            }
        };
        emit(self.first, out);
        None
    }

    pub(crate) fn outputs(&self) -> usize {
        match self.kind {
            Kind::Demultiplexer | Kind::Decoder => 1 << self.select_bits,
            Kind::Splitter => self.width.into(),
            Kind::FlipFlop | Kind::Adder | Kind::Subtractor | Kind::Multiplier | Kind::Divider => 2,
            Kind::Comparator => 3,
            _ => 1,
        }
    }

    fn select_pin(&self) -> usize {
        // Plexers and shifters place their control bus after the data inputs.
        self.inputs.len() - 1
    }

    fn is_select_pin(&self, pin: usize) -> bool {
        self.kind.is_plexer() && pin == self.select_pin()
    }

    fn arithmetic_input(&self, pin: usize, read: &impl Fn(usize) -> Signal) -> Signal {
        let value = self.inputs[pin].map(read);
        if pin != 2 {
            return value.unwrap_or_default();
        }
        // The cascade input defaults to zero when left open, including
        // a wire released by every driver. A driven X stays unknown.
        let width = self.pin_input_width(pin);
        value
            .filter(|&s| s != Signal::floating(width))
            .unwrap_or_else(|| Signal::zero(width))
    }

    // Ignore paths a steady control or an independently fixed carry blocks.
    fn routes_lane(
        &self,
        controls: &HashMap<usize, FeedbackControl>,
        out: usize,
        out_bit: usize,
        pin: usize,
        bit: usize,
    ) -> bool {
        let control = match controls.get(&self.first) {
            Some(FeedbackControl::Select(value)) => *value,
            Some(FeedbackControl::FixedCarries(fixed)) => {
                // A lower operand bit can only reach a higher bit through
                // every intervening carry. The flag is above all result bits.
                let through_output = if out == self.first {
                    u128::MAX >> (u128::BITS as usize - 1 - out_bit)
                } else {
                    u128::MAX
                };
                let above_input = (u128::MAX << bit) << 1;
                return fixed & above_input & through_output == 0;
            }
            None => return true,
        };
        if self.kind == Kind::Shifter && pin == 0 {
            // Shift a single marked data bit. A zero at the destination proves that
            // no compatible distance can carry this input lane onto the cycle.
            let marked = Signal {
                bits: 1 << bit,
                ..Signal::zero(self.width)
            };
            return arithmetic::shift(marked, control, self.width, self.shift_type).zeros()
                & (1 << out_bit)
                == 0;
        }
        let address = match self.kind {
            Kind::Multiplexer if pin != self.select_pin() => pin,
            Kind::Demultiplexer | Kind::Decoder => out - self.first,
            Kind::BitSelector if pin == 0 => bit / usize::from(self.width),
            _ => return true,
        };
        (address as u128 & control.known) == control.ones()
    }

    fn pin_input_width(&self, pin: usize) -> u8 {
        match (self.kind, pin) {
            (_, p) if self.is_select_pin(p) => self.select_bits,
            (Kind::Shifter, 1) => arithmetic::distance_width(self.width),
            (Kind::Adder | Kind::Subtractor, 2)
            | (Kind::BitExtender | Kind::Transistor | Kind::ControlledBuffer, 1)
            | (Kind::Register, 1..)
            | (Kind::Ram, 2..) => 1,
            (Kind::Ram, 1) => self.width,
            _ => self.input_width,
        }
    }

    pub(crate) fn output_width(&self, pin: usize) -> u8 {
        match (self.kind, pin) {
            (Kind::Splitter | Kind::Comparator, _) | (Kind::Adder | Kind::Subtractor, 1) => 1,
            _ => self.width,
        }
    }

    // Bit dependencies for feedback diagnostics and live topology edits.
    // Carries propagate upward. A carry or high-product output can depend
    // on every operand bit, even though the carry output itself is only one bit.
    fn arithmetic_input_lanes(
        &self,
        output: usize,
        bit: usize,
        pin: usize,
    ) -> std::ops::Range<usize> {
        let width = usize::from(self.pin_input_width(pin));
        match (self.kind, output) {
            (Kind::Adder | Kind::Subtractor | Kind::Multiplier | Kind::Negator, 0) => {
                0..(bit + 1).min(width)
            }
            (Kind::Absolute, _) if bit == 0 => 0..1,
            (Kind::Shifter, _) if pin == 0 => match self.shift_type {
                ShiftType::LogicalLeft => 0..bit + 1,
                ShiftType::LogicalRight | ShiftType::ArithmeticRight => bit..width,
                _ => 0..width,
            },
            _ => 0..width,
        }
    }
}

struct LatchPeer {
    node: usize,
    isolated: bool,
    directions: [Vec<LatchPath>; 2],
}

#[derive(Default)]
struct LatchPath {
    enables: Vec<(usize, Signal)>,
    other_drivers: Vec<usize>,
    side_inputs: Vec<(Kind, usize)>,
    inverted: bool,
}

impl LatchPath {
    fn from_feedback_pin(
        mut slot: usize,
        parents: &HashMap<usize, usize>,
        nodes: &[Node],
        owners: &[usize],
    ) -> Self {
        let mut path = Self::default();
        while let Some(&parent) = parents.get(&slot) {
            let part = &nodes[owners[slot]];
            match part.latch_path_kind() {
                Kind::Not => path.inverted = !path.inverted,
                Kind::And | Kind::Or | Kind::Xor | Kind::Xnor => {
                    if part.kind == Kind::Xnor {
                        path.inverted = !path.inverted;
                    }
                    path.side_inputs.extend(
                        part.inputs
                            .iter()
                            .flatten()
                            .filter(|&&s| s != parent)
                            .map(|&s| (part.kind, s)),
                    );
                }
                Kind::ControlledBuffer | Kind::Transistor => {
                    let active = if part.kind == Kind::Transistor
                        && part.transistor_type == TransistorType::P
                    {
                        Signal::ZERO
                    } else {
                        Signal::ZERO.invert()
                    };
                    path.enables
                        .push((part.inputs[1].expect("external enable"), active));
                }
                Kind::ResolvedNet => path.other_drivers.extend(
                    part.inputs
                        .iter()
                        .flatten()
                        .copied()
                        .filter(|&s| s != parent),
                ),
                _ => (),
            }
            slot = parent;
        }
        path
    }

    // A straightforward race requires positive feedback from the other gate.
    // A parallel path that could transmit its inverse can change the outcome.
    fn relay_masks(&self, levels: &[Signal]) -> (u128, u128) {
        if self.enables.iter().any(|&(en, on)| levels[en] != on) {
            return (0, 0);
        }
        let released = self
            .other_drivers
            .iter()
            .fold(u128::MAX, |mask, &s| mask & levels[s].floating_bits());
        let mut conducting = released;
        let mut possibly_conducting = released;
        let mut phase = Signal {
            known: u128::MAX,
            bits: if self.inverted { u128::MAX } else { 0 },
        };
        for &(kind, slot) in &self.side_inputs {
            let control = levels[slot];
            match kind {
                Kind::And => {
                    conducting &= control.ones();
                    possibly_conducting &= !control.zeros();
                }
                Kind::Or => {
                    conducting &= control.zeros();
                    possibly_conducting &= !control.ones();
                }
                Kind::Xor | Kind::Xnor => phase = phase.xor(control),
                _ => unreachable!(),
            }
        }
        (
            conducting & phase.zeros(),
            possibly_conducting & !phase.zeros(),
        )
    }
}

pub(crate) struct Circuit {
    pub(crate) nodes: Vec<Node>,
    pub(crate) by_id: HashMap<String, usize>,
    pub(crate) clocks: Vec<usize>,
    /// Destination (node, input pin) for each output pin.
    pub(crate) sinks: Vec<Vec<(usize, usize)>>,
    pub(crate) owners: Vec<usize>,
    /// Members of the same feedback component share a representative node index.
    pub(crate) feedback: Vec<Option<usize>>,
    feedback_wiring: HashSet<usize>,
    // Output pin -> peers and the conditions that make their feedback paths transparent.
    latch_peers: HashMap<usize, Vec<LatchPeer>>,
    // Feedback pin -> the NAND/NOR output driving the path.
    latch_sources: HashMap<usize, usize>,
    latch_groups: HashMap<usize, Vec<usize>>,
}

impl Circuit {
    pub(crate) fn is_immediate_wiring(&self, i: usize) -> bool {
        self.nodes[i].kind.is_wiring() && !self.feedback_wiring.contains(&i)
    }

    pub(crate) fn parse(json: &str) -> Result<Self, String> {
        let spec: CircuitSpec = serde_json::from_str(json).map_err(|e| e.to_string())?;
        let mut nodes = Vec::with_capacity(spec.nodes.len());
        let mut by_id = HashMap::with_capacity(spec.nodes.len());
        let mut clocks = Vec::new();
        let mut owners = Vec::new();
        // Store only connected driver pins on shared nets. The declared pin
        // count validates endpoints without requiring storage for floating pins.
        let mut net_drivers = HashMap::new();
        for (index, item) in spec.nodes.into_iter().enumerate() {
            if item.id.trim().is_empty() || by_id.insert(item.id.clone(), index).is_some() {
                return Err(format!("Empty or duplicate component ID '{}'", item.id));
            }
            if !(1..=Signal::MAX_WIDTH).contains(&item.width)
                || (matches!(
                    item.kind,
                    Kind::Clock | Kind::Led | Kind::FlipFlop | Kind::Decoder
                ) && item.width != 1)
            {
                return Err(format!("Invalid pin width {} on '{}'", item.width, item.id));
            }
            if item.select_bits.is_some() && !item.kind.has_select_bits() {
                return Err(format!("Unexpected selectBits on '{}'", item.id));
            }
            if item.output_bits.is_some() && item.kind != Kind::BitSelector {
                return Err(format!(
                    "Only a Bit Selector accepts outputBits on '{}'",
                    item.id
                ));
            }
            let output_bits = item.output_bits.unwrap_or(1);
            if !(1..=Signal::MAX_WIDTH).contains(&output_bits) {
                return Err(format!(
                    "Invalid output width {output_bits} on '{}'",
                    item.id
                ));
            }
            let select_bits = if item.kind == Kind::BitSelector {
                let groups = item.width.div_ceil(output_bits);
                groups.next_power_of_two().ilog2().max(1) as u8
            } else {
                item.select_bits.unwrap_or(1)
            };
            if !(1..=7).contains(&select_bits) {
                return Err(format!("Select width must be 1–7 bits on '{}'", item.id));
            }
            if (item.input_width.is_some() || item.extension_type.is_some())
                && item.kind != Kind::BitExtender
            {
                return Err(format!(
                    "Only a Bit Extender accepts inputWidth or extensionType on '{}'",
                    item.id
                ));
            }
            if item.transistor_type.is_some() && item.kind != Kind::Transistor {
                return Err(format!(
                    "Only a Transistor accepts transistorType on '{}'",
                    item.id
                ));
            }
            if item.numeric_type.is_some() && item.kind != Kind::Comparator {
                return Err(format!(
                    "Only a Comparator accepts numericType on '{}'",
                    item.id
                ));
            }
            if item.shift_type.is_some() && item.kind != Kind::Shifter {
                return Err(format!("Only a Shifter accepts shiftType on '{}'", item.id));
            }
            if item.flip_flop_type.is_some() && item.kind != Kind::FlipFlop {
                return Err(format!(
                    "Only a Flip-Flop accepts flipFlopType on '{}'",
                    item.id
                ));
            }
            if (item.address_bits.is_some() || item.contents.is_some())
                && !matches!(item.kind, Kind::Ram | Kind::Rom)
            {
                return Err(format!(
                    "Only RAM and ROM accept addressBits or contents on '{}'",
                    item.id
                ));
            }
            let address_bits = item.address_bits.unwrap_or(8);
            if !(1..=24).contains(&address_bits) {
                return Err(format!(
                    "Invalid address width {address_bits} on '{}'",
                    item.id
                ));
            }
            let flip_flop_type = item.flip_flop_type.unwrap_or_default();
            let storage = Storage::new(item.kind, item.width, address_bits, item.contents)
                .map_err(|e| format!("{}: {e}", item.id))?;
            let input_width = match item.kind {
                Kind::Ram | Kind::Rom => address_bits,
                Kind::Decoder => select_bits,
                Kind::BitExtender => item.input_width.unwrap_or(8),
                Kind::Joiner => 1,
                _ => item.width,
            };
            if !(1..=Signal::MAX_WIDTH).contains(&input_width) {
                return Err(format!(
                    "Invalid input width {input_width} on '{}'",
                    item.id
                ));
            }
            let extension_type = item.extension_type.unwrap_or_default();
            let source = match item.kind {
                Kind::Input => match item.value {
                    Some(bits) => {
                        Signal::parse(&bits, item.width).map_err(|e| format!("{}: {e}", item.id))?
                    }
                    None => Signal::zero(item.width),
                },
                Kind::Clock => {
                    clocks.push(index);
                    Signal::ZERO
                }
                _ => Signal::X,
            };
            let inputs = item
                .kind
                .inputs(
                    item.width,
                    item.input_count,
                    extension_type,
                    flip_flop_type,
                    select_bits,
                )
                .map_err(|e| format!("{}: {e}", item.id))?;
            let inputs = if item.kind == Kind::ResolvedNet {
                net_drivers.insert(index, (inputs, BTreeMap::new()));
                Box::default()
            } else {
                vec![None; inputs].into_boxed_slice()
            };
            let node = Node {
                id: item.id,
                kind: item.kind,
                width: if item.kind == Kind::BitSelector {
                    output_bits
                } else {
                    item.width
                },
                input_width,
                select_bits,
                extension_type,
                transistor_type: item.transistor_type.unwrap_or_default(),
                numeric_type: item.numeric_type.unwrap_or_default(),
                shift_type: item.shift_type.unwrap_or_default(),
                flip_flop_type,
                storage,
                inputs,
                first: owners.len(),
                source,
            };
            owners.resize(owners.len() + node.outputs(), index);
            nodes.push(node);
        }
        let mut sinks = vec![Vec::new(); owners.len()];
        for wire in spec.wires {
            let index = |id: &str| {
                by_id
                    .get(id)
                    .copied()
                    .ok_or_else(|| format!("Unknown component '{id}'"))
            };
            let driver = &nodes[index(&wire.from.node)?];
            if driver.kind.is_observer() || wire.from.pin >= driver.outputs() {
                return Err(format!(
                    "'{}' has no output pin {}",
                    driver.id, wire.from.pin
                ));
            }
            let slot = driver.first + wire.from.pin;
            let width = driver.output_width(wire.from.pin);
            let target = index(&wire.to.node)?;
            let sink = &mut nodes[target];
            if sink.kind == Kind::Probe {
                sink.width = width;
                sink.input_width = width;
            }
            let input_width = sink.pin_input_width(wire.to.pin);
            if width != input_width {
                return Err(format!(
                    "Cannot connect a {width}-bit output to a {input_width}-bit input"
                ));
            }
            let absent_pin = || format!("'{}' has no input pin {}", sink.id, wire.to.pin);
            let old = if let Some((count, pins)) = net_drivers.get_mut(&target) {
                if wire.to.pin >= *count {
                    return Err(absent_pin());
                }
                pins.insert(wire.to.pin, slot)
            } else {
                sink.inputs
                    .get_mut(wire.to.pin)
                    .ok_or_else(absent_pin)?
                    .replace(slot)
            };
            if old.is_some() {
                return Err(format!(
                    "Input {} of '{}' already has a driver",
                    wire.to.pin, sink.id
                ));
            }
            sinks[slot].push((target, wire.to.pin));
        }
        for (node, (_, drivers)) in net_drivers {
            nodes[node].inputs = drivers.into_values().map(Some).collect();
        }
        let mut feedback = vec![None; nodes.len()];
        let mut latch_peers = HashMap::new();
        let mut latch_sources = HashMap::new();
        let mut latch_groups = HashMap::new();
        visit_feedback_components(
            nodes.len(),
            |i| nodes[i].inputs.iter().flatten().map(|&slot| owners[slot]),
            |i| {
                let node = &nodes[i];
                sinks[node.first..node.first + node.outputs()]
                    .iter()
                    .flatten()
                    .map(|&(sink, _)| sink)
            },
            |component| {
                for &i in component {
                    feedback[i] = Some(component[0]);
                }
                // Follow a relay only when this group supplies a single feedback
                // signal to it. The external inputs determine its behavior at release.
                let internal = |slot: usize| feedback[owners[slot]] == Some(component[0]);
                let mut parents = HashMap::new();
                let mut single_driver_nets = HashMap::new();
                let mut chain = Vec::new();
                for &i in component {
                    let gate = &nodes[i];
                    if matches!(gate.latch_path_kind(), Kind::Nand | Kind::Nor) {
                        chain.push(gate.first);
                        while let Some(slot) = chain.pop() {
                            for &(sink, pin) in &sinks[slot] {
                                let next = &nodes[sink];
                                if !internal(next.first) {
                                    continue;
                                }
                                let pass = match next.latch_path_kind() {
                                    Kind::Buffer | Kind::Not => true,
                                    Kind::And | Kind::Or | Kind::Xor | Kind::Xnor => {
                                        let external_sides = next
                                            .inputs
                                            .iter()
                                            .all(|s| s.is_some_and(|s| s == slot || !internal(s)));
                                        let cancels = matches!(next.kind, Kind::Xor | Kind::Xnor)
                                            && next
                                                .inputs
                                                .iter()
                                                .filter(|&&s| s == Some(slot))
                                                .count()
                                                .is_multiple_of(2);
                                        external_sides && !cancels
                                    }
                                    Kind::Transistor | Kind::ControlledBuffer => {
                                        pin == 0 && next.inputs[1].is_some_and(|en| !internal(en))
                                    }
                                    Kind::ResolvedNet => {
                                        *single_driver_nets.entry(sink).or_insert_with(|| {
                                            next.inputs
                                                .iter()
                                                .flatten()
                                                .all(|&s| s == slot || !internal(s))
                                        })
                                    }
                                    _ => false,
                                };
                                if pass && parents.insert(next.first, slot).is_none() {
                                    latch_sources.insert(next.first, gate.first);
                                    chain.push(next.first);
                                }
                            }
                        }
                    }
                }
                let origin = |slot| latch_sources.get(&slot).copied().unwrap_or(slot);
                let isolated = component
                    .iter()
                    .filter(|&&i| !parents.contains_key(&nodes[i].first))
                    .count()
                    == 2
                    && !component.iter().any(|&i| {
                        let n = &nodes[i];
                        matches!(n.kind, Kind::Nand | Kind::Nor)
                            && n.inputs.iter().flatten().any(|&s| origin(s) == n.first)
                    });
                for &i in component {
                    let node = &nodes[i];
                    if !matches!(node.kind, Kind::Nand | Kind::Nor) {
                        continue;
                    }
                    for &slot in node.inputs.iter().flatten() {
                        let peer = owners[origin(slot)];
                        if is_latch_pair(node, &nodes[peer], &origin) {
                            let peers = latch_peers.entry(node.first).or_insert_with(Vec::new);
                            if peers.iter().any(|link: &LatchPeer| link.node == peer) {
                                continue;
                            }
                            let directions =
                                [(node, &nodes[peer]), (&nodes[peer], node)].map(|(a, b)| {
                                    a.inputs
                                        .iter()
                                        .flatten()
                                        .copied()
                                        .filter(|&s| origin(s) == b.first)
                                        .map(|slot| {
                                            LatchPath::from_feedback_pin(
                                                slot, &parents, &nodes, &owners,
                                            )
                                        })
                                        .collect()
                                });
                            peers.push(LatchPeer {
                                node: peer,
                                isolated,
                                directions,
                            });
                        }
                    }
                }
                if !isolated
                    && component
                        .iter()
                        .any(|&i| latch_peers.contains_key(&nodes[i].first))
                {
                    latch_groups.insert(component[0], component.to_vec());
                }
            },
        );
        let mut feedback_wiring = HashSet::new();
        if nodes
            .iter()
            .enumerate()
            .any(|(i, node)| node.kind.is_wiring() && feedback[i].is_some())
        {
            // A clock pin does not return the new stored word until sampling.
            // Only combinational cycles require the wiring to take a timed wave.
            visit_feedback_components(
                nodes.len(),
                |i| {
                    let node = &nodes[i];
                    node.inputs
                        .iter()
                        .enumerate()
                        .filter(move |(pin, _)| node.kind.propagates_without_clock(*pin))
                        .filter_map(|(_, &slot)| slot.map(|s| owners[s]))
                },
                |i| {
                    let node = &nodes[i];
                    sinks[node.first..node.first + node.outputs()]
                        .iter()
                        .flatten()
                        .filter(|&&(sink, pin)| nodes[sink].kind.propagates_without_clock(pin))
                        .map(|&(sink, _)| sink)
                },
                |component| {
                    feedback_wiring.extend(
                        component
                            .iter()
                            .copied()
                            .filter(|&i| nodes[i].kind.is_wiring()),
                    )
                },
            );
        }
        Ok(Self {
            nodes,
            clocks,
            by_id,
            sinks,
            owners,
            feedback,
            feedback_wiring,
            latch_peers,
            latch_sources,
            latch_groups,
        })
    }

    fn feedback_inputs(&self, i: usize) -> impl Iterator<Item = (usize, (&str, usize))> + Clone {
        self.nodes[i]
            .inputs
            .iter()
            .enumerate()
            .filter_map(move |(pin, &input)| {
                let slot = input?;
                let driver = self.owners[slot];
                (!self.nodes[i].kind.ram_write_pin(pin)
                    && self.feedback[driver] == self.feedback[i])
                    .then(|| (pin, self.pin_id(slot)))
            })
    }

    // Most live edits preserve node order. A removed or reordered node falls back
    // to the ID map so another node at the same position cannot inherit its state.
    pub(crate) fn index_with_hint(&self, id: &str, hint: usize) -> Option<usize> {
        if self.nodes.get(hint).is_some_and(|node| node.id == id) {
            Some(hint)
        } else {
            self.by_id.get(id).copied()
        }
    }

    fn pin_id(&self, slot: usize) -> (&str, usize) {
        let node = &self.nodes[self.owners[slot]];
        (&node.id, slot - node.first)
    }

    /// A resolved net represents a wiring junction in the editable circuit.
    /// Compare its physical drivers when a live edit inserts or removes it.
    fn net_drivers(&self, slot: usize) -> Option<&[Option<usize>]> {
        let node = &self.nodes[self.owners[slot]];
        (node.kind == Kind::ResolvedNet).then_some(&node.inputs)
    }

    fn physical_drivers(&self, slot: usize) -> impl Iterator<Item = usize> + Clone {
        let drivers = self.net_drivers(slot);
        drivers
            .is_none()
            .then_some(slot)
            .into_iter()
            .chain(drivers.unwrap_or_default().iter().flatten().copied())
    }

    // Adding a driver to an ordinary unconnected pin refines X and cannot invalidate
    // any settled bit. Follow the old wiring to find the nodes whose levels
    // could instead be stale after an edit or a pending propagation wave.
    fn stale_before_edit(
        &self,
        previous: &Self,
        retained: &[Option<usize>],
        old_pending: &[bool],
    ) -> Vec<bool> {
        let mut stale = old_pending.to_vec();
        for (j, old) in previous.nodes.iter().enumerate() {
            let Some(i) = self.index_with_hint(&old.id, j) else {
                stale[j] = true;
                continue;
            };
            let node = &self.nodes[i];
            stale[j] |= retained[i] != Some(j)
                || !node.same_input_layout(old)
                || node.inputs.len() != old.inputs.len()
                || node.source != old.source
                || old
                    .inputs
                    .iter()
                    .enumerate()
                    .any(|(pin, &before)| match before {
                        Some(s) => {
                            node.inputs[pin].is_none_or(|t| self.pin_id(t) != previous.pin_id(s))
                        }
                        None => {
                            matches!(
                                (node.kind, pin),
                                (Kind::Transistor, 0)
                                    | (Kind::ControlledBuffer, 1)
                                    | (
                                        Kind::Adder
                                            | Kind::Subtractor
                                            | Kind::Multiplier
                                            | Kind::Divider,
                                        2
                                    )
                            ) && node.inputs[pin].is_some()
                        }
                    });
        }
        previous.mark_downstream(&mut stale);
        stale
    }

    // An external control keeps its committed level only if neither the edit
    // nor a pending wave can affect it. Propagate those possibilities forward.
    fn edit_affected_nodes(
        &self,
        previous: &Self,
        old_levels: &[Signal],
        old_pending: &[bool],
        retained: &[Option<usize>],
        changed_groups: &[bool],
    ) -> Vec<bool> {
        let mut affected = vec![false; self.nodes.len()];
        for (i, node) in self.nodes.iter().enumerate() {
            let unchanged = retained[i].is_some_and(|j| {
                let old = &previous.nodes[j];
                !old_pending[j]
                    && node.same_input_layout(old)
                    && !self.feedback[i].is_some_and(|g| changed_groups[g])
                    && (!matches!(node.kind, Kind::Input | Kind::Clock)
                        || node.source == old_levels[old.first])
                    && node
                        .inputs
                        .iter()
                        .map(|p| p.map(|s| self.pin_id(s)))
                        .eq(old.inputs.iter().map(|p| p.map(|s| previous.pin_id(s))))
            });
            affected[i] = !unchanged;
        }
        self.mark_downstream(&mut affected);
        affected
    }

    fn mark_downstream(&self, affected: &mut [bool]) {
        let mut work: Vec<_> = (0..affected.len()).filter(|&i| affected[i]).collect();
        while let Some(i) = work.pop() {
            let node = &self.nodes[i];
            for &(sink, _) in self.sinks[node.first..node.first + node.outputs()]
                .iter()
                .flatten()
            {
                if !affected[sink] {
                    affected[sink] = true;
                    work.push(sink);
                }
            }
        }
    }

    // Initialize new junctions and new drivers on existing junctions from
    // their retained inputs before an artificial X can reach a held latch.
    fn seed_new_bus_parts(
        &self,
        mut work: Vec<usize>,
        retained: &[Option<usize>],
        levels: &mut [Signal],
    ) {
        let mut fresh = vec![false; self.nodes.len()];
        let mut queue = VecDeque::new();
        while let Some(i) = work.pop() {
            if fresh[i] || retained[i].is_some() {
                continue;
            }
            fresh[i] = true;
            queue.push_back(i);
            work.extend(
                self.nodes[i]
                    .inputs
                    .iter()
                    .flatten()
                    .map(|&s| self.owners[s]),
            );
        }
        let mut pending = fresh.clone();
        let mut changes = Vec::new();
        while let Some(i) = queue.pop_front() {
            pending[i] = false;
            self.nodes[i].evaluate(
                |s| levels[s],
                Sampling::Hold,
                |s, value| {
                    if levels[s] != value {
                        changes.push((s, value));
                    }
                },
            );
            for (s, value) in changes.drain(..) {
                levels[s] = value;
                for &(sink, _) in &self.sinks[s] {
                    if fresh[sink] && !pending[sink] {
                        pending[sink] = true;
                        queue.push_back(sink);
                    }
                }
            }
        }
    }

    pub(crate) fn restore_levels(
        &self,
        previous: &Self,
        old_levels: &[Signal],
        old_pending: &[bool],
        levels: &mut [Signal],
    ) {
        let retained: Vec<_> = self
            .nodes
            .iter()
            .enumerate()
            .map(|(index, node)| {
                previous.index_with_hint(&node.id, index).filter(|&i| {
                    let old = &previous.nodes[i];
                    old.kind == node.kind
                        && old.width == node.width
                        && old.outputs() == node.outputs()
                })
            })
            .collect();
        let mut new_feedback = vec![false; self.nodes.len()];
        let mut retains_storage = false;
        let mut new_bus_parts = Vec::new();
        for (i, &old) in retained.iter().enumerate() {
            let node = &self.nodes[i];
            if let Some(j) = old {
                let start = previous.nodes[j].first;
                levels[node.first..node.first + node.outputs()]
                    .copy_from_slice(&old_levels[start..start + node.outputs()]);
            } else if matches!(node.kind, Kind::Input | Kind::Clock) {
                // New sources already have a drive level when connected. An
                // artificial X here could disturb live storage on the first wave.
                levels[node.first] = node.source;
            } else if node.kind == Kind::ResolvedNet
                || self.sinks[node.first..node.first + node.outputs()]
                    .iter()
                    .flatten()
                    .any(|&(sink, _)| self.nodes[sink].kind == Kind::ResolvedNet)
            {
                new_bus_parts.push(i);
            }
            if let Some(group) = self.feedback[i] {
                let old_member = old.filter(|&j| previous.feedback[j].is_some());
                retains_storage |= old_member.is_some();
                let retained_feedback = old_member.is_some_and(|j| {
                    node.same_input_layout(&previous.nodes[j])
                        && node.kind.has_no_new_feedback_inputs(
                            previous.feedback_inputs(j),
                            self.feedback_inputs(i),
                        )
                });
                new_feedback[group] |= !retained_feedback;
            }
        }
        if retains_storage && !new_bus_parts.is_empty() {
            self.seed_new_bus_parts(new_bus_parts, &retained, levels);
        }
        if !new_feedback.contains(&true) {
            return;
        }
        let stale = self.stale_before_edit(previous, &retained, old_pending);
        let mut changed = vec![false; self.nodes.len()];
        for (i, &old) in retained.iter().enumerate() {
            if let (Some(j), Some(group)) = (old, self.feedback[i]) {
                changed[group] |= new_feedback[group] && stale[j];
            }
        }
        if !changed.contains(&true) {
            return;
        }

        // A new return path can introduce storage that the old circuit did not have.
        // Compare exact lanes for the affected components so editing one bus
        // bit cannot erase state on a separate bit of the same component.
        let mut old_groups = vec![false; previous.nodes.len()];
        for (i, &old) in retained.iter().enumerate() {
            if self.feedback[i].is_some_and(|g| changed[g])
                && let Some(group) = old.and_then(|j| previous.feedback[j])
            {
                old_groups[group] = true;
            }
        }
        // A steady external control can block a new return path on some
        // or all lanes, e.g. Q -> AND(0, Q) -> reset. Only pre-existing
        // storage can be preserved, so skip this walk for entirely new loops.
        let mut blocked = Vec::new();
        let mut old_controls = HashMap::new();
        let mut new_controls = HashMap::new();
        if old_groups.contains(&true) {
            let affected =
                self.edit_affected_nodes(previous, old_levels, old_pending, &retained, &changed);
            let old_affected = |j: usize| {
                self.index_with_hint(&previous.nodes[j].id, j)
                    .is_none_or(|i| affected[i])
            };
            let new_fixed = self.fixed_levels(
                levels,
                (0..self.nodes.len()).filter(|&i| affected[i]),
                |i| affected[i],
            );
            let old_fixed = previous.fixed_levels(
                old_levels,
                (0..previous.nodes.len()).filter(|&j| old_affected(j)),
                old_affected,
            );
            new_controls = self.feedback_controls(|slot| {
                if affected[self.owners[slot]] {
                    new_fixed.get(&slot).copied().unwrap_or_default()
                } else {
                    levels[slot]
                }
            });
            old_controls = previous.feedback_controls(|slot| {
                if old_affected(previous.owners[slot]) {
                    old_fixed.get(&slot).copied().unwrap_or_default()
                } else {
                    old_levels[slot]
                }
            });
            for (i, &old) in retained.iter().enumerate() {
                let Some(j) = old else {
                    // A freshly added, disabled transistor cannot create a new
                    // feedback path even if its source is wired back to Q.
                    if self.feedback[i].is_some_and(|g| changed[g]) {
                        let node = &self.nodes[i];
                        for slot in node.first..node.first + node.outputs() {
                            if let Some(fixed) = new_fixed.get(&slot) {
                                blocked.push((slot, None, fixed.determined()));
                            }
                        }
                    }
                    continue;
                };
                if !self.feedback[i].is_some_and(|g| changed[g])
                    && !previous.feedback[j].is_some_and(|g| old_groups[g])
                {
                    continue;
                }
                let node = &self.nodes[i];
                for pin in 0..node.outputs() {
                    let slot = node.first + pin;
                    let old_slot = previous.nodes[j].first + pin;
                    let bits = if affected[i] {
                        new_fixed
                            .get(&slot)
                            .copied()
                            .unwrap_or_default()
                            .determined()
                            & old_fixed
                                .get(&old_slot)
                                .copied()
                                .unwrap_or_default()
                                .determined()
                    } else {
                        levels[slot].determined()
                    };
                    if bits != 0 {
                        blocked.push((slot, Some(old_slot), bits));
                    }
                }
            }
        }
        let mut candidates = HashSet::new();
        for (i, node) in self.nodes.iter().enumerate() {
            if !matches!(node.kind, Kind::Xor | Kind::Xnor)
                || !self.feedback[i].is_some_and(|group| changed[group])
            {
                continue;
            }
            for &slot in node.inputs.iter().flatten() {
                if node.cancels_known_driver(slot) {
                    candidates.insert((i, slot));
                }
            }
        }
        // The fast reset is safe for uniform gate wiring. A junction may have
        // been inserted into an existing return path, so compare its drivers.
        let requires_lane_comparison = |c: &Circuit, groups: &[bool]| {
            c.nodes.iter().enumerate().any(|(i, n)| {
                (matches!(
                    n.kind,
                    Kind::Joiner
                        | Kind::BitExtender
                        | Kind::Transistor
                        | Kind::ControlledBuffer
                        | Kind::ResolvedNet
                ) || n.kind.is_plexer()
                    || n.kind.is_arithmetic()
                    || n.storage.is_some())
                    && c.feedback[i].is_some_and(|g| groups[g])
            })
        };
        if blocked.is_empty()
            && candidates.is_empty()
            && !requires_lane_comparison(self, &changed)
            && !requires_lane_comparison(previous, &old_groups)
        {
            for (i, node) in self.nodes.iter().enumerate() {
                if self.feedback[i].is_some_and(|g| changed[g]) {
                    levels[node.first..node.first + node.outputs()].fill(Signal::X);
                }
            }
            return;
        }
        let mut new_bits = self.feedback_bits(&changed);
        let mut old_bits = previous.feedback_bits(&old_groups);
        for (slot, old_slot, bits) in blocked {
            new_bits[slot] &= !bits;
            if let Some(old_slot) = old_slot {
                old_bits[old_slot] &= !bits;
            }
        }
        // Edits settle the asynchronous read paths before any clocked writes
        // are possible. Reconnecting a RAM write pin cannot close a read loop.
        let written_ram = HashMap::new();
        let mut old_cycles = HashMap::new();
        if old_groups.contains(&true) {
            previous.visit_feedback_lanes(
                &old_bits,
                &written_ram,
                &old_controls,
                &|_, _, _| true,
                |cycle| old_cycles.extend(cycle.iter().map(|&lane| (lane, cycle[0]))),
            );
        }
        let old_lane = |slot: usize, bit| {
            let i = self.owners[slot];
            retained[i].map(|j| (previous.nodes[j].first + (slot - self.nodes[i].first), bit))
        };
        let cycle_is_retained = |cycle: &[(usize, usize)],
                                 active_input: &dyn Fn(usize, usize, usize) -> bool,
                                 require_active_before: bool| {
            let members: HashSet<_> = cycle.iter().copied().collect();
            cycle.iter().all(|&(slot, bit)| {
                if self.net_drivers(slot).is_some() {
                    return true;
                }
                let Some((prior_slot, prior_bit)) = old_lane(slot, bit) else {
                    return false;
                };
                let Some(group) = old_cycles.get(&(prior_slot, prior_bit)) else {
                    return false;
                };
                let before = previous
                    .lane_inputs(prior_slot, prior_bit, false)
                    .filter(|&(pin, s, b)| {
                        previous.nodes[previous.owners[prior_slot]].routes_lane(
                            &old_controls,
                            prior_slot,
                            prior_bit,
                            pin,
                            b,
                        ) && old_cycles.get(&(s, b)) == Some(group)
                            && (!require_active_before
                                || !previous.nodes[previous.owners[prior_slot]]
                                    .cancels_known_driver(s))
                    })
                    .flat_map(|(pin, s, b)| previous.physical_drivers(s).map(move |d| (pin, d, b)))
                    .filter(|&(_, s, b)| old_cycles.get(&(s, b)) == Some(group))
                    .map(|(pin, s, b)| (pin, Some((s, b))));
                let after = self
                    .lane_inputs(slot, bit, false)
                    .filter(|&(pin, s, b)| {
                        self.nodes[self.owners[slot]].routes_lane(&new_controls, slot, bit, pin, b)
                            && active_input(self.owners[slot], s, b)
                    })
                    .filter(|(_, s, b)| members.contains(&(*s, *b)))
                    .flat_map(|(pin, s, b)| self.physical_drivers(s).map(move |d| (pin, d, b)))
                    .filter(|&(_, s, b)| members.contains(&(s, b)))
                    .map(|(pin, s, b)| (pin, old_lane(s, b)));
                self.nodes[self.owners[slot]]
                    .kind
                    .has_no_new_feedback_inputs(before, after)
            })
        };
        // An adapter can start copying a held bit onto two parity inputs.
        // Identify the storage that survives independently of such returns.
        // Only its known lanes may justify cancellation during a live edit.
        let mut canceled = HashSet::new();
        if !candidates.is_empty() && !old_cycles.is_empty() {
            let mut unsettled = old_pending.to_vec();
            if unsettled.contains(&true) {
                previous.mark_downstream(&mut unsettled);
            }
            let was_known = |slot, bit| {
                old_lane(slot, bit).is_some_and(|(s, b)| {
                    !unsettled[previous.owners[s]] && old_levels[s].known & (1u128 << b) != 0
                })
            };
            let active = |sink, driver, bit| {
                !candidates.contains(&(sink, driver)) || !was_known(driver, bit)
            };
            let mut anchors = HashSet::new();
            let mut unstable_groups = HashSet::new();
            self.visit_feedback_lanes(&new_bits, &written_ram, &new_controls, &active, |cycle| {
                if cycle_is_retained(cycle, &active, true) {
                    anchors.extend(cycle.iter().copied().filter(|&(s, b)| was_known(s, b)));
                } else {
                    unstable_groups.insert(self.feedback[self.owners[cycle[0].0]]);
                }
            });
            for (sink, driver) in candidates {
                if unstable_groups.contains(&self.feedback[sink]) {
                    continue;
                }
                let node = &self.nodes[self.owners[driver]];
                let width = node.output_width(driver - node.first);
                for bit in 0..usize::from(width) {
                    let mut lane = (driver, bit);
                    let mut seen = HashSet::new();
                    while was_known(lane.0, lane.1) && seen.insert(lane) {
                        if anchors.contains(&lane) {
                            canceled.insert((sink, driver, bit));
                            break;
                        }
                        let node = &self.nodes[self.owners[lane.0]];
                        if !matches!(
                            node.kind,
                            Kind::Joiner | Kind::Splitter | Kind::BitExtender | Kind::Buffer
                        ) {
                            break;
                        }
                        let Some((_, s, b)) = self.lane_inputs(lane.0, lane.1, false).next() else {
                            break;
                        };
                        lane = (s, b);
                    }
                }
            }
        }
        let active = |sink, driver, bit| !canceled.contains(&(sink, driver, bit));
        self.visit_feedback_lanes(&new_bits, &written_ram, &new_controls, &active, |cycle| {
            if !cycle_is_retained(cycle, &active, false) {
                for &(slot, bit) in cycle {
                    levels[slot].known &= !(1 << bit);
                    levels[slot].bits &= !(1 << bit);
                }
            }
        });
    }

    fn feedback_bits(&self, groups: &[bool]) -> Vec<u128> {
        let mut bits = vec![0; self.sinks.len()];
        for (i, node) in self.nodes.iter().enumerate() {
            if self.feedback[i].is_some_and(|group| groups[group]) {
                for pin in 0..node.outputs() {
                    bits[node.first + pin] = Signal::zero(node.output_width(pin)).known;
                }
            }
        }
        bits
    }

    fn feedback_controls(&self, read: impl Fn(usize) -> Signal) -> HashMap<usize, FeedbackControl> {
        self.nodes
            .iter()
            .enumerate()
            .filter_map(|(i, node)| {
                self.feedback[i]?;
                let control = match node.kind {
                    Kind::Adder | Kind::Subtractor => {
                        let a = node.arithmetic_input(0, &read);
                        let b = node.arithmetic_input(1, &read);
                        let carry = node.arithmetic_input(2, &read);
                        let (b, carry) = if node.kind == Kind::Subtractor {
                            (b.invert(), carry.invert())
                        } else {
                            (b, carry)
                        };
                        let (_, _, fixed) = arithmetic::add_with_carries(a, b, carry, node.width);
                        FeedbackControl::FixedCarries(fixed)
                    }
                    kind if kind.is_plexer() || kind == Kind::Shifter => {
                        let select = read(node.inputs[node.select_pin()]?);
                        if select.known == 0 {
                            return None;
                        }
                        FeedbackControl::Select(select)
                    }
                    _ => return None,
                };
                Some((node.first, control))
            })
            .collect()
    }

    fn lane_inputs(
        &self,
        slot: usize,
        bit: usize,
        include_ram_writes: bool,
    ) -> impl Iterator<Item = (usize, usize, usize)> + Clone {
        let node = &self.nodes[self.owners[slot]];
        let (pins, first_pin, input_bit) = match node.kind {
            Kind::Joiner => (&node.inputs[bit..=bit], bit, 0),
            Kind::Splitter => (&node.inputs[..], 0, slot - node.first),
            Kind::Ram if !include_ram_writes => (&node.inputs[..1], 0, bit),
            Kind::BitExtender if bit < node.input_width.into() => (&node.inputs[..1], 0, bit),
            Kind::BitExtender => match node.extension_type {
                ExtensionType::Zero | ExtensionType::One => (&node.inputs[..0], 0, 0),
                ExtensionType::Sign => (&node.inputs[..1], 0, usize::from(node.input_width - 1)),
                ExtensionType::Input => (&node.inputs[1..], 1, 0),
            },
            _ => (&node.inputs[..], 0, bit),
        };
        pins.iter().enumerate().flat_map(move |(i, &input)| {
            let pin = first_pin + i;
            let lanes = match (node.kind, pin) {
                _ if node.kind.is_arithmetic() => {
                    node.arithmetic_input_lanes(slot - node.first, bit, pin)
                }
                (Kind::BitSelector, 0) => bit..usize::from(node.input_width),
                (Kind::BitSelector, _) if bit >= usize::from(node.input_width) => 0..0,
                _ if node.is_select_pin(pin) => 0..usize::from(node.select_bits),
                (Kind::Ram | Kind::Rom, 0) => 0..usize::from(node.input_width),
                (Kind::Transistor | Kind::ControlledBuffer, 1)
                | (Kind::Register, 1..)
                | (Kind::Ram, 2..) => 0..1,
                _ => input_bit..input_bit + 1,
            };
            let stride = if node.kind == Kind::BitSelector && pin == 0 {
                usize::from(node.width)
            } else {
                1
            };
            input.into_iter().flat_map(move |driver| {
                lanes
                    .clone()
                    .step_by(stride)
                    .map(move |lane| (pin, driver, lane))
            })
        })
    }

    // Start uncertain nodes at X and propagate only the bits already at their
    // committed level. A newly provable bit wakes its consumers. This computes
    // independent controls for all lanes together without seeding a cycle from
    // its own stored value or overlooking a transition still in flight.
    fn fixed_levels(
        &self,
        levels: &[Signal],
        members: impl Iterator<Item = usize>,
        uncertain: impl Fn(usize) -> bool,
    ) -> HashMap<usize, Signal> {
        let mut queue: VecDeque<_> = members.collect();
        let mut pending: HashSet<_> = queue.iter().copied().collect();
        let mut fixed = HashMap::<usize, Signal>::new();
        let mut changes = Vec::new();
        while let Some(i) = queue.pop_front() {
            pending.remove(&i);
            let node = &self.nodes[i];
            if matches!(node.kind, Kind::Input | Kind::Clock) {
                continue;
            }
            node.evaluate(
                |slot| {
                    if uncertain(self.owners[slot]) {
                        fixed.get(&slot).copied().unwrap_or_default()
                    } else {
                        levels[slot]
                    }
                },
                Sampling::Hold,
                |slot, value| {
                    let current = levels[slot];
                    let equal = !((value.known ^ current.known) | (value.bits ^ current.bits));
                    let mask = value.determined() & equal;
                    if mask != 0 && fixed.get(&slot).is_none_or(|s| s.determined() != mask) {
                        changes.push((
                            slot,
                            Signal {
                                known: value.known & mask,
                                bits: value.bits & mask,
                            },
                        ));
                    }
                },
            );
            for (slot, value) in changes.drain(..) {
                fixed.insert(slot, value);
                for &(sink, _) in &self.sinks[slot] {
                    if uncertain(sink) && pending.insert(sink) {
                        queue.push_back(sink);
                    }
                }
            }
        }
        fixed
    }

    pub(crate) fn resolve_latch_races(&self, staged: &mut [(usize, Signal)], levels: &[Signal]) {
        if self.latch_peers.is_empty() {
            return;
        }
        let mut fixed_groups = HashMap::new();
        for (slot, new) in staged {
            let Some(peers) = self.latch_peers.get(slot) else {
                continue;
            };
            let gate = &self.nodes[self.owners[*slot]];
            for link in peers {
                let peer = &self.nodes[link.node];
                // Either gate can win a race out of the forbidden state (00
                // for NOR, 11 for NAND) without an assured control or complement.
                let signals = gate
                    .inputs
                    .iter()
                    .chain(peer.inputs.iter())
                    .flatten()
                    .map(|&s| levels[s]);
                let resolved = signals.fold(0, |mask, s| mask | gate.kind.controlling_inputs(s));
                // Each gate needs at least one conducting path from its peer on
                // this bit. A disabled parallel path cannot break a direct wire.
                let mut ambiguous =
                    link.directions
                        .iter()
                        .fold(new.known & !resolved, |mask, paths| {
                            let mut follows = 0;
                            let mut opposes = 0;
                            for path in paths {
                                let (positive, negative) = path.relay_masks(levels);
                                follows |= positive;
                                opposes |= negative;
                            }
                            mask & follows & !opposes
                        });
                if !link.isolated && ambiguous != 0 {
                    let group = self.feedback[self.owners[*slot]]
                        .expect("latch belongs to a feedback group");
                    let fixed = fixed_groups.entry(group).or_insert_with(|| {
                        self.fixed_levels(levels, self.latch_groups[&group].iter().copied(), |i| {
                            self.feedback[i] == Some(group)
                        })
                    });
                    let mut bits = ambiguous;
                    while bits != 0 {
                        let bit = bits.trailing_zeros() as usize;
                        if self.control_depends_on_pair(gate, peer, bit, fixed, levels) {
                            ambiguous &= !(1 << bit);
                        }
                        bits &= bits - 1;
                    }
                }
                new.known &= !ambiguous;
                new.bits &= !ambiguous;
            }
        }
    }

    fn control_depends_on_pair(
        &self,
        a: &Node,
        b: &Node,
        bit: usize,
        fixed: &HashMap<usize, Signal>,
        levels: &[Signal],
    ) -> bool {
        let group = self.feedback[self.owners[a.first]];
        let mut pending = Vec::new();
        for (gate, peer) in [(a, b), (b, a)] {
            pending.extend(
                gate.inputs
                    .iter()
                    .flatten()
                    .filter(|&&s| {
                        s != peer.first && self.latch_sources.get(&s) != Some(&peer.first)
                    })
                    .map(|&s| (s, bit)),
            );
        }
        let mut seen = HashSet::new();
        while let Some((slot, lane)) = pending.pop() {
            let owner = self.owners[slot];
            if self.feedback[owner] != group || !seen.insert((slot, lane)) {
                continue;
            }
            if (slot == a.first || slot == b.first) && lane == bit {
                return true;
            }
            if fixed
                .get(&slot)
                .is_some_and(|s| s.determined() & (1u128 << lane) != 0)
            {
                continue;
            }
            pending.extend(self.lane_inputs(slot, lane, true).filter_map(|(_, s, b)| {
                // Known transitions on a repeated parity input cannot select a
                // winner when the latch releases. An X can still propagate.
                let canceled =
                    self.nodes[owner].cancels_known_driver(s) && levels[s].known & (1 << b) != 0;
                (!canceled).then_some((s, b))
            }));
        }
        false
    }

    pub(crate) fn oscillating_nodes(
        &self,
        levels: &[Signal],
        changed_bits: &[u128],
        changed_known: &HashMap<usize, u128>,
        written_ram: &HashMap<usize, u128>,
    ) -> Vec<String> {
        let mut members = vec![false; self.nodes.len()];
        // A known XOR/XNOR input repeated an even number of times cancels out.
        // A transition to or from X still affects the gate's output certainty.
        let active_input = |sink: usize, driver: usize, bit: usize| {
            !self.nodes[sink].cancels_known_driver(driver)
                || changed_known
                    .get(&driver)
                    .is_some_and(|mask| mask & (1 << bit) != 0)
        };
        let controls = self.feedback_controls(|s| Signal {
            known: levels[s].known & !changed_bits[s],
            bits: levels[s].bits & !changed_bits[s],
        });
        self.visit_feedback_lanes(
            changed_bits,
            written_ram,
            &controls,
            &active_input,
            |component| {
                for &(slot, _) in component {
                    members[self.owners[slot]] = true;
                }
            },
        );
        self.nodes
            .iter()
            .zip(members)
            .filter(|(_, member)| *member)
            .map(|(node, _)| node.id.clone())
            .collect()
    }

    /// Find cycles among the selected signal bits. A joiner and splitter can
    /// connect two lanes of one bus without returning a bit to its own lane.
    fn visit_feedback_lanes(
        &self,
        active_bits: &[u128],
        written_ram: &HashMap<usize, u128>,
        controls: &HashMap<usize, FeedbackControl>,
        active_input: &impl Fn(usize, usize, usize) -> bool,
        mut visit: impl FnMut(&[(usize, usize)]),
    ) {
        let mut lanes = Vec::new();
        let mut first = Vec::with_capacity(active_bits.len());
        for (slot, &changed) in active_bits.iter().enumerate() {
            first.push(lanes.len());
            if self.feedback[self.owners[slot]].is_some() {
                let mut bits = changed;
                while bits != 0 {
                    lanes.push((slot, bits.trailing_zeros() as usize));
                    bits &= bits - 1;
                }
            }
        }
        let lane = |slot: usize, bit: usize| {
            let mask = 1u128 << bit;
            (self.feedback[self.owners[slot]].is_some() && active_bits[slot] & mask != 0)
                .then(|| first[slot] + (active_bits[slot] & (mask - 1)).count_ones() as usize)
        };
        let mut members = Vec::new();
        visit_feedback_components(
            lanes.len(),
            |i| {
                let (slot, bit) = lanes[i];
                let owner = self.owners[slot];
                let was_written = written_ram
                    .get(&owner)
                    .is_some_and(|mask| mask & (1 << bit) != 0);
                self.lane_inputs(slot, bit, was_written)
                    .filter(move |&(pin, s, b)| {
                        self.nodes[owner].routes_lane(controls, slot, bit, pin, b)
                            && active_input(owner, s, b)
                    })
                    .filter_map(move |(_, s, b)| lane(s, b))
            },
            |i| {
                let (slot, bit) = lanes[i];
                let sinks = self.sinks[slot]
                    .iter()
                    .filter(move |&&(sink, _)| active_input(sink, slot, bit));
                sinks.flat_map(move |&(sink, pin)| {
                    let node = &self.nodes[sink];
                    let (out, bits) = match node.kind {
                        kind if kind.is_arithmetic() => (node.first, 0..usize::from(node.width)),
                        Kind::BitSelector if pin == 0 => {
                            let offset = bit % usize::from(node.width);
                            (node.first, offset..offset + 1)
                        }
                        Kind::BitSelector => {
                            (node.first, 0..usize::from(node.width.min(node.input_width)))
                        }
                        _ if node.is_select_pin(pin) => (node.first, 0..usize::from(node.width)),
                        Kind::Joiner => (node.first, pin..pin + 1),
                        Kind::Splitter => (node.first + bit, 0..1),
                        Kind::Transistor | Kind::ControlledBuffer if pin == 1 => {
                            (node.first, 0..usize::from(node.width))
                        }
                        Kind::Register if pin != 0 => (node.first, 0..usize::from(node.width)),
                        Kind::Ram if pin != 1 => (node.first, 0..usize::from(node.width)),
                        Kind::Rom => (node.first, 0..usize::from(node.width)),
                        Kind::BitExtender => {
                            let in_width = usize::from(node.input_width);
                            let out_width = usize::from(node.width);
                            let bits = if pin == 1 {
                                in_width..out_width
                            } else if node.extension_type == ExtensionType::Sign
                                && bit + 1 == in_width
                            {
                                bit..out_width
                            } else {
                                bit..(bit + 1).min(out_width)
                            };
                            (node.first, bits)
                        }
                        _ => (node.first, bit..bit + 1),
                    };
                    let outputs = if node.kind.is_arithmetic()
                        || matches!(
                            node.kind,
                            Kind::FlipFlop | Kind::Demultiplexer | Kind::Decoder
                        ) {
                        out..out + node.outputs()
                    } else {
                        out..out + 1
                    };
                    let mask = if node.kind.ram_write_pin(pin) {
                        written_ram.get(&sink).copied().unwrap_or_default()
                    } else {
                        u128::MAX
                    };
                    let bits = bits.filter(move |&b| mask & (1 << b) != 0);
                    outputs.flat_map(move |s| {
                        bits.clone().filter_map(move |b| {
                            if node.kind.is_arithmetic()
                                && (b >= usize::from(node.output_width(s - node.first))
                                    || !node
                                        .arithmetic_input_lanes(s - node.first, b, pin)
                                        .contains(&bit))
                            {
                                return None;
                            }
                            node.routes_lane(controls, s, b, pin, bit)
                                .then(|| lane(s, b))
                                .flatten()
                        })
                    })
                })
            },
            |component| {
                members.clear();
                members.extend(component.iter().map(|&i| lanes[i]));
                visit(&members);
            },
        );
    }
}

fn is_latch_pair(a: &Node, b: &Node, origin: &impl Fn(usize) -> usize) -> bool {
    if a.first == b.first || a.kind != b.kind || !matches!(a.kind, Kind::Nor | Kind::Nand) {
        return false;
    }
    let cross_coupled = |gate: &Node, peer: &Node| {
        let mut inputs = gate.inputs.iter().map(|slot| slot.map(origin));
        !gate.inputs.contains(&Some(gate.first))
            && inputs.clone().any(|s| s == Some(peer.first))
            && inputs.any(|s| s != Some(peer.first))
    };
    cross_coupled(a, b) && cross_coupled(b, a)
}

/// Iterative Kosaraju traversal avoids growing the native or WASM stack on
/// deep circuits. Used for both component topology and changing signal lanes.
fn visit_feedback_components<I: Iterator<Item = usize>, O: Iterator<Item = usize>>(
    count: usize,
    inputs: impl Fn(usize) -> I,
    outputs: impl Fn(usize) -> O,
    mut visit: impl FnMut(&[usize]),
) {
    let mut visited = vec![false; count];
    let mut finish = Vec::with_capacity(count);
    let mut frames = Vec::new();
    for root in 0..count {
        if visited[root] {
            continue;
        }
        visited[root] = true;
        frames.push((root, inputs(root)));
        while let Some((node, parents)) = frames.last_mut() {
            if let Some(parent) = parents.next() {
                if !visited[parent] {
                    visited[parent] = true;
                    frames.push((parent, inputs(parent)));
                }
            } else {
                finish.push(*node);
                frames.pop();
            }
        }
    }
    visited.fill(false);
    let mut stack = Vec::new();
    let mut component = Vec::new();
    for root in finish.into_iter().rev() {
        if visited[root] {
            continue;
        }
        visited[root] = true;
        stack.push(root);
        while let Some(id) = stack.pop() {
            component.push(id);
            for other in outputs(id) {
                if !visited[other] {
                    visited[other] = true;
                    stack.push(other);
                }
            }
        }
        if component.len() > 1 || inputs(root).any(|parent| parent == root) {
            visit(&component);
        }
        component.clear();
    }
}
