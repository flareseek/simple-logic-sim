# CPU 버스 만들기

마리오가 패드의 오른쪽 버튼을 읽을 때도, 스프라이트 256바이트를 PPU로 보낼 때도 CPU는 메모리 주소를 사용한다. 주소를 보고 어떤 부품이 응답해야 하는지 결정하는 회로가 **CPU memory map**이다. 먼저 2절에서 RAM에 한 바이트를 쓰고 PRG ROM을 읽을 버스를 만든다. 이 버스로 첫 프로그램을 실행한 뒤 3~5절에서 패드와 DMA를 연결한다.

## 1. 네 실습판 준비하기

분주기를 완성했다면 [2절](#2-주소에-따라-읽을-부품-고르기)부터 시작한다. 완성 부품과 배선을 대조하려면 아래 명령으로 독립 실습판을 만든다.

```sh
mkdir -p /tmp/nes-lab
node scripts/nes/build.mjs timing /tmp/nes-lab/timing.logic.json
node scripts/nes/build.mjs bus /tmp/nes-lab/bus.logic.json
node scripts/nes/build.mjs pad /tmp/nes-lab/pad.logic.json
node scripts/nes/build.mjs dma /tmp/nes-lab/dma.logic.json
```

1. **Open**으로 `timing.logic.json`을 연다. 생성한 단독 실습판에서는 `clk` 자리에 **Clock**이 있고 초기값은 0이다. **Step**을 한 번 누르면 상승 에지, 다시 한 번 누르면 하강 에지가 된다.
2. 2비트 Register `phase`가 한 사이클마다 `00 → 01 → 10 → 00`으로 바뀌는지 본다. `phase = 10`일 때만 `cpuTick = 1`이다. 다음 상승 에지에서 CPU가 이 1을 샘플하고, 분주기는 동시에 `phase`를 0으로 되돌린다. 분주기를 손으로 배선하는 순서는 시작 안내서 2절에 있다. [첫 세 사이클 만들기](README.md#2-빈-작업대에서-첫-세-사이클-만들기)

## 2. 주소에 따라 읽을 부품 고르기

**New**로 빈 최상위 보드를 열고 아래 핀을 놓는다. 괄호는 각 핀의 비트 수다. CPU는 16비트 주소로 상대 부품을 고르고 8비트 데이터 선으로 한 바이트를 주고받는다.

| 방향 | 지금 만들 핀 |
| --- | --- |
| Input | `clk(1), cpuTick(1), cpuAddr(16), dataIn(8), write(1), ppuData(8), prgData(8)` |
| Output | `cpuData(8), stall(1), ppuReg(3), ppuRead(1), ppuWrite(1), prgAddr(15), cpuAccess(1)` |

**여기서 한 사이클**은 **Select**(V)로 1비트 Input `clk`를 두 번 클릭해 `0 → 1 → 0`으로 만드는 것이다. 부모 보드에 이 버스를 꽂으면 부모의 Clock이 이 입력을 구동한다. 지금은 입력 하나씩 직접 클릭하고, 여러 비트인 값은 Inspector에 `0x0200`처럼 입력한다. 하위 시트로 시작했다면 부모에서 부품을 배치하고 **Save part source**로 꺼낸 파일을 **Open**해 단독으로 시험한다.

첫 프로그램은 아래 표의 작업 RAM과 카트리지 PRG ROM을 사용한다. PPU 레지스터 주소까지 먼저 구분해 놓고, `$4000`번대 장치는 3~5절에서 추가한다.

| CPU 주소와 동작 | 선택할 장치 | 실제 부품에 전달할 값 |
|---|---|---|
| `$0000–$1FFF` | 작업 RAM 2 KiB | 주소의 하위 11비트 |
| `$2000–$3FFF` | PPU 레지스터 | `ppuReg`에 하위 3비트 |
| `$4000–$4013`, `$4015`, `$4017` 쓰기 | APU | `apuReg`에 하위 5비트, `apuWrite`에 쓰기 펄스 |
| `$4014`에 쓰기 | OAM DMA 시작 | 쓴 바이트가 복사할 페이지 번호 |
| `$4015` 읽기 | APU 상태 | `apuStatus` 8비트 |
| `$4016` 읽기 또는 쓰기 | 컨트롤러 1 | 읽을 때 bit 0에 버튼, 쓸 때 bit 0에 strobe |
| `$8000–$FFFF` | 카트리지 PRG ROM | `prgAddr`에 하위 15비트 |

1. **Splitter**를 놓고 기본 4비트인 **Data Bits**를 16으로 바꾼 뒤 위에서 만든 `cpuAddr`를 연결한다. **Joiner**를 놓고 **Data Bits = 3**으로 바꾼다. Splitter의 출력 13, 14, 15를 Joiner의 입력 0, 1, 2에 차례로 연결한다. 기본 방향에서 맨 위가 비트 0이다.
2. 3비트 **Comparator** 두 개로 Joiner의 값이 0인지, 1인지 검사한다. 0이면 RAM을 선택하고, 1이면 PPU를 선택한다. 예를 들어 `$2006`은 상위 세 비트가 `001`이고 하위 세 비트가 `110`이다. 따라서 PPU의 6번 레지스터다.
3. 8비트 **RAM**을 놓고 **Address Bits**를 11로 설정한다. 주소 Input의 아래 11비트를 RAM의 주소 입력에 연결한다. 이 핀은 **Bit Extender**의 Input Bits를 16, Output Bits를 11로 설정하여 만들 수도 있다. 주소가 11비트이므로 RAM은 2¹¹ = 2,048개의 서로 다른 바이트를 담는다.
4. Off인 Switch를 임시 `busy`로 놓는다. `cpuAccess = cpuTick AND NOT busy`, `stall = NOT cpuAccess`, `reading = cpuAccess AND NOT write`, `writing = cpuAccess AND write`를 만든다. RAM의 WE에 `writing AND RAM선택`, CLK에 `clk`, D에 8비트 `dataIn`을 연결한다. `cpuAccess`와 `stall`은 같은 이름의 Output에도 잇는다.
5. 8비트 **Multiplexer** 세 개를 놓는다. 아래에서 `MUX(선택, 입력0, 입력1)`은 선택이 1일 때 입력1을 내보낸다. 첫째는 `MUX(PPU선택, 8비트 상수 0, ppuData)`, 둘째는 `MUX(RAM선택, 첫째 출력, RAM.Q)`, 셋째는 `MUX(주소 bit 15, 둘째 출력, prgData)`다. 셋째 출력을 `cpuData`에 연결한다. 5절에서 I/O 읽기 데이터를 첫째 MUX의 입력0에 넣는다. 여러 비트 상수는 Address Bits 1인 ROM의 주소를 0에 연결하고, 주소 0에 원하는 값을 넣어 만든다.
6. 위 3번처럼 Bit Extender의 Input Bits를 16으로 하고 Output Bits를 각각 3, 15로 정해 `ppuReg`, `prgAddr`에 연결한다. `ppuRead = PPU선택 AND reading`, `ppuWrite = PPU선택 AND writing`을 출력한다. 주소선을 잘라 만든 값은 항상 보이고, 읽기·쓰기 펄스는 해당 부품을 선택한 CPU 주기에만 나온다.

### 같은 RAM을 다른 주소에서 읽어 보기

1. `clk=0`, `cpuTick=1`, `write=1`, `cpuAddr=0x0200`, `dataIn=0xA5`로 놓는다. **Select**(V)로 **`clk` Input 몸체**를 한 번 클릭한다. `clk`가 1이 되는 순간 RAM에 `$A5`가 저장된다. 같은 Input을 한 번 더 클릭해 0으로 내린다.
2. `write=0`으로 내린다. `cpuData`에 `10100101`이 보여야 한다. `$00`이라면 `cpuAccess=1`인지 본 뒤 1번을 반복하면서 RAM의 WE가 1일 때 CLK가 0에서 1로 바뀌는지 확인한다. 주소를 `0x0A00`, `0x1200`, `0x1A00`으로 차례로 바꾼다. 클록을 그대로 두어도 네 주소의 하위 11비트가 모두 `$200`이라 같은 바이트가 나온다. 이를 *미러링*이라고 한다.
3. `ppuData=0x77`, `cpuAddr=0x200E`로 바꾼다. `ppuReg=110`, `ppuRead=1`, `cpuData=01110111`이 된다. 주소를 `0x2006`으로 바꿔도 결과가 같다. `write=1`로 올리면 `ppuRead=0`, `ppuWrite=1`로 바뀐다.
4. `write=0`, `prgData=0x5A`, `cpuAddr=0xFFFC`를 입력한다. `prgAddr=$7FFC`, `cpuData=$5A`를 확인한다. 이 주소에서 CPU가 시작 위치의 하위 바이트를 읽는다. 완성 NES에서는 카트리지 PRG ROM의 출력이 `prgData`로 들어온다.
5. `cpuTick`을 0으로 바꾼다. `cpuAccess=0`, `stall=1`이다. CPU의 Register가 다음 상승 에지에서 대기하는 조건이다.

이 시트를 `My memory bus`로 이름 붙여 **Save**한다. 이제 [CPU 1~3절](cpu.md)에서 두 명령을 실행하는 CPU를 만든다. [첫 ROM 1절](first-rom.md#1-cpu와-버스로-ram-한-칸에-42-쓰기)에서 이 버스와 CPU를 연결해 RAM의 `$0010`에서 42를 읽었으면 아래 3절로 돌아온다.

## 3. 패드의 버튼 여덟 개를 선 하나로 읽기

패드는 현재 버튼을 8비트 값으로 제공한다. CPU가 `$4016`에 1, 이어서 0을 쓰면 그 순간의 버튼이 보관된다. CPU는 `$4016`을 여덟 번 읽어 A부터 Right까지 차례로 받는다. 버튼이 눌렸으면 1이다.

1. **New**로 빈 최상위 보드를 열고 Input `clk(1), buttons(8), read(1), write(1), d0(1)`와 Output `serial(1)`을 만든다. 1비트 Register `strobe`, 8비트 Register `latched-buttons`를 놓는다. `strobe`의 D에 `d0`, EN에 `write`를 연결한다. 클록은 공통 `clk`를 쓴다.
2. 8비트 Register 앞에 MUX를 둔다. 입력 1에는 `buttons`를 연결한다. 입력 0에는 `latched-buttons`의 비트 1–7을 새 비트 0–6으로 한 칸씩 옮기고 새 비트 7에 상수 1을 붙인 값을 연결한다. 이 배선은 **Splitter**와 **Joiner**로 만들 수 있다.
3. MUX 선택은 `strobe OR (write AND d0)`다. 이것이 1이면 여덟 비트를 한꺼번에 저장한다. 0일 때 `read=1`이면 한 칸 옮긴 값을 저장한다. 따라서 8비트 Register의 EN에는 `선택 OR read`를 연결한다.
4. `serial` 출력은 `strobe=1`일 때 현재 `buttons`의 bit 0, `strobe=0`일 때 저장한 Register의 bit 0을 보낸다. 버스 회로에서는 이 1비트를 8비트로 0 확장하여 `$40`과 OR한다. 그래서 CPU는 버튼을 하나 읽을 때 `$40` 또는 `$41`을 받는다.

### 버튼 조합 $89 검사하기

1. 내 패드 시트에서 `buttons=0x89`(`10001001`), `write=1`, `d0=1`을 설정한다. **Select**로 `clk`를 두 번 클릭해 한 사이클(`0 → 1 → 0`) 진행한다.
2. `write`는 1인 채 `d0=0`으로 바꾸고 한 사이클 진행한다. 이제 `write=0`, `buttons=0x42`, `read=1`로 바꾼다. 새 버튼을 눌렀어도 앞에서 보관한 `$89`를 다 읽을 수 있다.
3. **지금 보이는 serial을 먼저 기록한 다음** 한 사이클 진행한다. 이를 여덟 번 반복한다. 첫 사이클부터 누르고 기록하면 두 번째 버튼부터 읽게 된다.

| 읽기 순서 | 1 (A) | 2 (B) | 3 (Select) | 4 (Start) | 5 (Up) | 6 (Down) | 7 (Left) | 8 (Right) | 9번째 이후 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| serial | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 1 | 1 |

이 패드를 `My pad`로 **Save**한다. 메인 버스 안에서는 `cpuAccess AND write AND (주소 = $4016)`이 패드의 write를 대신한다. 읽기 신호에는 같은 조건에서 write를 반전한 값을 쓴다. 다른 주소를 읽는 동안에는 시프트가 멈춘다.

## 4. OAM DMA로 256바이트 옮기기

OAM은 PPU가 스프라이트 위치와 모양을 기억하는 메모리다. CPU가 `$4014`에 `$02`를 쓰면 DMA가 `$0200–$02FF`의 256바이트를 PPU로 복사한다. 그동안 CPU의 `stall`은 1이 되고 DMA가 주소 버스를 사용한다.

1. 패드 파일을 저장한 뒤 **New**로 빈 최상위 보드를 열고 Input `clk(1), cpuTick(1), start(1), pageIn(8), busData(8)`와 Output `busy(1), address(16), put(1), byte(8)`를 만든다. 다음 표 왼쪽의 Register 일곱 개를 놓고 모든 CLK에 `clk`를 연결한다. CLR은 기본 0으로 둔다. 표에서 이름만 쓴 레지스터는 그 Q 출력을 뜻한다.
2. 2비트 Comparator로 `ready = (alignment = 0)`를 만든다. 1비트 게이트를 사용해 `transfer = active AND cpuTick AND ready`, `get = transfer AND NOT put-phase`, `put = transfer AND put-phase`를 만든다. GET은 RAM의 바이트를 읽는 주기, PUT은 보관한 바이트를 PPU로 보내는 주기다. 8비트 Comparator로 마지막 번호를 찾아 `end = put AND (byte-index = $FF)`를 만든다.
3. 아래 표대로 각 Register의 D와 EN에 연결한다. 덧셈은 해당 레지스터와 같은 폭의 **Adder**로 한다. 2비트에서 3을 더하면 1을 뺀 값과 같아서 정렬 대기를 한 주기 줄일 수 있다.

| Register와 폭 | D | EN |
|---|---|---|
| active (1) | start | start OR end |
| source-page (8) | pageIn | start |
| cpu-parity (1) | NOT cpu-parity | cpuTick |
| alignment (2) | MUX(start, alignment + 3, MUX(cpu-parity, 1, 2)) | start OR (cpuTick AND NOT ready) |
| put-phase (1) | NOT put-phase | transfer |
| read-latch (8) | busData | get |
| byte-index (8) | byte-index + 1 | put |

4. `busy`에는 active, `byte`에는 read-latch, `put`에는 위의 PUT 신호를 연결한다. 8비트 Splitter 두 개와 16비트 Joiner로 `address`를 만든다. Joiner의 비트 0–7은 byte-index, 8–15는 source-page다. 마지막 PUT에서는 index가 `$FF → $00`으로 돌아오고 active가 0이 되어 다음 전송을 준비한다. 한 번의 전송에는 256회 GET과 256회 PUT에 정렬 대기 한두 주기를 합쳐 513 또는 514 CPU 주기가 걸린다.

### 첫 두 바이트의 복사 따라가기

내 DMA 시트를 **Save**하고 **Open**으로 다시 열어 Edge 0에서 시작한다. `cpuTick=1`로 두면 이 실습에서 clk 한 사이클이 CPU 한 주기에 해당한다. 초기 parity는 0이다. 각 행에서 입력을 먼저 바꾸고 한 사이클 진행한 **뒤** 오른쪽 출력을 본다.

| 순서 | 바꿀 입력 | busy | address | put | byte |
|---|---|---:|---|---:|---|
| 1. 시작 주소 저장 | `pageIn=0x02`, `start=1`, `busData=0xA5` | 1 | `$0200` | 0 | `$00` |
| 2. 정렬 대기 | `start=0` | 1 | `$0200` | 0 | `$00` |
| 3. 첫 바이트 읽기 | 그대로 | 1 | `$0200` | 1 | `$A5` |
| 4. 첫 바이트를 PPU에 쓰기 | `busData=0x3C` | 1 | `$0201` | 0 | `$A5` |
| 5. 두 번째 바이트 읽기 | 그대로 | 1 | `$0201` | 1 | `$3C` |
| 6. 두 번째 바이트를 PPU에 쓰기 | 그대로 | 1 | `$0202` | 0 | `$3C` |

3번 행에서 보이는 `put=1`은 다음 상승 에지에 쓸 준비가 됐다는 뜻이다. 4번 행에서 입력을 먼저 바꾸어도 PPU에 보내는 첫 바이트는 읽기 Register에 보관된 `$A5`다. 완성 보드에서는 `put`을 `bus.dmaWrite`, `byte`를 `bus.dmaData`를 거쳐 PPU에 연결한다.

직접 만든 DMA 파일을 저장한 뒤 아래 마지막 인자를 실제 경로로 바꿔 실행한다. 두 가지 시작 parity에서 각각 256바이트를 읽고 쓰는지, 마지막 주소 `$02FF`를 쓴 직후 CPU에 버스를 돌려주는지 확인한다. [버스 배선 코드](../../scripts/nes/bus.mjs) · [공개 핀 검사 코드](../../tests/nes-bus.mjs)

```sh
npm run wasm
node tests/nes-bus.mjs dma /tmp/nes-lab/my-dma.logic.json
```

## 5. 내 버스 시트 완성하기

2절에서 저장한 **버스 부품 파일** `My memory bus`를 **Open**하고 `My full bus`로 이름을 바꾼다. 왼쪽 **Import**로 패드와 DMA 파일을 하나씩 가져와 놓는다. Input 두 개 `buttons(8), apuStatus(8)`와 Output 여섯 개 `dmaWrite(1), dmaData(8), apuReg(5), apuWrite(1), traceData(8), readCycle(1)`를 추가한다. 2절에서 만든 핀은 그대로 사용한다. 아래 표는 완성한 버스의 핀 목록이다. 부모에서 배선할 때는 각 핀의 Label을 확인한다.

| 방향 | 핀 이름과 폭 |
| --- | --- |
| Input | `clk(1), cpuTick(1), cpuAddr(16), dataIn(8), write(1), buttons(8), ppuData(8), prgData(8), apuStatus(8)` |
| Output | `cpuData(8), stall(1), ppuReg(3), ppuRead(1), ppuWrite(1), dmaWrite(1), dmaData(8), prgAddr(15), apuReg(5), apuWrite(1), traceData(8), readCycle(1), cpuAccess(1)` |

1. **사용할 주소를 먼저 고른다.** 16비트 MUX의 입력 0에 `cpuAddr`, 입력 1에 `DMA.address`, 선택에 `DMA.busy`를 연결한다. 이 출력을 `addr`라고 부른다. 2절에서 `cpuAddr`에 직접 연결했던 Splitter와 Bit Extender들을 모두 이 MUX 출력으로 옮긴다. 임시 busy Switch의 선을 떼고 `DMA.busy`를 잇는다. 이제 `cpuAccess = cpuTick AND NOT DMA.busy`다. 두 하위 부품과 RAM에 공통 `clk`를 연결한다.
2. **주소에서 선택 신호를 만든다.** `addr[15:13] = 0`이면 RAM, 1이면 PPU다. `addr[15:5] = $200`을 비교하는 11비트 비교기의 등호 출력을 `ioSelect`로 쓴다. 이는 `$4000–$401F`에 해당한다. 16비트 비교기 세 개로 `addr = $4014, $4015, $4016`도 만든다. 여기서 `[15:5]`는 비트 15부터 5까지를 뜻한다.
3. **읽기 데이터를 합친다.** 8비트 MUX로 `padRead = MUX($4016 선택, $40, $40 OR zeroExtend(pad.serial))`, `ioRead = MUX($4015 선택, padRead, apuStatus)`를 만든다. 2절에서 첫째 MUX 입력0에 꽂았던 상수 0을 떼고 그 자리에 `MUX(ioSelect, 0, ioRead)`를 연결한다. 어느 영역에도 들지 않는 주소에는 8비트 0이 나온다. 최종 출력 `cpuData`를 DMA의 `busData`에도 연결한다.
4. **PPU와 APU에 쓰기를 전달한다.** `ppuReg = addr[2:0]`, `ppuRead = PPU선택 AND reading`, `ppuWrite = PPU선택 AND writing`이다. `apuReg = addr[4:0]`, `apuWrite = ioSelect AND writing`으로 연결한다. 예를 들어 `$4011`에 쓸 때는 `apuReg=$11`과 `apuWrite=1`이 함께 나와야 한다. APU 내부가 자기 레지스터를 한 번 더 고르므로 같은 영역의 DMA·패드 쓰기는 해당 부품만 처리한다. `prgAddr`에는 `addr[14:0]`을 연결한다.
5. **패드와 DMA를 구동한다.** 패드에는 `buttons`, `d0=dataIn[0]`, `read=reading AND ($4016 선택)`, `write=writing AND ($4016 선택)`를 준다. DMA에는 `cpuTick`, `pageIn=dataIn`, `start=writing AND ($4014 선택)`를 준다. 버스의 `dmaWrite`는 DMA의 `put`, `dmaData`는 DMA의 `byte`를 받는다.
6. **CPU 접근을 관찰한다.** 8비트 MUX에 입력 0은 `cpuData`, 입력 1은 `dataIn`, 선택은 `write`를 연결해 `traceData`를 만든다. `readCycle = NOT write`로 두고 `cpuAccess`가 올라갈 때만 기록한다. `cpuTick=1, cpuAddr=$4015, write=1, dataIn=$01`이면 `apuReg=$15, apuWrite=1, traceData=$01, readCycle=0`이 보인다. 이어 `write=0, apuStatus=$08`이면 `apuWrite=0, cpuData=$08, readCycle=1`이다.

패드와 DMA를 합친 뒤에는 **버스 바깥 핀**에서 다시 확인한다. `cpuTick=1, buttons=0x89`에서 `$4016`에 1, 0을 차례로 쓰고 읽으면 `cpuData`에 `41 40 40 41 40 40 40 41`(16진수)이 나온다. 이어 RAM의 `$0200=$A5, $0201=$3C`를 쓰고 `$4014`에 2를 쓴다. 다음 주기부터 `stall=1`이고 첫 두 `dmaWrite=1`에서 `dmaData`는 차례로 `$A5, $3C`다. DMA 단독 시험은 통과했는데 여기서 0이면 16비트 주소 MUX의 선택 입력과 `cpuData → DMA.busData`를 확인한다.

각 파일을 저장한 경로로 바꾸어 실행한다. 버스 검사는 위 두 동작에 이어 256번째 쓰기 직후 CPU의 PPU 접근이 다시 허용되는지도 확인한다. 개별 게이트의 핀 번호가 필요하면 마지막 명령에서 버스 전체 결선을 볼 수 있다.

```sh
npm run wasm
node tests/nes-bus.mjs timing /tmp/nes-lab/my-divider.logic.json
node tests/nes-bus.mjs pad /tmp/nes-lab/my-pad.logic.json
node tests/nes-bus.mjs dma /tmp/nes-lab/my-dma.logic.json
node tests/nes-bus.mjs bus /tmp/nes-lab/my-bus.logic.json
node scripts/nes/recipe.mjs bus /
```

검사를 마친 `My full bus` 파일을 보관하고 [CPU 4절](cpu.md#4-마리오가-화면을-기다리는-데까지-확장하기)에서 부팅 명령을 추가한다. PPU를 만든 뒤에는 [첫 ROM 2절](first-rom.md#2-ppu를-추가해-흰-화면-한-장-그리기)에서 이 버스로 첫 메인 보드를 갱신한다.
