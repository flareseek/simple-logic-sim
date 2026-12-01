/// A known bit has its mask set. Unknown bits always store zero in `ones`,
/// so structural equality is also equality in three-valued logic.
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub(crate) struct Signal {
    pub(crate) known: u128,
    pub(crate) ones: u128,
}

impl Signal {
    pub(crate) const MAX_WIDTH: u8 = u128::BITS as u8;
    pub(crate) const X: Self = Self { known: 0, ones: 0 };
    pub(crate) const ZERO: Self = Self { known: 1, ones: 0 };

    pub(crate) fn zero(width: u8) -> Self {
        Self {
            known: u128::MAX >> (Self::MAX_WIDTH - width),
            ones: 0,
        }
    }

    pub(crate) fn parse(bits: &str, width: u8) -> Result<Self, String> {
        if bits.len() != usize::from(width) {
            return Err(format!("Expected {width} binary digits"));
        }
        let mut signal = Self::X;
        for bit in bits.bytes() {
            signal.known <<= 1;
            signal.ones <<= 1;
            match bit {
                b'0' => signal.known |= 1,
                b'1' => {
                    signal.known |= 1;
                    signal.ones |= 1;
                }
                b'X' => {}
                _ => return Err("Binary signals use digits 0, 1 and X".into()),
            }
        }
        Ok(signal)
    }

    pub(crate) fn binary(self, width: u8) -> String {
        (0..width)
            .rev()
            .map(|bit| {
                let mask = 1 << bit;
                if self.known & mask == 0 {
                    'X'
                } else if self.ones & mask == 0 {
                    '0'
                } else {
                    '1'
                }
            })
            .collect()
    }

    pub(crate) fn bit(self, bit: usize) -> Self {
        Self {
            known: (self.known >> bit) & 1,
            ones: (self.ones >> bit) & 1,
        }
    }

    pub(crate) fn resize(self, input_width: u8, output_width: u8, fill: Self) -> Self {
        let low = Self::zero(input_width.min(output_width)).known;
        let high = Self::zero(output_width).known & !low;
        Self {
            known: (self.known & low) | if fill.known != 0 { high } else { 0 },
            ones: (self.ones & low) | if fill.ones != 0 { high } else { 0 },
        }
    }

    pub(crate) fn zeros(self) -> u128 {
        self.known & !self.ones
    }

    pub(crate) fn and(self, b: Self) -> Self {
        let ones = self.ones & b.ones;
        let zeros = self.zeros() | b.zeros();
        Self {
            known: ones | zeros,
            ones,
        }
    }

    pub(crate) fn or(self, b: Self) -> Self {
        let ones = self.ones | b.ones;
        let zeros = self.zeros() & b.zeros();
        Self {
            known: ones | zeros,
            ones,
        }
    }

    pub(crate) fn xor(self, b: Self) -> Self {
        let known = self.known & b.known;
        Self {
            known,
            ones: known & (self.ones ^ b.ones),
        }
    }

    pub(crate) fn invert(self) -> Self {
        Self {
            known: self.known,
            ones: self.known ^ self.ones,
        }
    }
}
