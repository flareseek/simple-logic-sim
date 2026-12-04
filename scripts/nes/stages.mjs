import { apuCircuit } from './apu.mjs'
import { nesCircuit } from './board.mjs'
import { busCircuit, controllerCircuit, dmaCircuit, timingCircuit } from './bus.mjs'
import { cpuLabCircuit } from './cpu-lab.mjs'
import { cpuCircuit } from './cpu.mjs'
import { ppuCircuit } from './ppu.mjs'

export const stages = { timing: timingCircuit, pad: controllerCircuit, dma: dmaCircuit,
  bus: busCircuit, 'cpu-minimal': () => cpuLabCircuit('minimal'), 'cpu-boot': () => cpuLabCircuit('boot'),
  cpu: cpuCircuit, ppu: ppuCircuit, apu: apuCircuit, nes: nesCircuit }
