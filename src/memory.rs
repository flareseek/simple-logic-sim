//! Explicit storage is sampled from committed pin levels. Its update is
//! committed alongside output changes only after every node in the wave runs.
use crate::circuit::{Kind, Node};
use crate::signal::Signal;
use serde::Deserialize;
use std::{
    borrow::Cow,
    collections::{BTreeMap, HashMap},
    sync::Arc,
};

// Ordinary JSON addresses and words borrow the circuit buffer until storage is
// initialized. Escaped strings still deserialize to their decoded contents.
#[derive(Deserialize, PartialEq, Eq, Hash)]
pub(crate) struct ImageText<'a>(#[serde(borrow)] Cow<'a, str>);

pub(crate) type MemoryImage<'a> = HashMap<ImageText<'a>, ImageText<'a>>;

#[derive(Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(variant_identifier, rename_all = "lowercase")]
pub(crate) enum FlipFlopType {
    #[default]
    D,
    T,
    Jk,
    Sr,
}

#[derive(Copy, Clone, PartialEq, Eq)]
pub(crate) enum Sampling {
    // Live edits can reconnect clock and clear through unsettled logic.
    Hold,
    ApplyClears,
    Running,
}

pub(crate) struct Storage {
    pub(crate) clock: Signal,
    words: Words,
}

enum Words {
    Single(Signal),
    Array {
        initial: HashMap<u32, Signal>,
        initial_is_binary: bool,
        // Live writes are shared with an edited candidate until either changes them.
        overrides: Arc<HashMap<u32, Signal>>,
    },
}

pub(crate) struct StorageUpdate {
    pub(crate) clock: Signal,
    pub(crate) write: Option<(u32, Signal)>,
}

impl Storage {
    pub(crate) fn new(
        kind: Kind,
        width: u8,
        address_bits: u8,
        contents: Option<MemoryImage<'_>>,
    ) -> Result<Option<Box<Self>>, String> {
        let zero = Signal::zero(width);
        let words = match kind {
            Kind::FlipFlop | Kind::Register => Words::Single(zero),
            Kind::Ram | Kind::Rom => {
                let contents = contents.unwrap_or_default();
                let zeros = "0".repeat(usize::from(width));
                // Allocate the sparse image once, even for files that spell out zeroes.
                let nonzero = contents
                    .values()
                    .filter(|ImageText(bits)| *bits != zeros)
                    .count();
                let mut initial = HashMap::with_capacity(nonzero.min(1 << address_bits));
                let mut initial_is_binary = true;
                for (ImageText(key), ImageText(bits)) in contents {
                    let address = key
                        .parse::<u32>()
                        .ok()
                        .filter(|&n| {
                            n < (1u32 << address_bits)
                                && matches!(key.as_bytes(), [b'0'] | [b'1'..=b'9', ..])
                        })
                        .ok_or_else(|| format!("Invalid memory address '{key}'"))?;
                    let word = Signal::parse(&bits, width)?;
                    if word.floating_bits() != 0 {
                        return Err("Stored words use digits 0, 1 and X".into());
                    }
                    if word != zero {
                        initial_is_binary &= word.known == zero.known;
                        initial.insert(address, word);
                    }
                }
                Words::Array {
                    initial,
                    initial_is_binary,
                    overrides: Arc::default(),
                }
            }
            _ => return Ok(None),
        };
        Ok(Some(Box::new(Self {
            clock: Signal::X,
            words,
        })))
    }

    pub(crate) fn restore(&mut self, previous: &Self) {
        self.clock = previous.clock;
        match (&mut self.words, &previous.words) {
            (Words::Single(q), Words::Single(old)) => *q = *old,
            (
                Words::Array {
                    initial, overrides, ..
                },
                Words::Array {
                    initial: old,
                    overrides: writes,
                    ..
                },
            ) => {
                *overrides = Arc::clone(writes);
                // Compare only addresses with live writes. For a small initial image
                // and many writes, comparing the images can rule them all out at once.
                if writes.len() > initial.len() && initial == old {
                    return;
                }
                if writes.keys().any(|a| initial.get(a) != old.get(a)) {
                    Arc::make_mut(overrides).retain(|a, _| initial.get(a) == old.get(a));
                }
            }
            _ => unreachable!("only compatible storage layouts are restored"),
        }
    }

    pub(crate) fn binary_overrides(&self, width: u8) -> Option<BTreeMap<u32, u32>> {
        let Words::Array {
            initial_is_binary,
            overrides,
            ..
        } = &self.words
        else {
            unreachable!()
        };
        if !initial_is_binary {
            return None;
        }
        let mask = Signal::width_mask(width);
        overrides
            .iter()
            .map(|(&address, value)| (value.known == mask).then_some((address, value.bits as u32)))
            .collect()
    }

    pub(crate) fn replace_binary_overrides(&mut self, words: &BTreeMap<u32, u32>, width: u8) {
        let Words::Array {
            initial, overrides, ..
        } = &mut self.words
        else {
            unreachable!()
        };
        let zero = Signal::zero(width);
        let overrides = Arc::make_mut(overrides);
        overrides.clear();
        for (&address, &bits) in words {
            let value = Signal {
                bits: u128::from(bits),
                ..zero
            };
            if value != *initial.get(&address).unwrap_or(&zero) {
                overrides.insert(address, value);
            }
        }
    }

    pub(crate) fn word(&self, address: u32, width: u8) -> Signal {
        match &self.words {
            Words::Single(q) => *q,
            Words::Array {
                initial, overrides, ..
            } => overrides
                .get(&address)
                .or_else(|| initial.get(&address))
                .copied()
                .unwrap_or_else(|| Signal::zero(width)),
        }
    }

    pub(crate) fn commit(&mut self, change: StorageUpdate, width: u8) {
        self.clock = change.clock;
        if let Some((address, value)) = change.write {
            match &mut self.words {
                Words::Single(q) => *q = value,
                Words::Array {
                    initial, overrides, ..
                } => {
                    let overrides = Arc::make_mut(overrides);
                    if value
                        == initial
                            .get(&address)
                            .copied()
                            .unwrap_or_else(|| Signal::zero(width))
                    {
                        overrides.remove(&address);
                    } else {
                        overrides.insert(address, value);
                    }
                }
            }
        }
    }

    pub(crate) fn evaluate(
        &self,
        node: &Node,
        read: impl Fn(usize) -> Signal,
        sampling: Sampling,
        mut emit: impl FnMut(usize, Signal),
    ) -> Option<StorageUpdate> {
        let input = |pin: usize, absent| node.inputs[pin].map(&read).unwrap_or(absent);
        let zero = Signal::zero(node.width);
        let clock = match node.kind {
            Kind::Ram => input(2, Signal::X),
            Kind::Rom => Signal::X,
            _ => input(1, Signal::X),
        };
        let rising =
            sampling == Sampling::Running && self.clock == Signal::ZERO && clock == Signal::ONE;
        let mut write = None;
        let output = match self.words {
            Words::Single(q) => {
                let mut next = q;
                if rising {
                    let d = input(0, Signal::X).logic_value();
                    next = if node.kind == Kind::Register {
                        select(input(2, Signal::ONE), d, q)
                    } else {
                        match node.flip_flop_type {
                            FlipFlopType::D => d,
                            FlipFlopType::T => q.xor(d),
                            FlipFlopType::Jk => select(q, input(3, Signal::X).invert(), d),
                            FlipFlopType::Sr => {
                                let r = input(3, Signal::X);
                                select(
                                    d,
                                    select(r, Signal::X, Signal::ONE),
                                    select(r, Signal::ZERO, q),
                                )
                            }
                        }
                    };
                }
                if sampling != Sampling::Hold
                    && let Some(clear_pin) = node.kind.clear_pin()
                {
                    next = select(input(clear_pin, Signal::ZERO), zero, next);
                }
                if q != next {
                    write = Some((0, next));
                }
                if node.kind == Kind::FlipFlop {
                    emit(node.first_output + 1, next.invert());
                }
                next
            }
            Words::Array { .. } => {
                let address = input(0, Signal::X);
                if address.known == Signal::width_mask(node.input_width) {
                    let address = address.bits as u32;
                    let old = self.word(address, node.width);
                    if rising && input(3, Signal::X) == Signal::ONE {
                        let value = input(1, Signal::X).logic_value();
                        if old != value {
                            write = Some((address, value));
                        }
                        value
                    } else {
                        old
                    }
                } else {
                    Signal::X
                }
            }
        };
        emit(node.first_output, output);
        (clock != self.clock || write.is_some()).then_some(StorageUpdate { clock, write })
    }
}

// With an uncertain control, keep exactly the lanes that agree in both outcomes.
fn select(control: Signal, high: Signal, low: Signal) -> Signal {
    if control == Signal::ZERO {
        return low;
    }
    if control == Signal::ONE {
        return high;
    }
    high.consensus(low).logic_value()
}
