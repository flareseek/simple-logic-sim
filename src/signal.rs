/// Each lane uses (known, bits): (1, 0) is zero, (1, 1) is one,
/// (0, 0) is unknown and (0, 1) is high impedance. Unused lanes are X.
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub(crate) struct Signal {
    pub(crate) known: u128,
    pub(crate) bits: u128,
}

impl Signal {
    pub(crate) const MAX_WIDTH: u8 = u128::BITS as u8;
    pub(crate) const X: Self = Self { known: 0, bits: 0 };
    pub(crate) const ZERO: Self = Self { known: 1, bits: 0 };

    pub(crate) fn zero(width: u8) -> Self {
        Self {
            known: u128::MAX >> (Self::MAX_WIDTH - width),
            bits: 0,
        }
    }

    pub(crate) fn floating(width: u8) -> Self {
        Self {
            known: 0,
            bits: Self::zero(width).known,
        }
    }

    pub(crate) fn parse(bits: &str, width: u8) -> Result<Self, String> {
        if bits.len() != usize::from(width) {
            return Err(format!("Expected {width} binary digits"));
        }
        let mut signal = Self::X;
        for bit in bits.bytes() {
            signal.known <<= 1;
            signal.bits <<= 1;
            match bit {
                b'0' => signal.known |= 1,
                b'1' => {
                    signal.known |= 1;
                    signal.bits |= 1;
                }
                b'Z' => signal.bits |= 1,
                b'X' => {}
                _ => return Err("Binary signals use digits 0, 1, X and Z".into()),
            }
        }
        Ok(signal)
    }

    /// Append one ASCII digit per lane, most significant first.
    pub(crate) fn write_binary(self, width: u8, value: &mut Vec<u8>) {
        for bit in (0..width).rev() {
            let mask = 1 << bit;
            value.push(match (self.known & mask != 0, self.bits & mask != 0) {
                (true, false) => b'0',
                (true, true) => b'1',
                (false, false) => b'X',
                (false, true) => b'Z',
            });
        }
    }

    pub(crate) fn bit(self, bit: usize) -> Self {
        Self {
            known: (self.known >> bit) & 1,
            bits: (self.bits >> bit) & 1,
        }
    }

    /// Keep each lane whose four-valued state agrees across both possibilities.
    pub(crate) fn consensus(self, other: Self) -> Self {
        let equal = !((self.known ^ other.known) | (self.bits ^ other.bits));
        Self {
            known: self.known & equal,
            bits: self.bits & equal,
        }
    }

    /// Extract a low-order-indexed group, padding past the input with zeros.
    pub(crate) fn group(self, index: usize, input_width: u8, width: u8) -> Self {
        let start = index * usize::from(width);
        if start >= usize::from(input_width) {
            return Self::zero(width);
        }
        let data = Self {
            known: self.known >> start,
            bits: self.bits >> start,
        };
        data.resize(input_width - start as u8, width, Self::ZERO)
    }

    pub(crate) fn resize(self, input_width: u8, output_width: u8, fill: Self) -> Self {
        let low = Self::zero(input_width.min(output_width)).known;
        let high = Self::zero(output_width).known & !low;
        Self {
            known: (self.known & low) | if fill.known != 0 { high } else { 0 },
            bits: (self.bits & low) | if fill.bits != 0 { high } else { 0 },
        }
    }

    /// A logic input interprets high impedance as an unknown bit.
    pub(crate) fn logic_value(self) -> Self {
        Self {
            known: self.known,
            bits: self.known & self.bits,
        }
    }

    pub(crate) fn zeros(self) -> u128 {
        self.known & !self.bits
    }

    pub(crate) fn ones(self) -> u128 {
        self.known & self.bits
    }

    pub(crate) fn floating_bits(self) -> u128 {
        !self.known & self.bits
    }

    /// Lanes proved to be 0, 1 or Z during feedback analysis.
    pub(crate) fn determined(self) -> u128 {
        self.known | self.bits
    }

    /// Floating drivers are neutral. Equal known drives agree; every other
    /// combination of active drives is contention or an unknown drive.
    pub(crate) fn resolve(self, b: Self) -> Self {
        let a_z = self.floating_bits();
        let b_z = b.floating_bits();
        let agree = self.known & b.known & !(self.bits ^ b.bits);
        let known = agree | (self.known & b_z) | (b.known & a_z);
        Self {
            known,
            bits: (known & (self.ones() | b.ones())) | (a_z & b_z),
        }
    }

    pub(crate) fn and(self, b: Self) -> Self {
        let ones = self.ones() & b.ones();
        let zeros = self.zeros() | b.zeros();
        Self {
            known: ones | zeros,
            bits: ones,
        }
    }

    pub(crate) fn or(self, b: Self) -> Self {
        let ones = self.ones() | b.ones();
        let zeros = self.zeros() & b.zeros();
        Self {
            known: ones | zeros,
            bits: ones,
        }
    }

    pub(crate) fn xor(self, b: Self) -> Self {
        let known = self.known & b.known;
        Self {
            known,
            bits: known & (self.bits ^ b.bits),
        }
    }

    pub(crate) fn invert(self) -> Self {
        Self {
            known: self.known,
            bits: self.zeros(),
        }
    }
}
