// Print a build sheet or a pasteable ROM image from the same circuits as build.mjs.
import { partPorts, pinWidths, propertyDefaults } from '../../web/model/components.ts'
import { validateDocument } from '../../web/model/document.ts'
import { formatMemoryImage } from '../../web/model/memory.ts'
import { stages } from './stages.mjs'

function listSheets(sheet, path, index) {
  index.set(path, sheet)
  for (const part of sheet.parts ?? []) {
    listSheets(part.circuit, (path === '/' ? '' : path) + '/' + part.id, index)
  }
}

const settings = {
  addressBits: 'Address Bits', inputWidth: 'Input Bits', outputBits: 'Output Bits',
  inputCount: 'Number of Inputs', selectBits: 'Select Bits', extensionType: 'Extension Type',
  numericType: 'Numeric Type', shiftType: 'Shift Type', rotation: 'Rotation',
}

function describe(node) {
  if (node.kind === 'Subcircuit') return '하위 시트 ' + node.partId
  const width = node.kind === 'Bit Extender' ? 'Output Bits' : 'Data Bits'
  const properties = [width + '=' + node.width]
  for (const [key, label] of Object.entries(settings)) {
    if (node[key] !== undefined) properties.push(label + '=' + node[key])
  }
  if (node.value !== undefined) properties.push('값=' + node.value)
  if (node.kind === 'ROM' || node.kind === 'RAM') {
    properties.push('초기값 ' + Object.keys(node.contents ?? {}).length + '행')
  }
  return properties.join(', ')
}

const namedPins = {
  Adder: [['A', 'B', 'Cin'], ['Sum', 'Cout']],
  Subtractor: [['A', 'B', 'Bin'], ['Diff', 'Bout']],
  Comparator: [['A', 'B'], ['>', '=', '<']],
  Register: [['D', 'CLK', 'EN', 'CLR'], ['Q']],
  ROM: [['A'], ['D']], RAM: [['A', 'D', 'CLK', 'WE'], ['Q']],
  Shifter: [['D', 'Dist']], 'Bit Selector': [['데이터', '선택']],
}

function pinName(node, pin, side) {
  const input = side === 'to'
  if (node.kind === 'Subcircuit') return node[partPorts][input ? 'in' : 'out'][pin].label
  if (node.kind === 'Multiplexer' && input) {
    return pin === 2 ** (node.selectBits ?? propertyDefaults.selectBits) ? '선택' : '입력' + pin
  }
  if ((node.kind === 'Splitter' && !input) || (node.kind === 'Joiner' && input)) return 'bit ' + pin
  return namedPins[node.kind]?.[input ? 0 : 1]?.[pin] ?? (input ? '입력' : '출력') + pin
}

function printSheet(sheet) {
  console.log(sheet.name + '\n\nID\t부품\tLabel\tInspector 설정 (나머지는 기본값)')
  const nodes = new Map()
  for (const node of sheet.nodes) {
    nodes.set(node.id, node)
    console.log([node.id, node.kind, node.label, describe(node)].join('\t'))
  }
  function endpoint({ node: id, pin }, side) {
    return id + '.' + pinName(nodes.get(id), pin, side)
  }
  console.log('\n출력 → 입력\t폭')
  for (const { from, to } of sheet.wires) {
    const width = pinWidths(nodes.get(from.node), 'from')[from.pin]
    console.log(endpoint(from, 'from') + ' → ' + endpoint(to, 'to') + '\t' + width + 'b')
  }
}

function main(args) {
  const [stage, path, id] = args
  if (args.length > 3 || !Object.hasOwn(stages, stage)) {
    throw Error('사용법: node scripts/nes/recipe.mjs <' + Object.keys(stages).join('|') + '> [시트경로 [ROM/RAM ID]]')
  }
  const index = new Map()
  listSheets(validateDocument(stages[stage]()), '/', index)
  if (path === undefined) {
    for (const [path, sheet] of index) console.log(path + '\t' + sheet.name)
    return
  }
  const sheet = index.get(path)
  if (!sheet) throw Error('시트 경로를 확인하세요. 선택할 수 있는 경로: ' + [...index.keys()].join(', '))
  if (id === undefined) return printSheet(sheet)
  const memory = sheet.nodes.find(node => node.id === id && (node.kind === 'ROM' || node.kind === 'RAM'))
  if (!memory) throw Error('부품 목록에서 ROM 또는 RAM의 ID를 선택하세요: ' + id)
  const words = formatMemoryImage(memory.contents, memory.width, memory.addressBits)
  if (words) console.log(words)
}

try { main(process.argv.slice(2)) }
catch (error) { console.error(error.message); process.exitCode = 1 }
