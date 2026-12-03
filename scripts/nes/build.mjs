// Rebuild the example or open one construction stage as an independent board.
import { writeFile } from 'node:fs/promises'
import { prepareDocument } from '../../web/model/document.ts'
import { busCircuit, controllerCircuit, dmaCircuit, timingCircuit } from './bus.mjs'
import { apuCircuit } from './apu.mjs'
import { cpuCircuit } from './cpu.mjs'
import { ppuCircuit } from './ppu.mjs'
import { nesCircuit } from './board.mjs'

const stages = { timing: timingCircuit, pad: controllerCircuit, dma: dmaCircuit,
  bus: busCircuit, cpu: cpuCircuit, ppu: ppuCircuit, apu: apuCircuit, nes: nesCircuit }
const args = process.argv.slice(2)
const part = args[0] === '--part'
if (part) args.shift()
const [stage = 'nes', path = stage + '.logic.json'] = args
if (args.length > 2 || (part && stage === 'nes')) throw Error('Usage: build.mjs [--part] [stage] [output.logic.json]')
if (!Object.hasOwn(stages, stage)) throw Error('Choose one of ' + Object.keys(stages).join(', '))
const doc = stages[stage]()
// An individual part exposes CLK as an input. Give its standalone lab board
// a clock so Step and Run can drive the student's experiment.
if (stage !== 'nes' && !part) {
  const clk = doc.nodes.find(n => n.kind === 'Input' && n.label === 'clk')
  clk.kind = 'Clock'
  delete clk.value
}
const { circuit } = prepareDocument(doc)
await writeFile(path, JSON.stringify(doc, null, 2) + '\n')
console.log(doc.name + ' → ' + path + ' (' + circuit.nodes.length + ' components after expansion)')
