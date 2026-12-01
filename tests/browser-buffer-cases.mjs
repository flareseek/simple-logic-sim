import receiver from '../examples/buffer-bus-receiver.logic.json';
import pipeline from '../examples/buffer-clock-pipeline.logic.json';
import { topology, validateDocument } from '../web/model.ts';

export async function checkBufferExamples({ load, edit, input, step, pin }) {
  await load(topology(validateDocument(receiver)));

  function checkBus(raw, received) {
    pin('raw', raw);
    pin('buffer', received);
    pin('received', received);
    pin('msb', received[0]);
    pin('lsb', received[7]);
  }

  checkBus('10100101', '10100101');
  for (let byte = 0; byte < 256; byte++) {
    const bits = byte.toString(2).padStart(8, '0');
    await input('data', bits);
    checkBus(bits, bits);
  }
  await input('enable', '0');
  checkBus('ZZZZZZZZ', 'XXXXXXXX');
  await input('data', 'Z10X001Z');
  checkBus('ZZZZZZZZ', 'XXXXXXXX');
  await input('enable', '1');
  checkBus('Z10X001Z', 'X10X001X');
  await input('data', '01011010');
  checkBus('01011010', '01011010');

  const clockCircuit = topology(validateDocument(pipeline));
  await load(clockCircuit);
  let first = '0000', second = '0000';
  function checkPipeline(clock) {
    pin('clock', clock);
    pin('clock-buffer', clock);
    pin('q1', first);
    pin('q2', second);
  }

  pin('data', '1010');
  checkPipeline('0');
  for (let value = 0; value < 16; value++) {
    const word = value.toString(2).padStart(4, '0');
    await input('data', word);
    checkPipeline('0');
    await step();
    second = first;
    first = word;
    checkPipeline('1');
    await input('data', (15 - value).toString(2).padStart(4, '0'));
    checkPipeline('1');
    await step();
    checkPipeline('0');
  }

  // Distinct stored words expose a clock bypass to either stage. Cutting only
  // the buffer input must stop both registers while the source clock still runs.
  await edit({ ...clockCircuit, wires: clockCircuit.wires.filter(w => w.to.node !== 'clock-buffer') });
  await step();
  pin('clock', '1');
  pin('clock-buffer', 'X');
  pin('q1', first);
  pin('q2', second);
}
