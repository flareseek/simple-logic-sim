import { withBrowser } from './browser-session.mjs'

await withBrowser(async page => {
  await page.evaluate(async () => {
    const { Simulation } = await import('/web/simulation.ts')
    const { default: init, Simulator } = await import('/web/pkg/logic_engine.js')
    await init()

    const pin = (node, pin = 0) => ({ node, pin })
    const wire = (from, to, input = 0) => ({ from: pin(from), to: pin(to, input) })
    const node = (id, kind, width = 1, props = {}) => ({ id, kind, width, ...props })
    const bits = (n, width) => n.toString(2).padStart(width, '0')
    const circuit = {
      nodes: [
        node('clock', 'Clock'), node('increment', 'Input', 12, { value: bits(1, 12) }),
        node('counter', 'Register', 12), node('sum', 'Adder', 12), node('bits', 'Splitter', 12),
        node('address', 'Bit Extender', 4, { inputWidth: 12 }),
        node('byte', 'Bit Extender', 8, { inputWidth: 12 }), node('write', 'Input', 1, { value: '1' }),
        node('controller', 'Input', 8, { value: bits(0, 8) }), node('writeData', 'XOR', 8),
        node('ram', 'RAM', 8, { addressBits: 4, contents: { 0: bits(111, 8) } }),
      ],
      wires: [
        wire('counter', 'sum'), wire('increment', 'sum', 1), wire('sum', 'counter'), wire('clock', 'counter', 1),
        wire('counter', 'address'), wire('counter', 'byte'), wire('counter', 'bits'),
        wire('byte', 'writeData'), wire('controller', 'writeData', 1), wire('writeData', 'ram', 1),
        wire('address', 'ram'), wire('clock', 'ram', 2), wire('write', 'ram', 3),
      ],
    }
    const bindings = {
      display: { frame: pin('bits', 10), strobe: pin('clock'), pixel: pin('ram') },
      bus: { address: pin('address'), data: pin('ram'), rw: pin('write'), strobe: pin('bits', 3) },
    }

    const worker = new Simulation(error => { throw error })
    let reference, edges = 0, frames = 0, transactions = 0
    let shown = {}, expected = {}
    const check = (condition, message) => { if (!condition) throw Error(message + ' at edge ' + edges) }
    const settle = count => {
      let remaining = count, report
      do {
        report = JSON.parse(reference.run_edges(remaining, 100_000))
        remaining -= report.edgesAdvanced
      } while (!report.stopReason && report.status !== 'oscillating' && (remaining > 0 || report.status === 'running'))
      check(report.status === 'stable' && remaining === 0, 'reference did not settle')
      return report
    }

    async function send(operation) {
      const result = await worker.send(operation)
      check(result.status === 'stable', operation.op + ' failed')
      if (operation.op === 'load' || operation.op === 'edit') {
        const doc = JSON.stringify(operation.circuit)
        const { node, value } = operation.liveInput
        const next = reference ? reference.edited_with_input(doc, node, value) : new Simulator(doc)
        if (!reference) next.set_input(node, value)
        reference?.free()
        reference = next
        settle(0)
        reference.configure_observers(JSON.stringify(operation.observers))
        shown = {}
        expected = {}
      } else if (operation.op === 'observe') reference.configure_observers(JSON.stringify(operation.observers))
      else if (operation.op === 'input') reference.set_input(operation.node, operation.value)
      const progress = settle(result.edgesAdvanced)
      edges += result.edgesAdvanced
      check(result.stopReason === progress.stopReason, 'stop reason diverged')

      Object.assign(expected, JSON.parse(reference.take_changes()))
      Object.assign(shown, result.changes)
      if (operation.op !== 'fast' || Object.keys(result.changes).length) {
        for (const id of Object.keys(expected))
          check(JSON.stringify(shown[id]) === JSON.stringify(expected[id]), operation.op + ' signal ' + id)
      }

      const frame = reference.take_frame()
      check(frame.length === (result.frame?.length ?? 0), operation.op + ' frame completion')
      if (frame.length) {
        const mismatch = frame.findIndex((byte, i) => byte !== result.frame[i])
        check(mismatch === -1, operation.op + ' frame mismatch at byte ' + mismatch)
        frames++
      }
      const pcm = reference.take_audio()
      if (operation.op === 'fast' && operation.clockHz === undefined && operation.sound) {
        check(pcm.length === (result.audio?.length ?? 0), 'Auto PCM sample count')
        check(!pcm.some((sample, i) => sample !== result.audio[i]), 'Auto strobe PCM samples')
      }
      // Fast batches may leave undisplayed transactions in the 256-row ring until Pause.
      if (operation.op !== 'fast' || result.trace || result.stopReason) {
        const rows = JSON.parse(reference.take_trace()), actual = result.trace ?? []
        check(actual.length === rows.length, operation.op + ' trace length')
        for (const [i, row] of rows.entries()) {
          for (const key of ['edge', 'address', 'data', 'rw'])
            check(row[key] === actual[i][key], operation.op + ' trace ' + key + ' at row ' + i)
        }
        transactions += rows.length
      }
      return result
    }
    const fast = async (liveSignals = false) => {
      const result = await send({ op: 'fast', clockHz: 100_000, liveSignals })
      check(result.edgesAdvanced > 0 && result.evaluated === 0, 'expected accelerated Fast on binary counter')
      return result
    }

    try {
      const liveInput = { node: 'controller', value: bits(0, 8) }
      await send({ op: 'load', circuit, observers: bindings, liveInput })
      await send({ op: 'step', edges: 37 }) // Start high and partway through the first raster.
      // Auto must advance the same machine, publish on frame sync and cap a
      // strobe-driven sound batch before a long interval between frames.
      const audioBindings = { ...bindings, audio: { clock: pin('clock'), sample: pin('byte') } }
      await send({ op: 'observe', observers: audioBindings })
      const auto = async (sound = false) => {
        const result = await send({ op: 'fast', liveSignals: true, sound })
        check(result.evaluated === 0 && result.edgesAdvanced > 0, 'Auto did not accelerate the display')
        if (sound) check((result.audio?.length ?? 0) <= 512, 'Auto crossed the PCM chunk boundary')
        return result
      }
      for (let i = 0; i < 100 && !(await auto()).frame; i++)
        check(edges < 2047, 'Auto skipped the first frame boundary')
      check(edges === 2047 && frames === 1, 'Auto must stop on the publishing half-edge')
      let samples = 0
      for (let i = 0; i < 32 && samples < 512; i++) samples += (await auto(true)).audio?.length ?? 0
      check(samples >= 512, 'Auto did not emit strobe PCM')
      await send({ op: 'sync' })
      await send({ op: 'step' })
      await send({ op: 'observe', observers: bindings })
      const live = await fast(true)
      check(Object.hasOwn(live.changes, 'clock'), 'Fast did not publish a live clock')
      await send({ op: 'sync' })
      const step = await send({ op: 'step' })
      check(step.edgesAdvanced === 1, 'Step must advance exactly one edge')
      for (let i = 0; i < 4; i++) await fast()
      await send({ op: 'sync' })
      check(frames > 0 && transactions > 0, 'missing raster or bus output across handoffs')

      // Change an input after compilation, then edit its saved value and add a read probe.
      await fast()
      liveInput.value = bits(42, 8)
      const pad = await send({ op: 'input', ...liveInput })
      check(pad.evaluated === 0, 'live controller released the accelerated circuit')
      await send({ op: 'input', node: 'increment', value: bits(3, 12) })
      await fast()
      circuit.nodes.find(n => n.id === 'increment').value = bits(5, 12)
      circuit.nodes.push(node('tap', 'Probe', 8))
      circuit.wires.push(wire('ram', 'tap'))
      await send({ op: 'edit', circuit, observers: bindings, liveInput })
      check(shown.increment[0] === bits(5, 12), 'saved input edit was lost')
      await fast()

      await send({ op: 'input', node: 'write', value: 'X' })
      const unknown = await send({ op: 'fast', clockHz: 100_000 })
      check(unknown.evaluated > 0 && unknown.edgesAdvanced > 0, 'X input requires four-state execution')
      await send({ op: 'input', node: 'write', value: '1' })
      await fast()
      await send({ op: 'observe', observers: { ...bindings, trigger: { signal: pin('clock'), edge: 'rising' } } })
      const hit = await send({ op: 'fast', clockHz: 100_000 })
      check(hit.stopReason === 'trigger' && hit.edgesAdvanced <= 2, 'Fast skipped the armed clock trigger')
      const autoHit = await send({ op: 'fast' })
      check(autoHit.stopReason === 'trigger' && autoHit.edgesAdvanced <= 2, 'Auto skipped the armed clock trigger')
      await send({ op: 'observe', observers: bindings })
      await fast()
      await send({ op: 'sync' })

      // The RAM now sees the counter's new value on a delayed clock, even
      // though a buffer has the same settled logic level as its input.
      circuit.nodes.push(node('delayed', 'Buffer'))
      circuit.wires.find(w => w.to.node === 'ram' && w.to.pin === 2).from = pin('delayed')
      circuit.wires.push(wire('clock', 'delayed'))
      await send({ op: 'edit', circuit, observers: bindings, liveInput })
      const delayed = await send({ op: 'fast', clockHz: 100_000, liveSignals: true })
      check(delayed.evaluated > 0 && delayed.edgesAdvanced > 0, 'buffered storage clock needs propagation')
    } finally { reference?.free() }
  })
})
console.log('Toolbar Fast matched the four-state simulator across stepped clock, raster, trace, input and edit handoffs.')
