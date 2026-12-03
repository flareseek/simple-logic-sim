use crate::circuit::Kind;
use crate::signal::Signal;
use serde::Deserialize;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum NumericType {
    #[default]
    Unsigned,
    Signed,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum ShiftType {
    #[default]
    LogicalLeft,
    LogicalRight,
    ArithmeticRight,
    RotateLeft,
    RotateRight,
}

pub(crate) fn evaluate(
    kind: Kind,
    width: u8,
    numeric: NumericType,
    shift_type: ShiftType,
    input: impl Fn(usize) -> Signal,
) -> [Signal; 3] {
    let a = input(0);
    let (value, extra) = match kind {
        Kind::Adder => add(a, input(1), input(2), width),
        Kind::Subtractor => subtract(a, input(1), input(2), width),
        Kind::Multiplier => multiply(a, input(1), input(2), width),
        Kind::Divider => divide(a, input(1), input(2), width),
        Kind::Comparator => return compare(a, input(1), width, numeric == NumericType::Signed),
        Kind::Negator => (negate(a, width), Signal::X),
        Kind::Absolute => (absolute(a, width), Signal::X),
        Kind::Shifter => (shift(a, input(1), width, shift_type), Signal::X),
        _ => unreachable!(),
    };
    [value, extra, Signal::X]
}

fn word(value: u128, known: u128) -> Signal {
    Signal {
        bits: value & known,
        known,
    }
}

fn flag(value: bool) -> Signal {
    word(value.into(), 1)
}

fn add(a: Signal, b: Signal, carry: Signal, width: u8) -> (Signal, Signal) {
    let (sum, carry_out, _) = add_with_carries(a, b, carry, width);
    (sum, carry_out)
}

/// The third result marks lanes whose incoming carry is fixed for every
/// assignment to the unknown inputs.
pub(crate) fn add_with_carries(
    a: Signal,
    b: Signal,
    carry: Signal,
    width: u8,
) -> (Signal, Signal, u128) {
    let mask = Signal::width_mask(width);
    let sum = |a: u128, b: u128, c: u128| {
        let (ab, carry1) = a.overflowing_add(b);
        let (abc, carry2) = ab.overflowing_add(c);
        (abc, carry1 || carry2 || abc > mask)
    };
    let (low, low_carry) = sum(a.ones(), b.ones(), carry.ones());
    if a.known == mask && b.known == mask && carry.known == 1 {
        return (word(low, mask), flag(low_carry), mask);
    }
    let max_a = mask & !a.zeros();
    let max_b = mask & !b.zeros();
    let (high, high_carry) = sum(max_a, max_b, 1 & !carry.zeros());
    // Each carry is monotone in its lower input bits. Recover all carry-ins
    // from sum XOR a XOR b, then keep bits known for both extreme assignments.
    let low_carries = low ^ a.ones() ^ b.ones();
    let high_carries = high ^ max_a ^ max_b;
    let fixed_carries = !(low_carries ^ high_carries) & mask;
    (
        word(low, a.known & b.known & fixed_carries),
        flag(low_carry).consensus(flag(high_carry)),
        fixed_carries,
    )
}

fn subtract(a: Signal, b: Signal, borrow: Signal, width: u8) -> (Signal, Signal) {
    let (difference, carry) = add(a, b.invert(), borrow.invert(), width);
    (difference, carry.invert())
}

fn negate(a: Signal, width: u8) -> Signal {
    subtract(Signal::zero(width), a, Signal::ZERO, width).0
}

fn absolute(a: Signal, width: u8) -> Signal {
    let a = a.logic_value();
    let sign = 1u128 << (width - 1);
    if a.known & sign != 0 {
        return if a.bits & sign == 0 {
            a
        } else {
            negate(a, width)
        };
    }
    // Constrain the sign in each branch before combining possible magnitudes.
    let nonnegative = word(a.bits, a.known | sign);
    let negative = word(a.bits | sign, a.known | sign);
    nonnegative.consensus(negate(negative, width))
}

fn uncertain_bits(inputs: [Signal; 3], mask: u128) -> u32 {
    inputs.iter().map(|s| (mask & !s.known).count_ones()).sum()
}

fn multiply(a: Signal, b: Signal, carry: Signal, width: u8) -> (Signal, Signal) {
    let mask = Signal::width_mask(width);
    let product = |a: u128, b: u128, carry: u128| {
        let (low, high) = a.carrying_mul(b, carry);
        let upper = if width == 128 {
            high
        } else {
            (high << (128 - width)) | (low >> width)
        };
        (word(low, mask), word(upper, mask))
    };
    if a.known == mask && b.known == mask && carry.known == mask {
        return product(a.bits, b.bits, carry.bits);
    }
    // One uncertain input has just two possible products. Its contributions
    // to different partial-product rows must change together.
    if uncertain_bits([a, b, carry], mask) == 1 {
        let max = |s: Signal| mask & !s.zeros();
        let (low, high) = product(a.ones(), b.ones(), carry.ones());
        let (other_low, other_high) = product(max(a), max(b), max(carry));
        return (low.consensus(other_low), high.consensus(other_high));
    }

    let a = a.logic_value();
    let b = b.logic_value();
    let (low, high) = partial_product(a, b, carry, width);
    if a == b || (low.known & high.known) == mask {
        return (low, high);
    }
    // A partial sum can lose a carry that is fixed in the other ordering.
    // Both products represent the same value, so either can prove a bit.
    let (other_low, other_high) = partial_product(b, a, carry, width);
    let combine = |x: Signal, y: Signal| word(x.bits | y.bits, x.known | y.known);
    (combine(low, other_low), combine(high, other_high))
}

fn partial_product(a: Signal, b: Signal, carry: Signal, width: u8) -> (Signal, Signal) {
    let mask = Signal::width_mask(width);
    // Add only the partial products that can be nonzero. With an unknown
    // multiplier bit, a zero in the shifted multiplicand is still known zero.
    let mut total = carry.logic_value();
    let mut upper = Signal::zero(width);
    let mut row = a;
    let mut row_upper = Signal::zero(width);
    let significant_bits = u128::BITS - (mask & !b.zeros()).leading_zeros();
    for index in 0..significant_bits {
        let bit = b.bit(index as usize);
        if bit != Signal::ZERO {
            let (part, part_upper) = if bit.known == 0 {
                (row.and(Signal::X), row_upper.and(Signal::X))
            } else {
                (row, row_upper)
            };
            let (next, carried) = add(total, part, Signal::ZERO, width);
            total = next;
            upper = add(upper, part_upper, carried, width).0;
        }
        let top = row.bit(usize::from(width - 1));
        row_upper = word(
            (row_upper.bits << 1) | top.bits,
            mask & ((row_upper.known << 1) | top.known),
        );
        row = word(row.bits << 1, mask & ((row.known << 1) | 1));
    }
    (total, upper)
}

fn divide(low: Signal, divisor: Signal, upper: Signal, width: u8) -> (Signal, Signal) {
    let zero = Signal::zero(width);
    let mask = zero.known;
    // Zero divisors count as one, so an uncertain least-significant bit
    // cannot change the quotient when every higher divisor bit is zero.
    if (mask & !divisor.zeros()) <= 1 {
        return (low.logic_value(), zero);
    }
    if low == zero && upper == zero {
        return (zero, zero);
    }
    let d = divisor.bits;
    if divisor.known == mask && d.is_power_of_two() {
        let shift = d.trailing_zeros();
        let from_upper = u32::from(width) - shift;
        let quotient = word(
            (low.ones() >> shift) | (upper.ones() << from_upper),
            mask & ((low.known >> shift) | (upper.known << from_upper)),
        );
        let remainder_mask = d - 1;
        let remainder = word(
            low.ones() & remainder_mask,
            low.known | (mask & !remainder_mask),
        );
        return (quotient, remainder);
    }
    if (low.known & upper.known & divisor.known) == mask {
        let (q, r) = divide_words(low.bits, d, upper.bits, width);
        return (word(q, mask), word(r, mask));
    }

    let min_d = divisor.ones().max(1);
    let max_d = (mask & !divisor.zeros()).max(1);
    let max_low = mask & !low.zeros();
    let min_upper = upper.ones();
    let max_upper = mask & !upper.zeros();
    if max_upper == 0 && max_low < min_d {
        return (zero, low.logic_value());
    }
    // Keep the common prefix of every unsigned integer in an inclusive range.
    let range = |min: u128, max: u128| {
        let varying = u128::BITS - (min ^ max).leading_zeros();
        word(min, mask & u128::MAX.checked_shl(varying).unwrap_or(0))
    };
    // R = N - Q*D shares N's low bits wherever every divisor is divisible by
    // the same power of two. A possible zero divisor also permits R = 0.
    let low_mask = (1u128 << max_d.trailing_zeros()) - 1;
    let known_low = low_mask
        & if divisor.ones() == 0 {
            low.zeros()
        } else {
            low.known
        };
    let remainder_range = |min, max| {
        let bounds = range(min, max);
        word(
            bounds.bits | (low.bits & known_low),
            bounds.known | known_low,
        )
    };
    let possible_remainders = remainder_range(0, max_d - 1);
    let unknown_bits = uncertain_bits([low, divisor, upper], mask);
    // These are the upper quotient words at the two extremes. A change can
    // wrap the low quotient word through zero, destroying its common prefix.
    if unknown_bits > 1 && min_upper / max_d != max_upper / min_d {
        return (Signal::X, possible_remainders);
    }
    let (min_q, min_r) = divide_words(low.ones(), max_d, min_upper, width);
    let (max_q, max_r) = divide_words(max_low, min_d, max_upper, width);
    // With a single uncertain bit these endpoints are the only two results,
    // even when the low quotient word wraps between them.
    if unknown_bits == 1 {
        let agreement = |a, b| word(a, mask).consensus(word(b, mask));
        return (agreement(min_q, max_q), agreement(min_r, max_r));
    }
    // When the full quotient is fixed, N - Q*D increases with the dividend
    // and decreases with the divisor. The same endpoints bound the remainder.
    let remainder = if min_q == max_q {
        remainder_range(min_r, max_r)
    } else {
        possible_remainders
    };
    (range(min_q, max_q), remainder)
}

fn divide_words(low: u128, d: u128, upper: u128, width: u8) -> (u128, u128) {
    if width <= 64 {
        let dividend = (upper << width) | low;
        // WASM can divide in one native integer when the upper word is
        // empty or the two words together fit in 64 bits.
        let (quotient, remainder) = if let Ok(dividend) = u64::try_from(dividend) {
            let divisor = d as u64;
            (
                u128::from(dividend / divisor),
                u128::from(dividend % divisor),
            )
        } else {
            (dividend / d, dividend % d)
        };
        return (quotient & Signal::width_mask(width), remainder);
    }
    if upper == 0 {
        return (low / d, low % d);
    }
    divide_wide(low, d, upper, width)
}

fn divide_wide(low: u128, d: u128, upper: u128, width: u8) -> (u128, u128) {
    // Start with the upper word's remainder. Each shift consumes one
    // dividend bit from the top and makes room for a quotient bit below.
    let mut remainder = upper % d;
    let mut quotient = low << (u128::BITS - u32::from(width));
    for _ in 0..width {
        let overflow = remainder >> 127 != 0;
        remainder = (remainder << 1) | (quotient >> 127);
        quotient <<= 1;
        if overflow || remainder >= d {
            remainder = remainder.wrapping_sub(d);
            quotient |= 1;
        }
    }
    (quotient, remainder)
}

fn compare(a: Signal, b: Signal, width: u8, signed: bool) -> [Signal; 3] {
    let mask = Signal::width_mask(width);
    // Flipping the sign bit maps two's-complement order to unsigned order.
    let sign = if signed { 1u128 << (width - 1) } else { 0 };
    let bounds = |s: Signal| {
        let min = (s.bits ^ sign) & s.known;
        (min, min | (mask & !s.known))
    };
    let (min_a, max_a) = bounds(a);
    let (min_b, max_b) = bounds(b);
    let gt = flag(min_a > max_b).consensus(flag(max_a > min_b));
    let lt = flag(max_a < min_b).consensus(flag(min_a < max_b));
    let eq = if (a.bits ^ b.bits) & a.known & b.known != 0 {
        Signal::ZERO
    } else if a.known == mask && b.known == mask {
        flag(true)
    } else {
        Signal::X
    };
    [gt, eq, lt]
}

pub(crate) fn distance_width(width: u8) -> u8 {
    (u8::BITS - (width - 1).leading_zeros()).max(1) as u8
}

pub(crate) fn shift(a: Signal, distance: Signal, width: u8, mode: ShiftType) -> Signal {
    let mask = Signal::width_mask(width);
    let shifted = |source: Signal, distance: u32| {
        if distance == 0 {
            return source;
        }
        let rotate = distance % u32::from(width);
        let transform = |v: u128| match mode {
            ShiftType::LogicalLeft => (v << distance) & mask,
            ShiftType::LogicalRight => v >> distance,
            ShiftType::ArithmeticRight => {
                let fill = if v >> (width - 1) != 0 {
                    mask ^ (mask >> distance)
                } else {
                    0
                };
                (v >> distance) | fill
            }
            ShiftType::RotateLeft | ShiftType::RotateRight if rotate == 0 => v,
            ShiftType::RotateLeft => ((v << rotate) | (v >> (u32::from(width) - rotate))) & mask,
            ShiftType::RotateRight => ((v >> rotate) | (v << (u32::from(width) - rotate))) & mask,
        };
        let unknown = mask & !source.known;
        Signal {
            bits: transform(source.bits),
            // Shift the unknown lanes too. A zero-filled lane is known.
            known: if unknown == 0 {
                mask
            } else {
                mask & !transform(unknown)
            },
        }
    };
    let distance_mask = Signal::width_mask(distance_width(width));
    let base = (distance_mask & distance.ones()) as u32;
    let mut out = shifted(a.logic_value(), base);
    // A shift copies each output bit from one input or a constant, so it
    // preserves bitwise consensus. Each uncertain control adds one optional shift.
    let mut missing = (distance_mask & !distance.known) as u32;
    while missing != 0 && out.known != 0 {
        let step = 1 << missing.trailing_zeros();
        out = out.consensus(shifted(out, step));
        missing &= missing - 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bits(value: u128, width: u8) -> Signal {
        let mut result = Signal::zero(width);
        result.bits = value & result.known;
        result
    }

    fn parse(s: &str) -> Signal {
        Signal::parse(s, s.len() as u8).unwrap()
    }

    #[test]
    fn exhaustive_four_bit_arithmetic() {
        let w = 4;
        for a in 0..16 {
            let aa = bits(a, w);
            assert_eq!(negate(aa, w), bits(0u128.wrapping_sub(a), w));
            let signed = |x: u128| if x < 8 { x as i32 } else { x as i32 - 16 };
            assert_eq!(absolute(aa, w), bits(signed(a).unsigned_abs().into(), w));
            for b in 0..16 {
                let bb = bits(b, w);
                for c in 0..16 {
                    let cc = bits(c, w);
                    let product = a * b + c;
                    assert_eq!(
                        multiply(aa, bb, cc, w),
                        (bits(product, w), bits(product >> w, w))
                    );
                    let dividend = c * 16 + a;
                    assert_eq!(
                        divide(aa, bb, cc, w),
                        (bits(dividend / b.max(1), w), bits(dividend % b.max(1), w))
                    );
                    if c < 2 {
                        assert_eq!(
                            add(aa, bb, bits(c, 1), w),
                            (bits(a + b + c, w), bits((a + b + c) >> w, 1))
                        );
                        assert_eq!(
                            subtract(aa, bb, bits(c, 1), w),
                            (bits(a.wrapping_sub(b + c), w), bits((a < b + c).into(), 1))
                        );
                    }
                }
                for s in [false, true] {
                    let (a, b) = if s {
                        (signed(a), signed(b))
                    } else {
                        (a as i32, b as i32)
                    };
                    assert_eq!(
                        compare(aa, bb, w, s),
                        [(a > b), (a == b), (a < b)].map(|v| bits(v.into(), 1))
                    );
                }
            }
        }
    }

    #[test]
    fn full_double_width_math_and_extreme_shift_distances() {
        let max = bits(u128::MAX, 128);
        let sign = bits(1 << 127, 128);
        let zero = Signal::zero(128);
        assert_eq!(multiply(max, max, max, 128), (zero, max));
        assert_eq!(divide(zero, max, max, 128), (zero, zero));
        assert_eq!(
            divide(max, max, sign, 128),
            (bits((1 << 127) + 1, 128), sign)
        );
        assert_eq!(divide(sign, zero, max, 128), (sign, zero));
        assert_eq!(absolute(sign, 128), sign);
        assert_eq!(
            shift(sign, bits(127, 7), 128, ShiftType::RotateLeft),
            bits(1 << 126, 128)
        );
        let five = parse("10101");
        assert_eq!(
            shift(five, parse("111"), 5, ShiftType::ArithmeticRight),
            parse("11111")
        );
        assert_eq!(
            shift(five, parse("111"), 5, ShiftType::RotateRight),
            parse("01101")
        );
        assert_eq!(
            shift(five, parse("111"), 5, ShiftType::LogicalLeft),
            parse("00000")
        );
        assert_eq!(
            shift(parse("1"), parse("1"), 1, ShiftType::RotateRight),
            parse("1")
        );
        for width in [1, 7, 31, 32, 33, 63, 64, 65, 100, 127, 128] {
            let max = Signal::width_mask(width);
            let x = bits(max - 1, width);
            let y = bits(max, width);
            let carry = bits(1, width);
            let (low, high) = multiply(x, y, carry, width);
            assert_eq!(
                divide(low, y, high, width),
                (bits((max - 1) + 1 / max, width), bits(1 % max, width))
            );
        }
    }

    #[test]
    fn uncertain_shift_distances_match_all_possible_known_distances() {
        for width in [1, 3, 5, 8, 17, 65, 128] {
            let control_width = distance_width(width);
            let control_mask = Signal::width_mask(control_width);
            let source = parse(&"1Z001X01".repeat(16)[..usize::from(width)]);
            for mode in [
                ShiftType::LogicalLeft,
                ShiftType::LogicalRight,
                ShiftType::ArithmeticRight,
                ShiftType::RotateLeft,
                ShiftType::RotateRight,
            ] {
                let known_shifts: Vec<_> = (0..=control_mask)
                    .map(|d| shift(source, bits(d, control_width), width, mode))
                    .collect();
                for uncertain in 1..=control_mask {
                    let known = control_mask ^ uncertain;
                    let control = Signal {
                        known,
                        bits: 0x55 & control_mask, // Both X and Z represent an uncertain control.
                    };
                    let expected = (0..=control_mask)
                        .filter(|d| d & known == control.ones())
                        .map(|d| known_shifts[d as usize])
                        .reduce(Signal::consensus)
                        .unwrap();
                    assert_eq!(shift(source, control, width, mode), expected);
                }
            }
        }
    }

    #[test]
    fn swapping_partial_factors_preserves_both_product_words() {
        let a = parse("11X");
        let b = parse("011");
        let expected = (parse("XXX"), parse("010"));
        for (left, right) in [(a, b), (b, a)] {
            assert_eq!(multiply(left, right, parse("000"), 3), expected);
        }
    }

    #[test]
    fn one_uncertain_product_input_preserves_agreement_across_partial_carries() {
        for (a, b, carry, low, high) in [
            // 1 or 3, times 3, gives 3 or 9.
            ("00X1", "0011", "0000", "X0X1", "0000"),
            // 3 * (1 or 9) + 5 gives 8 or 32.
            ("0011", "Z001", "0101", "X000", "00X0"),
            // 3 * 3 plus zero or one gives 9 or 10.
            ("0011", "0011", "000Z", "10XX", "0000"),
        ] {
            assert_eq!(
                multiply(parse(a), parse(b), parse(carry), 4),
                (parse(low), parse(high)),
                "{a} * {b} + {carry}"
            );
        }
    }

    #[test]
    fn partially_known_division_preserves_bounded_quotients_and_remainders() {
        // Every possible dividend is smaller than every possible divisor.
        assert_eq!(
            divide(parse("000X0Z"), parse("01X001"), parse("000000"), 6),
            (parse("000000"), parse("000X0X"))
        );
        // 18..19 divided by 3 gives 6 with remainder 0..1.
        assert_eq!(
            divide(parse("001X"), parse("0011"), parse("0001"), 4),
            (parse("0110"), parse("000X"))
        );
        // The double-width quotient wraps from 15 to 16 at the output pin.
        assert_eq!(
            divide(parse("XXXX"), parse("0011"), parse("001X"), 4),
            (parse("XXXX"), parse("00XX"))
        );
    }

    #[test]
    fn even_divisors_preserve_low_dividend_bits_in_the_remainder() {
        for (low, divisor, upper, remainder) in [
            // The possible odd dividends leave remainders 1, 3 or 5.
            ("XXX1", "0110", "0000", "0XX1"),
            // Both 17 and 21 have quotient 1 and leave 5 or 9.
            ("0X01", "1100", "0001", "XX01"),
            // Both 8 and 12 are multiples of four, even when the quotient wraps.
            ("XX01", "1Z00", "XXXX", "XX01"),
            // Zero is treated as one, so a possible zero divisor can give remainder 0.
            ("XX01", "0X00", "XXXX", "000X"),
        ] {
            assert_eq!(
                divide(parse(low), parse(divisor), parse(upper), 4).1,
                parse(remainder),
                "{upper}:{low} / {divisor}"
            );
        }
    }

    #[test]
    fn division_preserves_bits_independent_of_unknown_inputs() {
        assert_eq!(
            divide(parse("1010XXZZ"), parse("00010000"), parse("XXXXZ101"), 8),
            (parse("X1011010"), parse("0000XXXX"))
        );
        assert_eq!(
            divide(parse("10Z0"), parse("000X"), parse("1011"), 4),
            (parse("10X0"), parse("0000"))
        );
        assert_eq!(
            divide(parse("0000"), parse("ZZZZ"), parse("0000"), 4),
            (parse("0000"), parse("0000"))
        );
        let low = word(0, 1);
        assert_eq!(
            divide(low, bits(1 << 127, 128), bits(1, 128), 128),
            (word(2, u128::MAX ^ 1), word(0, (1 << 127) | 1))
        );
    }

    #[test]
    fn division_with_one_uncertain_bit_keeps_every_agreeing_output_bit() {
        // Dividing 15 by either zero (treated as one) or eight gives 15 or 1.
        assert_eq!(
            divide(parse("1111"), parse("Z000"), parse("0000"), 4),
            (parse("XXX1"), parse("0XXX"))
        );
        // Enumerate the two concrete outcomes independently for each possible
        // uncertain bit in the lower word, divisor, or upper word.
        for operands in 0u32..512 {
            let result = |v: u32| {
                let numerator = ((v >> 6) << 3) | (v & 7);
                let divisor = ((v >> 3) & 7).max(1);
                [numerator / divisor, numerator % divisor].map(|x| bits(x.into(), 3))
            };
            for bit in 0..9 {
                if operands & (1 << bit) != 0 {
                    continue;
                }
                let [mut low, mut divisor, mut upper] =
                    [operands, operands >> 3, operands >> 6].map(|v| bits(v.into(), 3));
                [&mut low, &mut divisor, &mut upper][bit / 3].known &= !(1 << (bit % 3));
                let first = result(operands);
                let second = result(operands | (1 << bit));
                assert_eq!(
                    divide(low, divisor, upper, 3),
                    (first[0].consensus(second[0]), first[1].consensus(second[1])),
                    "operands {operands:09b}, unknown bit {bit}"
                );
            }
        }
    }

    #[test]
    fn unknown_operands_keep_provable_bits() {
        assert_eq!(
            add(parse("0X10"), parse("0011"), parse("0"), 4),
            (parse("XX01"), parse("0"))
        );
        assert_eq!(
            subtract(parse("1010"), parse("0Z00"), parse("0"), 4),
            (parse("XX10"), parse("0"))
        );
        assert_eq!(
            multiply(parse("X110"), parse("0010"), parse("0000"), 4),
            (parse("1100"), parse("000X"))
        );
        assert_eq!(
            multiply(parse("ZZZZ"), parse("0000"), parse("010X"), 4),
            (parse("010X"), parse("0000"))
        );
        assert_eq!(negate(parse("00Z0"), 4), parse("XXX0"));
        assert_eq!(absolute(parse("X001"), 4), parse("0XX1"));
        assert_eq!(
            compare(parse("1XX0"), parse("01Z1"), 4, false),
            [parse("1"), parse("0"), parse("0")]
        );
        assert_eq!(
            compare(parse("1XX0"), parse("01Z1"), 4, true),
            [parse("0"), parse("0"), parse("1")]
        );
        assert_eq!(
            shift(parse("0001"), parse("0X"), 4, ShiftType::LogicalLeft),
            parse("00XX")
        );
    }
}
