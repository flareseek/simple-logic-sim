export async function checkAdder(input, pin) {
  const bits = n => n.toString(2).padStart(4, '0');
  for (let a = 0; a < 16; a++) {
    await input('a', bits(a));
    for (let b = 0; b < 16; b++) {
      await input('b', bits(b));
      for (let carry = 0; carry < 2; carry++) {
        await input('cin', String(carry));
        const total = a + b + carry;
        pin('sum', bits(total % 16));
        pin('cout', String(total >> 4));
      }
    }
  }
}
