//! Component kinds, pin shapes, and evaluation of one node in a propagation wave.
use crate::arithmetic::{self, NumericType, ShiftType};
use crate::memory::{FlipFlopType, Sampling, Storage, StorageUpdate};
use crate::signal::Signal;
use serde::Deserialize;
use std::ops::Range;

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(variant_identifier)]
pub(crate) enum Kind {
    Input,
    Output,
    Probe,
    #[serde(rename = "LED")]
    Led,
    Clock,
    #[serde(rename = "AND")]
    And,
    #[serde(rename = "OR")]
    Or,
    #[serde(rename = "NOT")]
    Not,
    Buffer,
    #[serde(rename = "Controlled Buffer")]
    ControlledBuffer,
    #[serde(rename = "NAND")]
    Nand,
    #[serde(rename = "NOR")]
    Nor,
    #[serde(rename = "XOR")]
    Xor,
    #[serde(rename = "XNOR")]
    Xnor,
    Splitter,
    Joiner,
    #[serde(rename = "Bit Extender")]
    BitExtender,
    Multiplexer,
    Demultiplexer,
    Decoder,
    #[serde(rename = "Bit Selector")]
    BitSelector,
    Adder,
    Subtractor,
    Multiplier,
    Divider,
    Negator,
    Comparator,
    Shifter,
    Absolute,
    Transistor,
    #[serde(rename = "Resolved Net")]
    ResolvedNet,
    #[serde(rename = "Flip-Flop")]
    FlipFlop,
    Register,
    #[serde(rename = "RAM")]
    Ram,
    #[serde(rename = "ROM")]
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
    pub(crate) fn is_observer(self) -> bool {
        matches!(self, Self::Output | Self::Probe | Self::Led)
    }

    pub(crate) fn is_wiring(self) -> bool {
        matches!(
            self,
            Self::ResolvedNet | Self::Splitter | Self::Joiner | Self::BitExtender
        )
    }

    pub(super) fn has_interchangeable_inputs(self) -> bool {
        matches!(
            self,
            Self::And | Self::Or | Self::Nand | Self::Nor | Self::Xor | Self::Xnor
        )
    }

    pub(crate) fn clear_pin(self) -> Option<usize> {
        match self {
            Self::FlipFlop => Some(2),
            Self::Register => Some(3),
            _ => None,
        }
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

    pub(super) fn has_select_bits(self) -> bool {
        matches!(
            self,
            Self::Multiplexer | Self::Demultiplexer | Self::Decoder
        )
    }

    pub(super) fn is_plexer(self) -> bool {
        self.has_select_bits() || self == Self::BitSelector
    }

    pub(super) fn input_count(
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

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum WiringTiming {
    Immediate,
    Timed,
    Mixed,
}

pub(crate) struct Node {
    pub(crate) id: String,
    pub(crate) kind: Kind,
    pub(crate) wiring_timing: WiringTiming,
    pub(crate) width: u8,
    /// Width of input pin zero, including the address bus on RAM and ROM.
    pub(crate) input_width: u8,
    pub(super) select_bits: u8,
    pub(crate) extension_type: ExtensionType,
    pub(super) transistor_type: TransistorType,
    pub(super) numeric_type: NumericType,
    pub(super) shift_type: ShiftType,
    pub(crate) flip_flop_type: FlipFlopType,
    pub(crate) storage: Option<Box<Storage>>,
    pub(crate) inputs: Box<[Option<usize>]>,
    /// First output slot in the circuit-wide signal array.
    pub(crate) first_output: usize,
    pub(crate) source: Signal,
}

impl Node {
    pub(super) fn same_input_layout(&self, old: &Self) -> bool {
        self.input_width == old.input_width
            && self.select_bits == old.select_bits
            && self.extension_type == old.extension_type
            && self.transistor_type == old.transistor_type
            && self.flip_flop_type == old.flip_flop_type
            && self.numeric_type == old.numeric_type
            && self.shift_type == old.shift_type
    }

    pub(super) fn cancels_known_driver(&self, slot: usize) -> bool {
        matches!(self.kind, Kind::Xor | Kind::Xnor)
            && self
                .inputs
                .iter()
                .filter(|&&s| s == Some(slot))
                .count()
                .is_multiple_of(2)
    }

    // A full word of zeros fixes AND, ones fix OR, and unknowns fix XOR.
    fn fold_inputs(
        &self,
        input: &impl Fn(usize) -> Signal,
        absorbing: Signal,
        combine: impl Fn(Signal, Signal) -> Signal,
    ) -> Signal {
        let mut result = input(0);
        for pin in 1..self.inputs.len() {
            if result == absorbing {
                break;
            }
            result = combine(result, input(pin));
        }
        result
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
                for (pin, value) in outputs.into_iter().take(self.output_count()).enumerate() {
                    emit(self.first_output + pin, value);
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
            Kind::And => self.fold_inputs(&input, Signal::zero(self.width), Signal::and),
            Kind::Nand => self
                .fold_inputs(&input, Signal::zero(self.width), Signal::and)
                .invert(),
            Kind::Or => self.fold_inputs(&input, Signal::zero(self.width).invert(), Signal::or),
            Kind::Nor => self
                .fold_inputs(&input, Signal::zero(self.width).invert(), Signal::or)
                .invert(),
            Kind::Xor => self.fold_inputs(&input, Signal::X, Signal::xor),
            Kind::Xnor => self.fold_inputs(&input, Signal::X, Signal::xor).invert(),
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
                let unknown = (Signal::width_mask(self.select_bits) & !control.known) as usize;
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
                    Signal::ONE
                } else {
                    input(0)
                };
                let zero = Signal::zero(self.width);
                let selected = if control.known == Signal::width_mask(self.select_bits) {
                    data
                } else {
                    data.consensus(zero)
                };
                for pin in 0..self.output_count() {
                    let possible = (pin as u128 & control.known) == control.ones();
                    emit(
                        self.first_output + pin,
                        if possible { selected } else { zero },
                    );
                }
                return None;
            }
            Kind::BitExtender => {
                let data = input(0);
                let fill = match self.extension_type {
                    ExtensionType::Zero => Signal::ZERO,
                    ExtensionType::One => Signal::ONE,
                    ExtensionType::Sign => data.bit(usize::from(self.input_width - 1)),
                    ExtensionType::Input => input(1),
                };
                data.resize(self.input_width, self.width, fill)
            }
            Kind::Splitter => {
                let bus = input(0);
                for i in 0..self.output_count() {
                    emit(self.first_output + i, bus.bit(i));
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
        emit(self.first_output, out);
        None
    }

    pub(crate) fn output_count(&self) -> usize {
        match self.kind {
            Kind::Demultiplexer | Kind::Decoder => 1 << self.select_bits,
            Kind::Splitter => self.width.into(),
            Kind::FlipFlop | Kind::Adder | Kind::Subtractor | Kind::Multiplier | Kind::Divider => 2,
            Kind::Comparator => 3,
            _ => 1,
        }
    }

    pub(super) fn select_pin(&self) -> usize {
        // Plexers and shifters place their control bus after the data inputs.
        self.inputs.len() - 1
    }

    pub(super) fn is_select_pin(&self, pin: usize) -> bool {
        self.kind.is_plexer() && pin == self.select_pin()
    }

    pub(super) fn arithmetic_input(&self, pin: usize, read: &impl Fn(usize) -> Signal) -> Signal {
        let value = self.inputs[pin].map(read);
        if pin != 2 {
            return value.unwrap_or_default();
        }
        // The cascade input defaults to zero when left open, including
        // a wire released by every driver. A driven X stays unknown.
        let width = self.input_pin_width(pin);
        value
            .filter(|&s| s != Signal::floating(width))
            .unwrap_or_else(|| Signal::zero(width))
    }

    pub(super) fn input_pin_width(&self, pin: usize) -> u8 {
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

    pub(crate) fn output_pin_width(&self, pin: usize) -> u8 {
        match (self.kind, pin) {
            (Kind::Splitter | Kind::Comparator, _) | (Kind::Adder | Kind::Subtractor, 1) => 1,
            _ => self.width,
        }
    }

    pub(super) fn output_slots(&self) -> Range<usize> {
        self.first_output..self.first_output + self.output_count()
    }
}
