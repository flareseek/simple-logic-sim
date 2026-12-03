# CPU 버스 만들기

마리오가 패드의 오른쪽 버튼을 읽을 때도, 스프라이트 256바이트를 PPU로 보낼 때도 CPU는 메모리 주소를 사용한다. 주소를 보고 어떤 부품이 응답해야 하는지 결정하는 회로가 **CPU memory map**이다. 이 장에서는 숫자 하나를 RAM에 써 본 뒤 같은 배선으로 패드와 DMA를 연결한다.

## 1. 네 실습판 준비하기

저장소 루트의 터미널에서 다음 명령을 실행한다. 각 파일은 **Open**으로 하나씩 여는 독립 회로다.

```sh
mkdir -p /tmp/nes-lab
node scripts/nes/build.mjs timing /tmp/nes-lab/timing.logic.json
node scripts/nes/build.mjs bus /tmp/nes-lab/bus.logic.json
node scripts/nes/build.mjs pad /tmp/nes-lab/pad.logic.json
node scripts/nes/build.mjs dma /tmp/nes-lab/dma.logic.json
```

1. **Open**으로 `timing.logic.json`을 연다. 단독 실습판에서는 `clk` 자리에 **Clock**이 있고 초기값은 0이다. **Step**을 한 번 누르면 상승 에지, 다시 한 번 누르면 하강 에지가 된다. 아래에서 **한 사이클**은 Step 두 번이다.
2. 2비트 Register `phase`가 한 사이클마다 `00 → 01 → 10 → 00`으로 바뀌는지 본다. `phase = 10`일 때만 `cpuTick = 1`이다. 다음 상승 에지에서 CPU가 이 1을 샘플하고, 분주기는 동시에 `phase`를 0으로 되돌린다. 분주기를 손으로 배선하는 순서는 시작 안내서 2절에 있다. [첫 세 사이클 만들기](README.md#2-빈-작업대에서-첫-세-사이클-만들기)
3. **Open**으로 `bus.logic.json`을 연다. 이 실습판에는 분주기와 CPU가 붙어 있지 않으므로 두 부품의 출력을 사람이 입력한다. 1비트 **Input**은 **Select** 모드에서 클릭해 바꾸고, 여러 비트인 Input은 선택한 뒤 속성에서 값을 입력한다. `0x0200`과 같은 값은 16진수로 입력한다. 신호 목록에서 같은 이름의 출력값을 볼 수 있다.

## 2. 주소에 따라 읽을 부품 고르기

주소 버스는 16비트, 데이터 버스는 8비트다. 편지의 주소로 받는 사람을 찾는 것처럼 CPU도 같은 8비트 데이터 핀을 쓰면서 매번 주소로 상대 부품을 고른다.

| CPU 주소 | 이 보드에서 읽는 곳 | 실제 부품에 전달할 값 |
|---|---|---|
| `$0000–$1FFF` | 작업 RAM 2 KiB | 주소의 하위 11비트 |
| `$2000–$3FFF` | PPU 레지스터 | `ppuReg`에 하위 3비트 |
| `$4014`에 쓰기 | OAM DMA 시작 | 쓴 바이트가 복사할 페이지 번호 |
| `$4015` 읽기 | APU 상태 | `apuStatus` 8비트 |
| `$4016` 읽기 또는 쓰기 | 컨트롤러 1 | 읽을 때 bit 0에 버튼, 쓸 때 bit 0에 strobe |
| `$8000–$FFFF` | 카트리지 PRG ROM | `prgAddr`에 하위 15비트 |

1. 빈 회로에 16비트 Input `cpuAddr`와 **Splitter**를 놓고 연결한다. 상위 비트 13, 14, 15를 3비트 **Joiner**의 입력 0, 1, 2에 차례로 연결한다.
2. 3비트 **Comparator** 두 개로 Joiner의 값이 0인지, 1인지 검사한다. 0이면 RAM을 선택하고, 1이면 PPU를 선택한다. 예를 들어 `$2006`은 상위 세 비트가 `001`이고 하위 세 비트가 `110`이다. 따라서 PPU의 6번 레지스터다.
3. 8비트 **RAM**을 놓고 **Address Bits**를 11로 설정한다. 주소 Input의 아래 11비트를 RAM의 주소 입력에 연결한다. 이 핀은 **Bit Extender**의 Input Bits를 16, Output Bits를 11로 설정하여 만들 수도 있다. 주소가 11비트이므로 RAM은 2¹¹ = 2,048개의 서로 다른 바이트를 담는다.
4. `cpuTick AND NOT busy`를 `cpuAccess`로 만든다. `busy`는 뒤에서 연결할 DMA의 출력이다. 지금은 0으로 두면 된다. RAM의 쓰기 허용 핀에 `cpuAccess AND write AND RAM선택`을, 클록 핀에는 공통 Clock을 연결한다. 쓰기 데이터에는 CPU가 내보낸 8비트 `dataIn`을 연결한다.
5. 8비트 **Multiplexer**로 읽을 데이터를 선택한다. RAM 주소면 RAM 출력, PPU 주소면 `ppuData`를 고른다. 마지막 MUX의 선택 입력은 주소 bit 15다. 1이면 `prgData`를 골라서 `cpuData` 출력으로 보낸다. 완성 실습판의 이 MUX에는 `CPU read bus`라는 Label이 붙어 있다.

### 같은 RAM을 다른 주소에서 읽어 보기

1. `bus.logic.json`에서 `cpuTick=1`, `write=1`, `cpuAddr=0x0200`, `dataIn=0xA5`로 놓는다. 한 사이클 진행한다. 상승 에지에서 RAM이 바이트를 저장했다.
2. `write=0`으로 내린다. `cpuData`에 `10100101`이 보여야 한다. 주소를 `0x0A00`, `0x1200`, `0x1A00`으로 차례로 바꾼다. 값을 읽을 때는 Step을 누를 필요가 없다. 네 주소의 하위 11비트가 모두 `$200`이라 같은 바이트가 나온다. 이를 *미러링*이라고 한다.
3. `ppuData=0x77`, `cpuAddr=0x200E`로 바꾼다. `ppuReg=110`, `ppuRead=1`, `cpuData=01110111`이 된다. 주소를 `0x2006`으로 바꿔도 결과가 같다. `write=1`로 올리면 `ppuRead=0`, `ppuWrite=1`로 바뀐다.
4. `write=0`, `prgData=0x5A`, `cpuAddr=0xFFFC`를 입력한다. `prgAddr=$7FFC`, `cpuData=$5A`를 확인한다. 이 주소에서 CPU가 시작 위치의 하위 바이트를 읽는다. 완성 NES에서는 카트리지 PRG ROM의 출력이 `prgData`로 들어온다.
5. `cpuTick`을 0으로 바꾼다. `cpuAccess=0`, `stall=1`이다. CPU의 Register가 다음 상승 에지에서 대기하는 조건이다.

## 3. 패드의 버튼 여덟 개를 선 하나로 읽기

패드는 현재 버튼을 8비트 값으로 제공한다. CPU가 `$4016`에 1, 이어서 0을 쓰면 그 순간의 버튼이 보관된다. CPU는 `$4016`을 여덟 번 읽어 A부터 Right까지 차례로 받는다. 버튼이 눌렸으면 1이다.

1. 빈 서브회로에 1비트 Register `strobe`, 8비트 Register `latched-buttons`를 놓는다. `strobe`의 D에 `d0`, EN에 `write`를 연결한다. 클록은 공통 `clk`를 쓴다.
2. 8비트 Register 앞에 MUX를 둔다. 입력 1에는 `buttons`를 연결한다. 입력 0에는 `latched-buttons`의 비트 1–7을 새 비트 0–6으로 한 칸씩 옮기고 새 비트 7에 상수 1을 붙인 값을 연결한다. 이 배선은 **Splitter**와 **Joiner**로 만들 수 있다.
3. MUX 선택은 `strobe OR (write AND d0)`다. 이것이 1이면 여덟 비트를 한꺼번에 저장한다. 0일 때 `read=1`이면 한 칸 옮긴 값을 저장한다. 따라서 8비트 Register의 EN에는 `선택 OR read`를 연결한다.
4. `serial` 출력은 `strobe=1`일 때 현재 `buttons`의 bit 0, `strobe=0`일 때 저장한 Register의 bit 0을 보낸다. 버스 회로에서는 이 1비트를 8비트로 0 확장하여 `$40`과 OR한다. 그래서 CPU는 버튼을 하나 읽을 때 `$40` 또는 `$41`을 받는다.

### 버튼 조합 $89 검사하기

1. `pad.logic.json`을 연다. `buttons=0x89`(`10001001`), `write=1`, `d0=1`을 설정하고 한 사이클 진행한다.
2. `write`는 1인 채 `d0=0`으로 바꾸고 한 사이클 진행한다. 이제 `write=0`, `buttons=0x42`, `read=1`로 바꾼다. 새 버튼을 눌렀어도 앞에서 보관한 `$89`를 다 읽을 수 있다.
3. **지금 보이는 serial을 먼저 기록한 다음** 한 사이클 진행한다. 이를 여덟 번 반복한다. 첫 사이클부터 누르고 기록하면 두 번째 버튼부터 읽게 된다.

| 읽기 순서 | 1 (A) | 2 (B) | 3 (Select) | 4 (Start) | 5 (Up) | 6 (Down) | 7 (Left) | 8 (Right) | 9번째 이후 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| serial | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 1 | 1 |

메인 버스 안의 `Controller shift register`에서는 `cpuAccess AND write AND (주소 = $4016)`이 위 실습의 write를 대신한다. 읽기 신호에는 같은 조건에서 write를 반전한 값을 쓴다. 다른 주소를 읽는 동안에는 시프트가 멈춘다.

## 4. OAM DMA로 256바이트 옮기기

OAM은 PPU가 스프라이트 위치와 모양을 기억하는 메모리다. CPU가 `$4014`에 `$02`를 쓰면 DMA가 `$0200–$02FF`의 256바이트를 PPU로 복사한다. 그동안 CPU의 `stall`은 1이 되고 DMA가 주소 버스를 사용한다.

1. `source-page`와 `byte-index`라는 8비트 Register를 만든다. Joiner에 index를 하위 8비트, page를 상위 8비트로 연결한다. page가 `$02`, index가 `$00`이면 주소는 `$0200`이다.
2. `$4014` 쓰기 신호로 `active`를 1로 세우고 `source-page`에 CPU 데이터를 저장한다. CPU 버스 주소를 고르는 MUX에서 `active=1`이면 방금 조합한 DMA 주소를 선택한다.
3. `cpu-parity`를 CPU 주기마다 반전한다. 시작 신호 전의 parity가 0이면 한 주기, 1이면 두 주기를 먼저 기다리도록 `alignment` Register에 1 또는 2를 넣는다. CPU 주기마다 이 값을 1씩 줄인다.
4. `alignment=0`이 되면 읽기와 쓰기를 교대한다. 읽기 주기에는 현재 RAM 바이트를 `read-latch` Register에 넣는다. 쓰기 주기에는 이 Register의 값을 `byte`로 내보내고 `put=1`을 올린다. PPU가 이 바이트를 받는 상승 에지에서 index를 1 증가시킨다.
5. index가 `$FF`인 마지막 쓰기가 끝나면 `active`를 0으로 내린다. 256회 읽기와 256회 쓰기에 정렬 대기를 합치면 시작 쓰기 다음부터 513 또는 514 CPU 주기가 걸린다. 완성 보드에서는 분주기 때문에 각 CPU 주기가 도트 클록 세 주기에 해당한다.

### 첫 두 바이트의 복사 따라가기

`dma.logic.json`을 새로 연다. `cpuTick=1`로 두면 이 실습에서 Clock 한 사이클이 CPU 한 주기에 해당한다. 초기 parity는 0이다. 각 행에서 입력을 먼저 바꾸고 한 사이클 진행한 **뒤** 오른쪽 출력을 본다.

| 순서 | 바꿀 입력 | busy | address | put | byte |
|---|---|---:|---|---:|---|
| 1. 시작 주소 저장 | `pageIn=0x02`, `start=1`, `busData=0xA5` | 1 | `$0200` | 0 | `$00` |
| 2. 정렬 대기 | `start=0` | 1 | `$0200` | 0 | `$00` |
| 3. 첫 바이트 읽기 | 그대로 | 1 | `$0200` | 1 | `$A5` |
| 4. 첫 바이트를 PPU에 쓰기 | `busData=0x3C` | 1 | `$0201` | 0 | `$A5` |
| 5. 두 번째 바이트 읽기 | 그대로 | 1 | `$0201` | 1 | `$3C` |
| 6. 두 번째 바이트를 PPU에 쓰기 | 그대로 | 1 | `$0202` | 0 | `$3C` |

3번 행에서 보이는 `put=1`은 다음 상승 에지에 쓸 준비가 됐다는 뜻이다. 4번 행에서 입력을 먼저 바꾸어도 PPU에 보내는 첫 바이트는 읽기 Register에 보관된 `$A5`다. 완성 보드에서는 `put`을 `bus.dmaWrite`, `byte`를 `bus.dmaData`를 거쳐 PPU에 연결한다.

두 가지 시작 parity, 마지막 주소 `$02FF`, CPU 재개 시점까지 자동으로 확인하려면 아래 명령을 실행한다. 같은 검사에서 패드의 직렬 출력과 RAM 미러링도 확인한다. [버스 배선 코드](../../scripts/nes/bus.mjs) · [예상값을 검사하는 코드](../../tests/nes-board.test.mjs)

```sh
node --experimental-strip-types --test tests/nes-board.test.mjs
```
