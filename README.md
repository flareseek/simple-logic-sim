# Logicbench

Build and run digital circuits on a Canvas 2D workbench. The editor opens on an empty grid on your first visit and restores your last circuit when you return. **Examples** includes a 4-bit ripple-carry adder, three latches, a rising-edge D flip-flop, a transistor-level CMOS inverter, and a ROM-to-RAM transfer.

For a walkthrough of an edit from the canvas to the Rust engine, and a guide to where to make changes, see the [contributor architecture guide (한국어)](docs/architecture.md).

## Run locally

Install Node.js 22.18 or later and a recent stable Rust toolchain with rustup. From the project directory, run

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. The build script installs the Rust WASM target when needed and uses a matching wasm-bindgen CLI from the project or PATH. If the matching CLI is missing, it installs it under `.tools/`. To build and serve the production bundle, run `npm run build` followed by `npm run preview`.

## Build and play the NES circuit

Open **Examples → NES · NROM**, click **PRG ROM** at the lower left, and select **Import ROM image**. Choose your own `Super Mario Bros. (World).nes`, assign the top-level **PRG ROM** and **CHR ROM** sockets, and click **Import**. Press **Run** in the top toolbar. When the title appears, click the game screen in **Runtime I/O** and press **Enter** to start. Use **→** to walk and **X** to jump. **Enable sound** turns on the speaker.

The NES example opens at **Fast** with its 5,369,318 Hz board clock. Clearing **Clock (Hz)** selects **Auto**, which paces the same circuit by its frame and sound output. The NES example selects **Reset and pause at Edge 0** when you import a cartridge so the CPU reads its new reset vector on the next **Run**. With **Live signals** enabled, open the CPU subcircuit to watch its address pins change during play. **Pause** freezes the game and circuit together, **Step** advances one clock edge, and **Run** resumes play. **Play from reset** opens an independent session using the same circuit and cartridge.

The Korean workshop starts on an empty board. Build a CPU that writes a byte to RAM, extend it to execute the cartridge's startup code, then connect video, sound and a controller. A small workshop ROM lets you check a white frame and a tone on your saved board before loading your game. [Step-by-step workshop (한국어)](docs/nes/README.md) · [First ROM](docs/nes/first-rom.md) · [Editable NES circuit](examples/nes.logic.json)

## Use the workbench

- Choose a component, then click the grid to place it. Drag its body to move it. In the inspector, **Data Bits** sets the signal width from 1 to 128 bits. Clocks and LEDs have a fixed width of 1 bit.
- Choose **Rectangle** or **Line** and drag on the grid to draw. For a note, choose **Text**, click where it should start, enter one or more lines, and select **Apply**. With **Select**, drag a rectangle’s border, a line, or a note to move it. Double-click a note to edit its text. Each sheet saves its own drawings.
- **Pin bit widths**, beside the zoom controls, shows or hides a small width label at every input and output pin. For example, an 8-bit RAM with four address bits shows `4b` at its address pin, `8b` at its data pins, and `1b` at its clock and write-enable pins. The setting starts on and is remembered in this browser.
- To resize a component, choose **Select** (V), select the component, and drag a corner. The opposite corner stays in place. For an exact size, enter **Size (%)** in the inspector (50–300%, default 100%). This scales around the center. Connected wires follow the pins, and the size is saved with the circuit. To select a 1-bit input while keeping its value, click its signal monitor row.
- Select an AND, OR, NAND, NOR, XOR, or XNOR gate to set **Number of Inputs** from 2 to 32. Each input and the output use the selected data width. Existing gates default to two inputs. Disconnect any higher-numbered input pins before removing them. XOR uses odd parity for each bit.
- With **Select** (V), drag a box from empty grid space around the components you want to move. Drag any selected component to move the group and its internal wire bends together. Shift-click adds or removes a component. Ctrl+A (⌘A on Mac) selects the whole circuit. Delete removes the selection.
- Use the canvas toolbar or **Ctrl/⌘+Z** to undo an edit. **Ctrl/⌘+Shift+Z** and **Ctrl+Y** redo it. Each drag, group edit, and probe placement counts as one edit. The current file keeps up to 100 edits. Clock edges keep advancing independently of edit history.
- Select components and press **R** to rotate each one 90° clockwise around its center, or **Shift+R** to turn counterclockwise. Pin connections follow the rotation, and labels stay upright.
- **Ctrl/⌘+C** copies the selected components and drawings, along with the wires between selected components. **Ctrl/⌘+V** pastes them as a group. To choose a location, right-click the grid and select **Paste**. You can paste the same selection more than once, including after opening another circuit in the same tab.
- Right-click the canvas or use a two-finger secondary click on a trackpad. The component menu can rotate, copy, or delete the selection. The wire menu can attach a probe or delete the wire. **Shift+F10** opens the menu from the keyboard.
- Click two filled square pins to route a wire, or click the grid between pins to set bends. Pins of the same width can share a wire in any direction, including two inputs or two outputs. A hollow circle marks an inverted output or an active-low transistor gate. In **Wire** mode you can also join a pin to an existing wire or join two wires. A solid dot marks a junction. Shift-click places a bend at a crossing. Select a wire and press Delete to remove it.
- Choose **Inputs & outputs → Switch** and place it on the grid. Wire its output to an LED or a gate. With **Select** active, click the switch once for `1` and again for `0`. The circuit file saves its position and value. A switch inside a shared subcircuit sets the value for every instance of that definition.
- Click a 1-bit input to toggle it. Edit a bus in the inspector using binary digits such as `10X1`, explicit binary such as `0b0011`, or hexadecimal such as `0xAF`. Bit 0 is the least significant bit and appears at the top of a splitter or joiner. Above 32 bits, the canvas uses hexadecimal when each group of four bits is fully known, all `X`, or all `Z`. An ellipsis marks a shortened binary value. Read the full binary value in the signal monitor or select a wide gate, joiner, or tunnel to see it in the inspector.
- Choose **Buffer** under **Logic gates** to drive a 1–128-bit signal from a single input. Each `0` or `1` passes through. An unknown (`X`), high-impedance (`Z`), or unconnected input produces `X` on the affected bits.
- Choose **Controlled Buffer** to share a bus between several sources. Put one on each source and enable one at a time. The lower **EN** pin takes one bit. A high EN drives the data, a low or floating EN releases the output to `Z`, and an EN of `X` drives `X`. [Logisim controlled buffer](https://www.cburch.com/logisim/docs/2.7/en/html/libs/gates/controlled.html)
- Choose **Probe** under **Inputs & outputs** and click a wire or output pin to see the signal on the canvas and in the signal monitor. The probe follows the signal’s width (1–128 bits) and displays unknown bits as `X` and high-impedance bits as `Z`. You can also place it on empty grid space and wire it later. Adding or removing a probe preserves the clock phase and any value held by a latch.
- Choose **LED** under **Inputs & outputs** to place one square pixel. Connect its input to a 1-bit signal. It lights green for `1`, goes dark for `0`, shows an amber cross for `X`, and displays a blue `Z` for high impedance. Place LEDs two grid steps apart in each direction to build a pixel display at the default size. To drive a row from a bus, wire individual **Splitter** outputs to its LEDs.
- Choose **Tunnel** under **Wiring & bus tools** to carry a signal between distant points. Click an existing wire to attach a tunnel with that wire’s bit width, or click the grid and wire the square pin yourself. Set the same **Label** and **Data Bits** on two or more tunnels. For example, connect an input to one `DATA` tunnel and a probe to another. Labels are case-sensitive. New tunnels start unnamed, and copying a named tunnel keeps it on the same signal.
- Choose **Bit Extender** under **Wiring & bus tools** to convert between two bus widths. Set **Input Bits** and **Output Bits** independently from 1 to 128. The default sign-extends 8 bits to 16. **Zero** and **One** fill the high bits with a constant, **Sign** repeats the most significant input bit, and **Input** uses the extra 1-bit pin at the top. A narrower output keeps the low bits. For example, sign-extending `10X1` to 8 bits gives `111110X1`.
- Choose **Transistor** under **Wiring & bus tools**. With the symbol facing right, wire the source on the left, the drain on the right, and the 1-bit gate above or below. **P-type** (the default, marked by a bubble) passes the source when the gate is `0`. **N-type** passes it when the gate is `1`. The other gate level leaves the drain at high impedance (`Z`). **Data Bits** sets the source and drain width from 1 to 128.
- On a shared wire, drivers that agree produce their common value. A released driver (`Z`) yields to other drivers. A bit reads `Z` when every driver releases it or there are no drivers. Competing `0` and `1` drives or an unknown drive produce `X` on that bit. Open **Examples → CMOS inverter** and toggle **A** to see two transistors take turns driving **Q**. [Logisim transistor reference](https://www.cburch.com/logisim/docs/2.7/en/html/libs/wiring/transist.html)
- **Step** settles the current inputs, toggles all clocks together, and settles the circuit again. The numeric **Run** settings target 1–4096 edges per second (default 2). Two edges make one full clock cycle. **Pause** brings the schematic and signal monitor up to the current edge. A repeating feedback state pauses execution and highlights the affected gates.
- Select **Fast** to simulate clock edges in batches. Enter a target in **Clock (Hz)** and press Enter. This field counts **full cycles per second**. For a 1.789773 MHz master clock, enter `1789773`. You can change the target while running. The circuit file and browser draft remember it. The speaker and raster follow the circuit clock, and complex circuits can run below the target. Clear the field to restore **Auto**, which paces playback from the active speaker or raster and otherwise runs as fast as the simulator allows.
- To watch a running circuit at higher speeds, select **Fast** and check **Live signals** beside the zoom controls. For example, set **Clock (Hz)** to `1000000` to target 1 MHz. The wires, LEDs and signal monitor show settled values up to 30 times per second. Pulses between screen updates can be missed. **Pause** shows the final settled state. The browser remembers the display preference.
- If the engine fails to start, **Retry** loads it again. If it stops during use, **Restart** keeps your circuit, current inputs and undo history, and resets the clock and stored signals.
- Scroll with two fingers to pan in any direction. Pinch to zoom around the pointer. With a mouse, use Ctrl+wheel to zoom or Shift+wheel to scroll horizontally. Space-drag also pans, and F fits the whole circuit. V selects, W wires, and H pans.
- **New**, **Open** and **Examples** each open a separate project. Use **Projects** in the top toolbar to return to an earlier board. In the same tab, returning to a project restores its undo history, open sheets and canvas position. Its simulation starts again at edge 0.
- In **Projects**, the green background marks the current project. To remove a project from this browser, select the trash icon beside its name and confirm. Deleting the current project opens another saved project, or an empty circuit if the list is empty.
- The editor automatically saves each project and its subcircuits in this browser. When the footer shows **Saved in this browser**, you can close the tab and resume the last active project on your next visit. Editing a direct example link saves it as a separate project.
- **Save** downloads a versioned `.logic.json` file containing the layout, input settings and routed connections. **Open** validates the file, starts clocks low and recomputes from unknown internal signals. Moving a component preserves its live signals. Renaming a tunnel updates its connections immediately.

### Place display and controller ports

In the component library under **Runtime I/O**, choose **Add display pins** and click the grid. Wire a 24-bit RGB value to **Pixel**, a one-bit rising sampling edge to **Pixel strobe**, and a one-bit frame boundary to **Frame sync**. The 256×240 display appears in the inspector. Choose **Add controller** and click the grid to place its 8-bit input. Wire that output to the circuit and select **Focus controller** to drive it from a keyboard or standard gamepad.

Each action adds its ports and connects the device in one undoable edit. The project saves those connections. To bind devices to signals already in the circuit, or to change a binding, use **Configure** in the inspector’s **Runtime I/O** section.

For an existing pixel bus, **Configure → Pixel display** also accepts 1–8 bits of grayscale, RGB565 or RGB888. Pixels scan left to right, top to bottom. A rising frame sync presents the previous frame and starts a new one. A simultaneous pixel strobe writes the first pixel of the new frame. Unwritten pixels appear black and an unknown pixel appears magenta.

Controller bits 0–7 correspond to A, B, Select, Start, Up, Down, Left and Right. The default keys are X, Z, either Shift, Enter and the four arrows. To customize them, open **Runtime I/O → Configure**, choose an 8-bit **Controller input**, click the key beside a bit, and press the key you want. For example, assign **W** to **bit 4 (Up)**, then click **Apply**. With **Focus controller** selected, holding W drives `00010000`. Assigning a key already in use moves it to the selected bit. You can clear individual bindings or restore the defaults. The circuit file stores the applied mapping.

The controller and the display both accept input while focused. Losing focus releases all buttons. Live button presses affect the simulation independently of the saved input value and Undo history.

### Play a circuit through the speaker

Open **Examples → Square-wave speaker**, click **Enable sound** in the inspector, choose a speed, and press **Run**. The six toggle flip-flops divide the sample clock by 64. At the numeric **4096 Hz** setting, the clock rises 2,048 times per second and the example plays a 32 Hz tone. In **Fast**, a **Clock (Hz)** target of `48000` produces 750 Hz and `96000` produces 1,500 Hz. Very slow speeds can produce individual clicks. Click the **Tone enable** switch to silence it.

To connect your own APU, choose **Runtime I/O → Add speaker** and click the main board. Wire your mixer's unsigned output to **Audio sample** and a 1-bit strobe to **Sample clock**. Each rising strobe captures one settled value. With an explicit clock target or a numeric speed, the speaker holds that value until the next strobe, so the pitch follows the circuit clock. In **Fast → Auto**, the speaker plays the captured samples at 48,000 mono samples per second.

The sample port defaults to 8 bits. For a buzzer, set its **Data Bits** to 1 and wire in your square wave. **Configure → Speaker** can also bind existing 1–8-bit signals directly. The input range scales to the full playback range, and a sample containing `X` or `Z` plays as silence. Speaker connections are saved with the board. Sound starts muted when you open it.

### Trace a bus or stop on a signal

Choose **Runtime I/O → Configure → Bus trace** and select the address, data and read/write signals. A high direction bit means read. Choose a strobe and rising or falling edge to capture each transaction, or leave it at **Every clock edge**. The table shows the latest 256 samples, including unknown and floating values. **Pause on bus access** accepts an address plus an optional access direction and data value. For example, enter `0x2000` and choose **Write** to inspect the first CPU write to that PPU register.

For instruction stepping, connect the CPU's instruction-start output under **Pause on signal** and select **Rising edge**. Run again to stop on the next instruction. The same control supports falling edges and changes to a multi-bit value. Step, regular Run and Fast all sample the same settled signals. Changing observer settings starts a fresh capture and preserves the machine's clock and memory. The circuit file saves the connections and break conditions.

## Reusable subcircuits

1. Choose **New subcircuit**, enter a name, and click **Create**. A blank editing tab opens and the part is added to the current sheet’s library. You can create nested parts the same way.
2. Build the circuit in its tab. Its **Input** and **Output** components become the part’s pins. Give each input a unique label, do the same for the outputs, and set each port’s **Data Bits**. Return to the parent, choose the part under **Subcircuits**, and click the grid to place an instance. The library’s **Edit** button reopens the definition even before its first placement.
3. With **Select** active, double-click a placed instance, or choose **Edit subcircuit** in the inspector. Its tab opens on the same editable canvas. Place components, draw wires, and change properties with the usual tools. Double-click an instance inside this sheet to open the next level.

An instance tab shows that instance’s live signals. Editing a shared definition updates every instance that uses it, including instances on other sheets. For example, changing an ALU’s carry wire changes the wiring of both ALUs, while their inputs and register values stay independent. **Save** from any tab downloads the main board and all its subcircuits in one `.logic.json` file, including empty, unfinished, and unplaced parts.

Pasting an instance back into the same library uses its current definition and reconnects copied wires by port ID. If a wired port was removed or its width changed after copying, Paste keeps a copy of the original definition so those wires still connect.

To delete a definition, use the trash button beside its name in the parent sheet’s **Subcircuits** list. Confirming removes the definition, its placed instances, and their connections. **Undo** restores them together. To remove just one instance, select it on the canvas and press **Delete**.

To reuse a circuit from another file, choose **Import subcircuit**, select its saved `.logic.json`, and click the grid to place it. For an external copy of a part, select an instance and choose **Save part source**. **Update all instances** imports a modified source file. Renaming or reordering port components preserves their connections. Disconnect a port in its parent before removing it or changing its width.

The compiler connects each port directly to its driving signal, preserving four-state values and clock timing across nesting. Hierarchies support up to 64 levels and a combined one million components and wires after expansion.

## Buffer examples

- In **Examples → Shared bus with controlled buffers**, A drives `1010`. Turn **Enable A** off to release the bus (`ZZZZ`), then turn **Enable B** on to drive `1100`. Turning A back on while B is enabled gives `1XX0` because the middle two bits disagree.
- In **Examples → Buffered bus receiver**, the 8-bit input starts at `0xA5`. Set **Drive enable** to 0. **Raw bus** reads `ZZZZZZZZ` and **Received byte** reads `XXXXXXXX`. Set it back to 1 to see the data and its two end bits again.
- In **Examples → Buffered clock pipeline**, press **Step** once. Q1 captures `1010` and Q2 holds `0000`. Change **Data** to `0011` while the clock is high. Both outputs hold through the next falling edge. On the following rising edge, Q1 captures `0011` and Q2 captures the previous `1010`.

## Plexers

Place a part from **Plexers** and connect its select input at the bottom. On a right-facing part, the numbered channels run from 0 at the top downwards. For the first three parts, **Select Bits** sets the number of channels from 2 (1 select bit) to 128 (7 select bits).

| Part | Output |
| --- | --- |
| Multiplexer | Routes the selected input to one output. **Data Bits** sets the width of each channel. |
| Demultiplexer | Routes one input to the selected output and drives every other output to zero. |
| Decoder | Drives the selected output to 1 and every other output to 0. |
| Bit Selector | Splits one input into groups of **Output Bits** and outputs the selected group. Group 0 begins at the least significant bit. Positions beyond the input read as zero. |

For example, with **Data Bits** set to 8 and **Output Bits** set to 3, a Bit Selector fed `11010101` produces `101`, `010`, `011`, or `000` for select values 0 through 3. [Logisim Bit Selector reference](https://www.cburch.com/logisim/docs/2.7/en/html/libs/plexers/selector.html)

When a select bit is `X` or `Z`, each output bit keeps the value shared by all possible selections. For example, a MUX choosing between `1010` and `1011` with an unknown select produces `101X`.

## Arithmetic

The eight **Arithmetic** parts default to 8 data bits and support widths from 1 to 128. On a right-facing binary part, the upper left pin is operand A and the lower left pin is B.

| Part | Operation and outputs |
| --- | --- |
| Adder / Subtractor | Compute A + B + carry-in or A − B − borrow-in. The right pin gives the result and the bottom pin gives the unsigned carry or borrow. |
| Multiplier | Computes the unsigned product A × B plus the top input. The right pin gives the low word and the bottom pin gives the high word. Two 128-bit words can carry the complete 256-bit result. |
| Divider | The top input and A form the upper and lower halves of the unsigned dividend. Divide by B to get the low word of the quotient on the right and the remainder below. A zero divisor is treated as one. |
| Negator / Absolute | Compute two’s-complement negation or absolute value at the chosen width. The most negative input keeps its bit pattern for both operations. |
| Comparator | Set **Numeric Type** to unsigned or signed (two’s complement). The three one-bit outputs, top to bottom, represent A > B, A = B and A < B. |
| Shifter | Wire the data to the upper input and the distance to the lower input. **Shift Type** offers logical left/right, arithmetic right and rotate left/right. An 8-bit shifter takes a 3-bit distance. |

The top input of an Adder, Subtractor, Multiplier or Divider defaults to zero when disconnected or when all of its bits are at high impedance (`Z`). Connect the carry or borrow output of a low-word stage to the top input of the next stage to extend addition or subtraction. [Logisim arithmetic reference](https://www.cburch.com/logisim/docs/2.7/en/html/libs/arith/index.html)

## Memory

- **Flip-Flop** stores one bit and provides Q and its complement. Choose D to capture data, T to toggle when T is high, JK to set, reset, or toggle, or SR to set or reset. Asserting S and R together on a rising edge produces `X`.
- **Register** captures 1–128 data bits on a rising clock edge. EN low holds the previous word. Leaving EN disconnected enables capture. An active-high CLR clears a register or flip-flop immediately.
- **RAM** and **ROM** use 1–24 address bits and 1–128 bits per word. The output follows the address immediately. RAM writes its data input on a rising edge when WE is high. An address containing `X` or `Z` reads as unknown and cannot select a word for writing.
- Select **Edit contents** on ROM or **Edit initial contents** on RAM. Enter one hexadecimal address and word per line, such as `0A: 2F`. Use `0b10X1` for a binary word with individual unknown bits. Unlisted words start at zero. Editing a RAM word in this image updates that address and preserves live writes elsewhere.
- The file stores these initial images. Reopening it starts flip-flops and registers at zero and restores RAM to its initial image. Changing RAM dimensions also reloads its initial image.

Open **Examples → ROM to RAM** and click **Step**. The first rising edge copies `0x2A` from ROM into RAM at address zero. Change **Address** to `01` to read a different word and advance to the next rising edge to write it.

### Import a binary or NES cartridge

Select a ROM or a subcircuit on the board, then choose **Import ROM image** in the inspector. When you open the importer inside a placed part, you can choose a PRG and a CHR on different sheets of the board. The memory pickers include placed subcircuit definitions at every nesting level. For example, **Cartridge slot › Memory board › Program** selects the Program ROM inside the shared Memory board definition of Cartridge slot. All instances that use this definition receive its initial image. Each instance keeps its own writable RAM while the simulation runs.

A raw binary loads one byte per address into the chosen 8-bit ROM starting at zero. Set **Address Bits** to provide enough capacity. Import clears the remaining words. **Save** embeds the bytes in the circuit file.

For a mapper 0 iNES 1.0 `.nes` cartridge, select the PRG and CHR targets in the dialog. Both need 8 data bits. A 32 KiB PRG ROM uses CPU A0–A14. A 16 KiB PRG ROM can use CPU A0–A13, or A0–A14 with the imported bank repeated across both halves. Select this PRG output when the CPU accesses $8000–$FFFF. CHR uses PPU A0–A12 and a separate 8 KiB ROM, or RAM when the header declares zero CHR banks. The dialog reports the nametable mirroring for wiring the PPU. It skips any 512-byte trainer. PRG and CHR are replaced together and a single **Undo** restores both images. [iNES file format](https://www.nesdev.org/wiki/INES) · [NROM address map](https://www.nesdev.org/wiki/NROM)

To boot the cartridge, select **Reset and pause at Edge 0** and click **Import**, then press **Run**. This option starts checked when a display or controller is configured. Leave it unchecked to preserve the current edge and register values while testing a memory circuit.

### Raster and controller example

Open **Examples → Raster & controller**, select **Fast** under simulation speed, and click **Run**. The Runtime I/O display in the inspector shows eight vertical color bars. Click **Focus controller** and hold **X** (controller A) to reverse the colors. Releasing X restores the original order. A standard gamepad’s A button drives the same bit.

The **Raster timing** subcircuit advances a 16-bit address on the falling edge of the pixel clock. Addresses `0000`–`EFFF` supply 256 pixels on each of 240 visible rows. The next 16 rows form the blanking interval. **Color bars** combines address bits 5–7 with controller A to select a word from its RGB565 palette ROM. **CPU enable ÷3** rises once every three pixel clocks, sampling the scan address and palette word in the bus trace. [Example circuit](examples/raster-controller.logic.json)

## Gate-built storage examples

To try the latch, open **Examples → NAND latch**. Its active-low set input initially holds Q high. Toggle set to 1, then reset to 0 and back to 1. Q holds low after reset is released.

Open **Examples → Gated SR latch**, or append `?example=gated-sr` to the workbench URL. The example starts with the upper input **S (Set)** at 1 and the lower input **R (Reset)** at 0. Press **Step** to raise the clock. The upper output **Q** becomes 1 and the lower output **Q̅** becomes 0. With the clock high, setting S to 0 and R to 1 reverses the outputs. With the clock low, the latch holds its last value. Asserting both inputs while the clock is high drives both outputs low. If the clock then drops and releases both controls together, the stored bit becomes `X`. Assert just one control while the clock is high to recover a known value.

To compare **D latch** and **D flip-flop**, open either from **Examples** and press **Step** once. Each starts with D at 1, so Q becomes 1 on the first rising edge. Toggle D to 0 while the clock is still high. The latch's Q drops immediately. The flip-flop's Q stays at 1 through the falling edge and captures 0 on the next rising edge.

## Implementation

The browser-independent Rust crate represents each bus with two 128-bit masks that encode `0`, `1`, `X` and `Z` per bit. It compiles per-pin fan-out when topology changes. Propagation runs in simultaneous rounds and retains its position between work slices. The Worker runs the same Rust core through wasm-bindgen and returns changed signals and feedback diagnostics. The TypeScript editor owns coordinates and routes.

## Verify and measure

```sh
cargo test
npm test
npm run bench -- results.json
npm run bench:runtime
```

The browser tests and benchmarks use headless Chromium. Set `CHROME_PATH` to a Chrome or Chromium executable if it is outside the detected locations. The browser suite draws all 48 connections of a four-stage adder, saves and reopens it, and checks all 512 input combinations. It also covers latch retention, clock steps, oscillation recovery, long propagation chains, mixed unknown bits, and invalid imports.

The benchmark runs sparse and dense workloads at 1,000, 10,000 and 100,000 logic gates. It records circuit preparation, evaluations per edge, Worker compute time, and delivery to a browser frame. [Measurement method and recorded baseline](bench/README.md)
