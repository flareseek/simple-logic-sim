// Public circuit model API shared by the editor, the canvas, and consumers of circuit files.
export {
  arithmeticKinds, BIT_EXTENDER_DEFAULTS, componentScale, defaultComponentProperties, emptyCircuit,
  extensionTypes, flipFlopTypes, hasMemoryContents, isArithmetic, kinds, MAX_ADDRESS_BITS, MAX_DATA_BITS, MAX_GATE_INPUTS,
  MAX_SELECT_BITS, MAX_SIZE_PERCENT, MEMORY_DEFAULTS, MIN_SIZE_PERCENT, pinWidths, plexerChannelCount,
  partPorts, propertyDefaults, shiftTypes, supportsInputCount, supportsSelectBits, TRANSISTOR_DEFAULTS,
  type Annotation, type ArithmeticKind, type CircuitDocument, type Component, type Endpoint, type ExtensionType,
  type FlipFlopType, type GateLocation, type Kind, type MemoryContents, type NumericType, type Point, type PartDefinition, type PartPorts,
  type Rotation, type ShiftType, type TransistorType, type Wire, type WireSource, type WireTarget,
} from './model/components.ts'
export { configureExtension, configureFlipFlop, configurePins, replaceComponent, type PinProperty } from './model/component-properties.ts'
export { prepareDocument, prepareDocumentEdit, validateDocument } from './model/document.ts'
export {
  mapAnnotationPoints, moveComponents, rebasePoint, removeComponents, resizeComponent, rotateComponents, setGateLocation, setSelectBits,
  setTransistorType, translatedWirePoints,
} from './model/edits.ts'
export { formatMemoryImage, parseMemoryImage, resizeMemory } from './model/memory.ts'
export { topology } from './model/topology.ts'
export { normalizeValue } from './model/values.ts'
export { connectPins, createWire, samePin, sameWireEndpoints, terminalKey } from './model/wiring.ts'
export { canPlacePart, interfacePorts, instantiatePart, removePartDefinition, replacePartDefinition, visibleLoopNodes } from './model/subcircuits.ts'
export { sheetAt, replaceSheet, sameSheetPath, sheetDefinitionPath, sheetInputIds, sheetInstancePath, sheetNames, sheetSignals, type SheetPath } from './model/sheets.ts'
