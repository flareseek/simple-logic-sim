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
    pub(crate) const ONE: Self = Self { known: 1, bits: 1 };

    pub(crate) fn width_mask(width: u8) -> u128 {
        u128::MAX >> (Self::MAX_WIDTH - width)
    }

    pub(crate) fn zero(width: u8) -> Self {
        Self {
            known: Self::width_mask(width),
            bits: 0,
        }
    }

    pub(crate) fn floating(width: u8) -> Self {
        Self {
            known: 0,
            bits: Self::width_mask(width),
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
        const DIGITS: &[u8; 4] = b"XZ01";
        // Each pair of four-bit masks identifies the four output digits.
        const GROUPS: [[u8; 4]; 256] = {
            let mut groups = [[0; 4]; 256];
            let mut pair = 0;
            while pair < groups.len() {
                let mut bit = 0;
                while bit < 4 {
                    let known = (pair >> (4 + bit)) & 1;
                    let data = (pair >> bit) & 1;
                    groups[pair][3 - bit] = DIGITS[known * 2 + data];
                    bit += 1;
                }
                pair += 1;
            }
            groups
        };
        if width == 1 {
            value.push(DIGITS[((self.known & 1) * 2 + (self.bits & 1)) as usize]);
            return;
        }
        let group = |bit| {
            let known = (self.known >> bit) as usize & 15;
            let data = (self.bits >> bit) as usize & 15;
            &GROUPS[known * 16 + data]
        };
        value.reserve(usize::from(width));
        let groups = width / 4;
        let leading = width % 4;
        if leading != 0 {
            value.extend_from_slice(&group(groups * 4)[usize::from(4 - leading)..]);
        }
        for index in (0..groups).rev() {
            value.extend_from_slice(group(index * 4));
        }
    }

    pub(crate) fn bit(self, bit: usize) -> Self {
        Self {
            known: (self.known >> bit) & 1,
            bits: (self.bits >> bit) & 1,
        }
    }

    /// Mask of lanes that changed in either of the two state bits.
    pub(crate) fn changed_bits(self, other: Self) -> u128 {
        (self.known ^ other.known) | (self.bits ^ other.bits)
    }

    /// Keep each lane whose four-valued state agrees across both possibilities.
    pub(crate) fn consensus(self, other: Self) -> Self {
        let equal = !self.changed_bits(other);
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
        let low = Self::width_mask(input_width.min(output_width));
        let high = Self::width_mask(output_width) & !low;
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

#[cfg(test)]
mod tests {
    use super::Signal;

    #[test]
    fn binary_output_preserves_partial_groups_at_every_width() {
        let digits = "0XZ101Z".repeat(19);
        for width in 1..=Signal::MAX_WIDTH {
            let input = &digits[..usize::from(width)];
            let mut bytes = vec![b'"'];
            Signal::parse(input, width)
                .unwrap()
                .write_binary(width, &mut bytes);
            assert_eq!(bytes[0], b'"');
            assert_eq!(&bytes[1..], input.as_bytes());
        }
    }
}
