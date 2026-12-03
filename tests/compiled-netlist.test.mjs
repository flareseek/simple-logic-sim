import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileNetlist } from '../web/compiled/netlist.ts'
import { prepareDocument } from '../web/model.ts'

const pin = (node, pin = 0) => ({ node, pin })
const wire = (source, target, input = 0) => ({ from: pin(source), to: pin(target, input) })
function counter() {
  return {
    nodes: [
      { id: 'clock', kind: 'Clock', width: 1 },
      { id: 'one', kind: 'Input', width: 8, value: '00000001' },
      { id: 'counter', kind: 'Register', width: 8 },
      { id: 'sum', kind: 'Adder', width: 8 },
      { id: 'previous', kind: 'Register', width: 8 },
    ],
    wires: [wire('one','sum'), wire('counter','sum',1), wire('sum','counter'),
      wire('clock','counter',1), wire('counter','previous'), wire('clock','previous',1)],
  }
}

test('compiled rising edges use the previous register values and current wiring', () => {
  const net = counter()
  const cpu = compileNetlist(net, [pin('counter'),pin('previous')], ['one'])
  cpu.step(255)
  assert.deepEqual([cpu.read(0),cpu.read(1)], [255,254])
  cpu.setInput('one', 3)
  cpu.step(1)
  assert.deepEqual([cpu.read(0),cpu.read(1)], [2,255])
  net.wires[0] = wire('counter','sum')
  const rewired = compileNetlist(net, [pin('counter')])
  rewired.step(100)
  assert.equal(rewired.read(0), 0)
})

test('unsupported clocks, feedback and unknowns are reported explicitly', () => {
  const net = counter()
  net.wires[3] = wire('one','counter',1)
  assert.throws(() => compileNetlist(net), /clock/i)
  net.wires[3] = wire('clock','counter',1)
  net.wires[1] = wire('sum','sum',1)
  assert.throws(() => compileNetlist(net), /loop/i)
  net.wires[1] = wire('counter','sum',1)
  net.nodes[1].value = '0000000X'
  assert.throws(() => compileNetlist(net), /binary/i)
})

for (const kind of ['Register', 'Flip-Flop', 'RAM']) {
  test(kind + ' rejects a buffered or folded gate on its clock input', () => {
    const ram = kind === 'RAM'
    const clockPin = ram ? 2 : 1
    const net = {
      nodes: [
        { id:'clock', kind:'Clock', width:1 }, { id:'one', kind:'Input', width:1, value:'1' },
        { id:'source', kind:'Register', width:1 }, { id:'buffer', kind:'Buffer', width:1 },
        { id:'both', kind:'AND', width:1 }, { id:'target', kind, width:1, ...(ram && {addressBits:1}) },
      ],
      wires: [wire('one','source'), wire('clock','source',1), wire('clock','buffer'),
        wire('clock','both'), wire('clock','both',1), wire('source','target',ram ? 1 : 0),
        ...(ram ? [wire('one','target'), wire('one','target',3)] : []), wire('clock','target',clockPin)],
    }
    const machine = compileNetlist(net,[pin('target')])
    machine.step(1)
    assert.equal(machine.read(0),0)
    machine.step(1)
    assert.equal(machine.read(0),1)
    for (const gate of ['buffer','both']) {
      net.wires[net.wires.length - 1] = wire(gate,'target',clockPin)
      assert.throws(() => compileNetlist(net), /master clock.*target/, gate)
    }
  })
}

test('a clock wired through a tunnel and a custom part port remains directly connected', () => {
  const node = (id, kind, extra = {}) => ({ id, label:id, kind, width:1, x:0, y:0, ...extra })
  const link = (source, target, input = 0) => ({ ...wire(source,target,input), points:[] })
  const cell = { version:1, name:'Cell', nodes:[node('tick','Input',{value:'0'}), node('ready','Switch',{value:'1'}),
    node('reg','Register'), node('out','Output')], wires:[link('tick','reg',1), link('ready','reg'), link('reg','out')] }
  const doc = { version:1, name:'Board', parts:[{ id:'cell', circuit:cell }], nodes:[
    node('master','Clock'), node('send','Tunnel',{label:'wire'}), node('receive','Tunnel',{label:'wire'}),
    node('chip','Subcircuit',{partId:'cell'}), node('value','Output'),
  ], wires:[link('master','send'), link('receive','chip'), link('chip','value')] }
  const { circuit } = prepareDocument(doc)
  const machine = compileNetlist(circuit,[pin('value')])
  machine.stepEdges(1)
  assert.equal(machine.read(0),1)
})

test('RAM stages address and data before commit, including aliases read by a second register', () => {
  const net = counter()
  net.nodes.push({ id: 'mem', kind:'RAM', addressBits:8, width:8, contents:{0:'01010101'} },
    { id:'we', kind:'Input', width:1, value:'1' })
  net.wires.push(wire('counter','mem'),wire('counter','mem',1),wire('clock','mem',2),wire('we','mem',3))
  net.wires[4] = wire('mem','previous')
  const machine = compileNetlist(net,[pin('previous')])
  machine.step(1)
  assert.equal(machine.read(0), 0x55)
  assert.equal(machine.readMemory('mem', 0), 0)
  machine.step(255)
  assert.equal(machine.readMemory('mem', 255), 255)
})

test('pixel and sound capture follow configured edges and frame sync presents the completed pixels', () => {
  const net = counter()
  net.nodes.push({id:'bits',kind:'Splitter',width:8})
  net.wires.push(wire('counter','bits'))
  const io = {display:{strobe:pin('clock'),frame:pin('bits',3),pixel:pin('counter')},
    audio:{clock:pin('bits',1),sample:pin('counter')}}
  const machine = compileNetlist(net, [], [], io)
  assert.equal(machine.step(20, true, true), 8)
  const frame = machine.takeFrame()
  assert.deepEqual([...frame.slice(0,8)], [1,2,3,4,5,6,7,0].map(x=>x*0x010101))
  assert.deepEqual([...machine.takeAudio()], [2,6])
  assert.equal(machine.takeFrame(), undefined)
})

test('32-bit operations retain unsigned values through downstream comparison', () => {
  const net = {
    nodes: [{id:'zero',kind:'Input',width:32,value:'0'.repeat(32)},
      {id:'max',kind:'Input',width:32,value:'1'.repeat(32)},
      {id:'not',kind:'NOT',width:32},{id:'cmp',kind:'Comparator',width:32}],
    wires:[wire('zero','not'),wire('not','cmp'),wire('max','cmp',1)],
  }
  const machine = compileNetlist(net,[pin('cmp',1)])
  assert.equal(machine.read(0),1)
})

test('a comparator on differently delayed copies of a word can pulse an asynchronous clear', () => {
  const net = {
    nodes: [
      { id:'clock', kind:'Clock', width:1 }, { id:'one', kind:'Input', width:1, value:'1' },
      { id:'msb', kind:'Input', width:32, value:'1' + '0'.repeat(31) }, { id:'word', kind:'Register', width:32 },
      { id:'delay', kind:'Buffer', width:32 },
      { id:'compare', kind:'Comparator', width:32 }, { id:'clear', kind:'NOT', width:1 },
      { id:'q', kind:'Register', width:1 },
    ],
    wires: [wire('word','delay'), wire('word','compare'), wire('word','compare',1),
      { from:pin('compare',1), to:pin('clear') }, wire('clear','q',3), wire('one','q'), wire('clock','q',1),
      wire('msb','word'), wire('clock','word',1)],
  }
  const create = () => compileNetlist(net, [pin('q')])
  const machine = create()
  machine.stepEdges(1)
  assert.equal(machine.read(0), 1)

  net.wires[2] = wire('delay','compare',1)
  assert.throws(create, /asynchronous clear/i)
})

test('live input edges settle before the next rising master clock', () => {
  const net = counter()
  net.nodes.push({id:'s',kind:'Input',width:1,value:'0'},{id:'f',kind:'Input',width:1,value:'0'})
  const machine = compileNetlist(net,[],['s','f'],{display:{strobe:pin('s'),frame:pin('f'),pixel:pin('counter')}})
  machine.setInput('s',1)
  machine.step(1)
  machine.setInput('s',0)
  machine.setInput('s',1)
  machine.setInput('f',1)
  assert.deepEqual([...machine.takeFrame().slice(0,3)], [0,0x010101,0])
})

test('RGBA export preserves each RGB24 channel and fills a short raster with opaque black', () => {
  const net = counter()
  net.nodes.push({id:'rgb',kind:'Input',width:24,value:(0x178ae3).toString(2).padStart(24,'0')},
    {id:'frame',kind:'Input',width:1,value:'0'})
  const machine = compileNetlist(net, [], ['frame'], {
    display: {pixel:pin('rgb'), strobe:pin('clock'), frame:pin('frame')},
  })
  machine.step(1)
  machine.setInput('frame',1)
  const rgba = machine.takeFrameRgba()
  assert.equal(rgba.length, 256 * 240 * 4)
  assert.deepEqual([...rgba.subarray(0,8)], [0x17,0x8a,0xe3,255,0,0,0,255])
  assert.equal(machine.takeFrameRgba(), undefined)
})

test('a fixed clock samples the held speaker level at 48 kHz', () => {
  const net = counter()
  const machine = compileNetlist(net,[],[],{clockHz:24000,audio:{clock:pin('clock'),sample:pin('counter')}})
  machine.step(2,false,true)
  assert.deepEqual([...machine.takeAudio()], [1,1,2,2])
})

test('a full width bit selector preserves unsigned arithmetic', () => {
  const nodes = [{id:'a',kind:'Input',width:32,value:'1'.repeat(32)},
    {id:'s',kind:'Input',width:1,value:'0'}, {id:'group',kind:'Bit Selector',width:32,outputBits:32},
    {id:'eq',kind:'Comparator',width:32}]
  const sim = compileNetlist({nodes,wires:[wire('a','group'),wire('s','group',1),wire('group','eq'),wire('a','eq',1)]},
    [pin('eq',1)], ['a','s'])
  assert.equal(sim.read(0),1)
  sim.setInput('s',1)
  assert.equal(sim.read(0),0)
})

test('half-edge runs transfer live inputs, registers and RAM overrides at either clock phase', () => {
  const net = counter()
  net.nodes.push({id:'ram',kind:'RAM',width:8,addressBits:8,contents:{0:'01010101'}},
    {id:'write',kind:'Input',width:1,value:'1'})
  net.wires.push(wire('counter','ram'),wire('counter','ram',1),wire('clock','ram',2),wire('write','ram',3))
  const create = () => compileNetlist(net, [pin('clock'),pin('sum'),pin('previous'),pin('ram')], ['one'])
  const original = create(), resumed = create()
  original.setInput('one', 3)
  original.stepEdges(3)
  const state = original.binaryState()
  assert.deepEqual(state, {high:true,edges:3,registers:{counter:6,previous:3},ram:{ram:{0:0,3:3}},inputs:{one:3,write:1}})
  resumed.step(20)
  resumed.restoreBinaryState(state)
  for (const count of [0,1,32,3,5]) {
    assert.equal(resumed.stepEdges(count), count)
    original.stepEdges(count)
    assert.deepEqual(resumed.binaryState(),original.binaryState())
    assert.deepEqual(resumed.readAll(),original.readAll())
    assert.equal(resumed.read(0),Number(resumed.binaryState().high))
  }
  const before = resumed.binaryState()
  for (const bad of [{registers:{}},{ram:{ram:{256:4}}},{inputs:{one:1,write:0}},{edges:-1}]) {
    assert.throws(() => resumed.restoreBinaryState({...state,...bad}))
    assert.deepEqual(resumed.binaryState(),before)
  }
})

test('bus trace records settled pins at absolute half-edges in a bounded ring', () => {
  const net = counter()
  const pins = {address:pin('counter'),data:pin('previous'),rw:pin('clock')}
  const machine = compileNetlist(net,[],[],{bus:pins})
  machine.stepEdges(100001)
  const rows = machine.takeTrace()
  assert.equal(rows.length,256)
  for (const [index,row] of rows.entries()) {
    const edge = 100001 - 255 + index, value = Math.ceil(edge/2)
    assert.deepEqual(row,{edge,address:(value%256).toString(2).padStart(8,'0'),
      data:((value-1)%256).toString(2).padStart(8,'0'),rw:String(edge%2)})
  }
  assert.deepEqual(machine.takeTrace(),[])
  const falling = compileNetlist(net,[],[],{bus:{...pins,strobe:pin('clock'),edge:'falling'}})
  falling.restoreBinaryState(machine.binaryState())
  falling.stepEdges(3)
  assert.deepEqual(falling.takeTrace().map(r=>r.edge),[100002,100004])
})

test('a resumed input-driven observer preserves its current strobe, partial pixels and audio timeline', () => {
  const net = counter()
  net.nodes.push({id:'frame',kind:'Input',width:1,value:'0'}, {id:'strobe',kind:'Input',width:1,value:'0'})
  const io = {display:{strobe:pin('clock'),frame:pin('frame'),pixel:pin('counter')},
    audio:{clock:pin('clock'),sample:pin('counter')}, clockHz:50000,
    bus:{address:pin('counter'),data:pin('previous'),rw:pin('clock'),strobe:pin('strobe')}}
  const create = () => compileNetlist(net,[],['frame','strobe'],io)
  const source = create(), resumed = create()
  source.stepEdges(3,false,true)
  source.setInput('strobe',1)
  assert.deepEqual(source.takeTrace(),[{edge:3,address:'00000010',data:'00000001',rw:'1'}])
  assert.deepEqual([...source.partialRaster()],[0x010101,0x020202])
  assert.deepEqual([...source.audioTimeline()],[2,44000,50000])
  source.takeAudio()
  resumed.restoreBinaryState(source.binaryState())
  resumed.restorePartialRaster(source.partialRaster())
  resumed.restoreAudioTimeline(source.audioTimeline())
  for (const m of [source,resumed]) {
    m.stepEdges(5,false,true)
    m.setInput('strobe',0)
    m.setInput('strobe',1)
    m.setInput('frame',1)
  }
  assert.deepEqual(resumed.takeFrame(),source.takeFrame())
  assert.deepEqual(resumed.takeAudio(),source.takeAudio())
  assert.deepEqual(resumed.takeTrace(),source.takeTrace())
})

test('frame-limited edge runs stop at the publishing phase and continue from there', () => {
  const net = counter()
  net.nodes.push({id:'bits',kind:'Splitter',width:8})
  net.wires.push(wire('counter','bits'))
  const m = compileNetlist(net,[pin('clock'),pin('counter')],[],{
    display:{strobe:pin('clock'),frame:pin('bits',3),pixel:pin('counter')}})
  assert.equal(m.stepEdges(40,true),15)
  assert.deepEqual(m.readAll(),[1,8])
  m.stepEdges(1)
  assert.deepEqual(m.readAll(),[0,8])
})

test('register and RAM enables see the previous register even if it is written first', () => {
  const net = {
    nodes: [
      {id:'clock',kind:'Clock',width:1}, {id:'switch',kind:'Input',width:1,value:'0'},
      {id:'gate',kind:'Register',width:1}, {id:'data',kind:'Input',width:32,value:'1'.repeat(32)},
      {id:'latched',kind:'Register',width:32}, {id:'ram',kind:'RAM',width:32,addressBits:1},
    ],
    wires: [wire('switch','gate'),wire('clock','gate',1),wire('data','latched'),
      wire('clock','latched',1),wire('gate','latched',2),wire('gate','ram'),
      wire('data','ram',1),wire('clock','ram',2),wire('gate','ram',3)],
  }
  const m = compileNetlist(net,[pin('gate'),pin('latched')],['switch','data'])
  m.setInput('switch',1)
  m.step(1)
  assert.deepEqual(m.readAll(),[1,0])
  assert.equal(m.readMemory('ram',1),0)
  m.setInput('switch',0)
  m.step(1)
  assert.deepEqual(m.readAll(),[0,0xffffffff])
  assert.equal(m.readMemory('ram',1),0xffffffff)
  m.setInput('data',0)
  m.step(1)
  assert.deepEqual(m.readAll(),[0,0xffffffff])
  assert.equal(m.readMemory('ram',0),0)
})
