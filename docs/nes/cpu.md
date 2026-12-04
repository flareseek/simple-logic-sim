# 2A03의 CPU 만들기

CPU는 클록에 맞춰 메모리에서 명령을 읽고, 그 명령에 따라 레지스터나 메모리의 값을 바꾼다. 처음에는 명령 두 개로 42를 RAM에 쓰는 CPU를 만든다. 그다음 마리오가 화면 준비를 기다리는 반복문을 실행하고, 마지막에 전체 명령과 인터럽트를 구현한다. `$`는 16진수 표기다. 예를 들어 `$2A`는 10진수 42다.

## 1. 레지스터 한 개로 클록 실험하기

1. 빈 회로에 **Input**, **Register**, **Clock**, **Output**을 한 개씩 놓는다.
2. Input, Register, Output을 차례로 선택하고 각각의 **Data Bits**를 8로 설정한다. 바이트 한 개가 8비트다. Clock은 1비트다.
3. Input 출력을 Register의 데이터 입력 D에, Clock 출력을 Register의 클록 입력에 연결한다. Register 출력 Q를 Output에 연결한다. EN과 CLR은 기본값으로 둔다. 이 상태에서 EN은 1이고 CLR은 0이다.
4. Input의 값을 `0x2A`로 설정하고 **Step**을 한 번 누른다. 클록이 0에서 1로 올라가면 Q에 `00101010`이 남는다.
5. Input을 `0x17`로 바꾼다. 다음 Step은 하강 에지여서 Q는 여전히 `00101010`이다. 한 번 더 누르면 Q가 `00010111`이 된다.

완성 CPU의 A(누산기), X와 Y(인덱스), S(스택 포인터)는 이 8비트 Register를 사용한다. PC는 다음에 읽을 명령의 주소를 보관한다. PC에 **Data Bits = 16**인 Register를 쓰면 `$0000`부터 `$FFFF`까지 65,536곳을 가리킬 수 있다.

## 2. 주소와 데이터에 핀 배정하기

CPU를 하나의 서브회로로 만들 때 **Input**과 **Output**에 아래의 폭과 이름을 준다. 각 방향에서 놓은 순서가 서브회로 몸체의 위에서 아래 핀 순서가 된다. 실습 후 Clock을 Input으로 교체하면 `clk`가 마지막 입력이 될 수 있으므로 부모 보드에서는 Label을 보고 연결한다.

| 방향 | 이름 | 폭 | 연결할 신호 |
|---|---|---:|---|
| 입력 | clk | 1 | 모든 Register의 클록 |
| 입력 | dataIn | 8 | 현재 주소에서 읽은 바이트 |
| 입력 | nmi | 1 | 영상 회로가 보내는 인터럽트 요청 |
| 입력 | stall | 1 | 1일 때 현재 CPU 버스 동작을 보류 |
| 출력 | addr | 16 | 메모리 주소 |
| 출력 | dataOut | 8 | 메모리에 쓸 바이트 |
| 출력 | write | 1 | 1이면 해당 주소에 쓰기 |
| 출력 | sync | 1 | CPU가 새 명령의 첫 바이트를 읽는 주기 |

`clk`에 보내는 매 상승 에지가 CPU와 주변 회로에 함께 도착한다. 완성 NES에서는 CPU가 세 도트마다 한 번 동작하도록 나머지 두 도트에서 `stall`을 올린다. DMA가 메모리를 읽는 동안에도 같은 핀으로 CPU를 기다리게 한다.

## 3. 두 명령을 실행하는 CPU 배선하기

빈 보드에서 리셋 벡터를 읽고 `LDA #값`으로 A에 한 바이트를 저장한 다음 `STA $주소`로 RAM에 쓰는 CPU를 만든다. 명령은 같아도 숫자와 주소를 바꿔 실행할 수 있어야 한다. 회로 이름을 `My CPU`로 정한다. 2절 표대로 핀을 놓되 혼자 Step을 눌러 시험하는 동안에는 `clk` 자리에 **Clock**을 놓고 Label을 `clk`로 한다. 초기 입력값은 모두 0이다. 이 단계에서 `nmi`는 다음 실습을 위한 입력이다.

프로그램의 첫 네 바이트를 종이에 `A9 2A 85 10`이라고 써 보자. CPU가 명령을 읽는 주기를 **fetch**라고 하고, 그때 읽은 바이트를 **opcode**라고 한다. 첫 opcode인 `A9`는 “다음 바이트를 A에 넣어라”이므로 A에 `2A`가 들어간다. 다음 opcode `85`는 “다음 바이트가 가리키는 제로 페이지 주소에 A를 써라”이므로 RAM의 `$0010`에 `2A`가 남는다. 제로 페이지는 주소의 위쪽 바이트가 0인 `$0000~$00FF`다. 리셋 벡터는 CPU가 맨 처음 어느 주소에서 fetch할지 알려 주는 두 바이트다.

### 레지스터와 주소선

1. **Register** 네 개를 놓는다. Label과 Data Bits는 `state` 5, `PC` 16, `L` 8, `A` 8이다. 모두 CLK를 `clk`에 잇고 CLR은 비워 둔다. **NOT** 하나로 `run = NOT stall`을 만든다. 각 레지스터는 자신의 EN이 1인 상승 에지에서 D를 저장한다.
2. 상수가 필요할 때는 **ROM**의 Address Bits를 1, Data Bits를 원하는 폭으로 정하고 주소에 Off인 **Switch**를 연결한다. **Edit contents**에서 주소 0만 채운다. 예를 들어 16비트 상수 1은 `0: 0001`이다. 같은 상수 출력은 여러 곳에서 써도 된다.
3. 16비트 **Adder**의 A에 PC.Q, B에 상수 1을 연결한다. 캐리 입력은 기본 0이다. 합 출력을 `pcPlusOne`이라 부른다. L.Q와 dataIn을 각각 8비트 **Splitter**로 나눈 뒤 16비트 **Joiner**의 핀 0–7에는 L의 비트 0–7, 핀 8–15에는 dataIn의 비트 0–7을 순서대로 연결한다. 이 출력 `word`는 낮은 바이트를 먼저 받는 6502 주소다.
4. **Decoder**의 Select Bits를 5로 두고 입력에 state.Q를 연결한다. 아래의 `r0`, `r1` 등은 이 디코더의 0번, 1번 등 **십진수 출력 핀**이다. 예를 들어 state가 5이면 r5만 1이다. `OR(r1,r2,r3,r4)`는 1비트 **OR** 게이트의 입력 수를 4로 늘려 만든다.
5. 아래 표대로 연결한다. `MUX(선택, 입력0, 입력1)`의 선택 핀은 아래쪽에 있다. 기본값은 Select Bits 1이며 MUX의 Data Bits는 입력 데이터와 맞춘다. 각 `AND`와 `OR`는 별도 1비트 게이트다.

| 목적지 | 연결할 출력 |
|---|---|
| PC.D | 16비트 MUX(r1, pcPlusOne, word) |
| PC.EN | run AND OR(r1,r2,r3,r4) |
| L.D / L.EN | dataIn / run AND OR(r0,r4) |
| A.D / A.EN | dataIn / run AND r3 |
| state.EN | run |
| dataOut / write / sync | A.Q / run AND r5 / run AND r2 |

주소 출력에는 Data Bits 16, Select Bits 2인 MUX를 쓴다. 입력 0은 PC.Q, 1은 상수 `$FFFC`, 2는 `$FFFD`, 3은 L.Q를 **Bit Extender**의 Zero로 8→16비트 확장한 값이다. 2비트 Joiner의 0번 핀에 `OR(r0,r5)`, 1번 핀에 `OR(r1,r5)`를 연결한다. Joiner 출력이 MUX의 선택 입력이고 MUX 출력이 `addr`다. 예를 들어 r5에서는 선택값이 이진수 11이 되어 `$00xx`를 버스에 내보낸다.

### 다음 상태를 고르는 두 ROM

`next` ROM은 **Address Bits 5, Data Bits 5**로 만들고 주소에 state.Q를 연결한다. **Edit contents**에 첫 블록 전체를 넣는다. `entry inverted` ROM은 **Address Bits 8, Data Bits 5**로 만들고 주소에 dataIn을 연결한다. 그 내용은 둘째 블록이다. 편집기의 주소와 데이터는 여기서 모두 16진수다.

**next**

```text
00: 01
01: 02
03: 02
04: 05
05: 02
1F: 1F
```

**entry inverted**

```text
85: 1B
A9: 1C
```

한 개의 5비트 **NOT**에 entry inverted의 출력을 연결한다. 저장하지 않은 opcode가 들어오면 빈 ROM 행이 `00000`을 내고, NOT을 지나 `11111`(정지 행 31)이 된다. `$A9`는 반대로 `11100 → 00011`이어서 행 3으로 간다. 5비트 MUX의 입력 0에 next 출력, 1에 NOT 출력, 선택에 r2를 연결한다. MUX 출력을 **state.D**에 잇는다.

| 행(십진수) | 상승 에지 직전 버스 | 에지에서 저장되는 내용 | 다음 행 |
|---|---|---|---|
| 0 | 리셋 벡터 하위 주소 $FFFC | L ← dataIn | 1 |
| 1 | 리셋 벡터 상위 주소 $FFFD | PC ← word | 2 |
| 2 | PC, sync=1 | PC ← PC+1 | opcode가 고른 행 |
| 3 | PC에 있는 즉시값 | A ← dataIn, PC ← PC+1 | 2 |
| 4 | PC에 있는 제로 페이지 주소 | L ← dataIn, PC ← PC+1 | 5 |
| 5 | 주소 $00LL, dataOut=A, write=1 | 외부 RAM이 A를 저장 | 2 |
| 31 | 쓰기·fetch 모두 0 | 현재 상태 유지 | 31 |

### 손으로 리셋부터 저장까지 돌리기

`stall=0`에서 초기 addr는 `1111111111111100`(`$FFFC`)이다. 행마다 **현재** addr를 확인하고 8비트 dataIn의 Inspector에 값을 입력한다. 첫째 줄은 **Step 한 번**, 이후 각 줄은 **Step 두 번**이다. 아래의 변화는 그 줄의 상승 에지가 끝난 뒤 보이는 값이다.

| 현재 addr | 입력할 dataIn | 에지 뒤 addr | 에지 뒤 확인 |
|---|---|---|---|
| $FFFC | `0x00` | $FFFD | L=$00 |
| $FFFD | `0x80` | $8000 | sync=1 |
| $8000 | `0xA9` | $8001 | sync=0 |
| $8001 | `0x2A` | $8002 | sync=1, A=$2A |
| $8002 | `0x85` | $8003 | sync=0 |
| $8003 | `0x10` | $0010 | dataOut=$2A, write=1 |
| $0010 | `0x00` | $8004 | sync=1, write=0 |

**Save**로 학생 파일을 저장한다. 아래 검사는 다른 리셋 주소 `$9245`로 시작하고 쓰기 직전에 stall을 한 주기 넣는다. `$0010`에 `$2A`가 한 번만 쓰여야 한다. 독립 보드의 Clock과 서브회로의 Input 클록 양쪽을 검사할 수 있다.

```sh
npm run wasm
node tests/nes-cpu.mjs --circuit "/경로/My CPU.logic.json" --stage minimal
```

여기서 잠시 [첫 ROM의 1절](first-rom.md#1-cpu와-버스로-ram-한-칸에-42-쓰기)로 가서 같은 동작을 내 버스와 실제 RAM으로 확인한다. 단독 실습판에서 부품을 꺼낼 때는 Clock을 1비트 Input `clk`로 바꿔 모든 기존 CLK 핀에 다시 잇고 별도 파일로 저장한다. RAM의 `$0010`에서 42를 읽었으면 [버스 3~5절](bus.md#3-패드의-버튼-여덟-개를-선-하나로-읽기)에서 패드와 DMA를 연결하고, 완성된 버스를 저장한 뒤 이 장 4절로 돌아온다. 배선이 다를 때는 `node scripts/nes/recipe.mjs cpu-minimal /`로 부품과 핀을 대조한다.

## 4. 마리오가 화면을 기다리는 데까지 확장하기

대상 카트리지는 리셋 후 `$8000`에서 시작한다. 처음 두 번의 수직 귀선 기간(vblank)을 기다린 다음 RAM을 초기화한다. 먼저 그 앞부분의 명령을 위 CPU에 추가한다. PPU를 연결하기 전에는 `$2002`에서 사람이 상태 바이트를 공급할 수 있다.

| PC | 명령 | 핀이나 레지스터에서 확인할 결과 |
|---|---|---|
| $8000, $8001 | SEI, CLD | 인터럽트 마스크 I=1, 십진 모드 비트 D=0 |
| $8002, $8004 | LDA #$10, STA $2000 | $2000에 $10 쓰기 |
| $8007, $8009 | LDX #$FF, TXS | X=$FF, S=$FF |
| $800A, $800D | LDA $2002, BPL $800A | 읽은 값의 bit 7이 0이면 같은 주소를 다시 읽음 |
| $800F, $8012 | LDA $2002, BPL $800F | 다음 vblank까지 다시 기다림. bit 7이 1이면 $8014에서 다음 명령을 읽음 |

`BPL`에서 쓸 주소는 **변위 바이트를 읽은 다음 주소 + 부호 있는 변위**다. 예를 들어 첫 분기의 오퍼랜드 `$FB`는 −5다. `$800F + (−5) = $800A`가 된다. 이를 0 확장하면 엉뚱한 페이지로 간다.

### 명령을 위한 상태와 배선

`My CPU` 파일을 열고 이름을 `My boot CPU`로 바꾼다. 기존 5비트 state와 두 ROM을 계속 쓴다. 다음 두 블록을 각각 **기존 내용에 추가**한다. 행 번호가 입력된 ROM 창에서는 16진수를 쓴다. 핀 설명에서는 r10이 디코더의 십진수 10번이다.

**entry inverted에 추가**

```text
10: 0F
78: 19
8D: 15
9A: 16
A2: 17
AD: 12
D8: 18
```

**next에 추가**

```text
06: 02
07: 02
08: 02
09: 02
0A: 0B
0B: 0C
0C: 02
0D: 0E
0E: 0F
0F: 02
12: 02
```

1. 8비트 Register `X`와 `S`, 1비트 Register `N`, `Z`, `I`, `D`, 16비트 Register `EA`, 1비트 Register `cross`를 놓고 CLK를 모두 clk에 연결한다. CLR은 기본 0이다. 아래 표의 EN 조건에 각각 **run을 AND**한다. 기존 Register도 표대로 EN을 바꾼다. 쌍으로 쓴 행은 해당 디코더 출력을 OR하여 만든다.
2. N.D는 dataIn의 bit 7, Z.D는 8비트 Comparator로 검사한 `dataIn = 0`이다. LDA/LDX는 결과가 0인지와 최상위 비트를 동시에 갱신한다. I.D는 1, D.D는 0이다.
3. EA.D에 기존 word를 연결한다. 지금까지의 addr MUX 뒤에 16비트 MUX를 하나 더 둔다. 선택은 `OR(r12,r15)`, 입력 0은 기존 주소, 입력 1은 EA.Q다. 이 출력을 addr에 연결한다. write는 `run AND OR(r5,r12)`로 바꾼다. dataOut은 계속 A다.
4. dataIn을 **Bit Extender**의 Sign으로 8→16비트 확장하고, 이를 pcPlusOne에 16비트 Adder로 더해 `target`을 만든다. pcPlusOne과 target의 상위 8비트(각 Splitter 비트 8–15)를 각각 8비트 Joiner에 모아 Comparator에 연결한다. 같음의 NOT이 cross.D다.
5. 기존 PC.D 앞에 16비트 MUX를 하나 더 둔다. 선택은 `r16 AND NOT N.Q`, 입력 0은 기존 PC 입력, 1은 target이다. state.D 앞에는 5비트 MUX 두 개를 순서대로 둔다. 첫째는 r16일 때 `MUX(N.Q, 상수 17, 상수 2)`를 선택하고, 둘째는 r17일 때 `MUX(cross.Q, 상수 2, 상수 18)`을 선택한다. 둘 다 입력 0은 그 직전의 state.D 배선이다. 상수 17·18은 십진수이며 5비트 ROM에 넣을 데이터는 각각 `11`, `12`다.

| Register | D | run과 AND할 EN 조건 |
|---|---|---|
| state | 위에서 만든 두 MUX의 마지막 출력 | 1 |
| PC | 분기 MUX 출력 | r1,r2,r3,r4,r8,r10,r11,r13,r14,r16 중 하나 |
| L / A | 둘 다 dataIn | L은 r0,r4,r10,r13, A는 r3,r15 |
| X / S | X는 dataIn, S는 MUX(r0, X.Q, 8비트 상수 $FD) | X는 r8, S는 r0,r9 |
| N / Z | bit 7 / 0과 같음 | 둘 다 r3,r8,r15 |
| I / D | 1 / 0 | I는 r0,r6, D는 r7 |
| EA / cross | word / 페이지가 다름 | EA는 r11,r14, cross는 r16 |

r10→r11→r12는 절대 주소의 하위·상위 바이트를 차례로 받아 EA를 만든 뒤 A를 쓰는 경로다. r13→r14→r15는 같은 방법으로 EA를 만든 뒤 dataIn을 A에 넣는 경로다. r16에서 N=1이면 다음 fetch로 간다. N=0이면 r17을 한 주기 거치고 페이지까지 넘었으면 r18을 한 주기 더 거친다. 이 차이는 PPU와 동시에 동작할 때 CPU가 어느 도트에서 버스에 접근하는지 결정한다.

```sh
node tests/nes-cpu.mjs --circuit "/경로/My boot CPU.logic.json" --stage boot
```

검사 프로그램은 `$80F2`에서 시작해 `$2000`에 `$24`를 쓴다. 분기 직전 세 번의 `$2002` 읽기에 `$00, $00, $80`을 공급한다. 첫 두 번은 `$8101`에서 이전 페이지의 `$80FC`로 돌아간다. 마지막에는 루프를 벗어나 `$0030`에 `$80`을 쓴다. 분기 방향과 주기 수를 모두 검사한다. X, S, I, D를 직접 보려면 Register를 선택해 Inspector의 출력값을 본다. 비교용 배선은 `node scripts/nes/recipe.mjs cpu-boot /`에 있다.

게임 파일을 준비했다면 같은 CPU에서 **게임의 PRG**로 부팅 구간도 시험할 수 있다. 위 부팅 검사를 통과했다면 바로 5절로 진행해도 된다. 마지막 인자는 본인 파일의 경로다. 검사기가 PPU의 `$2002` 읽기에 두 번씩 `$00 → $80`을 돌려줘서 각 대기 루프를 한 번씩 되돌아가게 한다.

```sh
node tests/nes-cpu.mjs --circuit "/경로/My boot CPU.logic.json" --stage boot --rom "/경로/Super Mario Bros. (World).nes"
```

게임은 `$2000`에 `$10`을 쓰고, `$800A → $800D → $800A`와 `$800F → $8012 → $800F`를 지난다. 네 번째 상태 읽기 뒤 `sync=1, addr=$8014`에서 검사가 끝난다. 여기서 읽는 다음 명령은 `LDY #$FE`다. 이제 Y와 나머지 공식 명령을 추가할 차례다.

## 5. 공식 opcode 151개를 갖춘 CPU 만들기

초기 대기를 벗어난 마리오는 인덱스를 더한 RAM 주소를 읽고, 서브루틴을 호출하고, 화면 갱신 중에 스택에서 돌아온다. 작은 CPU를 따로 저장하고 전체 CPU는 새 시트에서 시작한다. 지금까지 한 시트에서 하던 **데이터 계산, 주소 계산, 다음 상태 선택**을 세 부품으로 나눈다. `LDA`나 `STA`의 동작은 앞에서 만든 CPU와 같고, 여러 opcode가 같은 상태 행을 공유할 수 있도록 행 번호와 제어 출력을 새로 정한다.

6502의 공식 명령 이름은 56가지다. 같은 `LDA`도 숫자를 바로 읽으면 `$A9`, 두 바이트짜리 주소에서 읽으면 `$AD`다. 주소를 지정하는 방법까지 구분한 첫 바이트가 총 151가지다. 한 opcode를 실행하는 데에는 여러 클록이 걸린다. 그중 **한 클록에 어느 주소를 내보내고 어느 레지스터를 바꿀지** 정하는 것이 마이크로명령 한 행이다. 앞에서 r5 하나로 주소·write·다음 상태를 함께 결정했던 일을 이제 여러 제어 ROM이 같은 행을 읽으며 나누어 맡는다.

### 세 하위 시트 배선하기

저장소 루트에서 다음 명령을 실행한다. `recipe.mjs cpu`는 시트 경로 목록을 보여 준다. 뒤의 명령들은 **부품, Inspector 설정, 출력 핀 → 입력 핀**과 제어 ROM 한 개의 초기값을 텍스트 파일에 저장한다.

```sh
mkdir -p /tmp/nes-lab
node scripts/nes/recipe.mjs cpu
node scripts/nes/recipe.mjs cpu /alu > /tmp/nes-lab/alu.txt
node scripts/nes/recipe.mjs cpu /address > /tmp/nes-lab/address.txt
node scripts/nes/recipe.mjs cpu /control > /tmp/nes-lab/control.txt
node scripts/nes/recipe.mjs cpu / > /tmp/nes-lab/cpu.txt
node scripts/nes/recipe.mjs cpu /control n2 > /tmp/nes-lab/opcode-entry.txt
```

1. **ALU**부터 만든다. **New**로 `8-bit arithmetic and logic` 시트를 만들고 `alu.txt`에 따라 입출력을 놓는다. 첫 8비트 MUX의 선택은 `lhs`다. 채널 0에 data, 1에 A, 2에 X, 3에 Y, 4에 S를 잇는다. 이 출력과 data를 쓰는 Adder에서 합·캐리를 꺼내고, 나머지 논리·시프트 채널은 표대로 `alu select` MUX에 잇는다. `result`에서 bit 7을 빼내면 negative, 0과 비교하면 zero다. **Save**하고 아래 표 첫 줄을 확인한다.
2. **주소 회로**는 새 `PC and addressing modes` 시트에 만든다. 앞에서 만든 PC, L과 16비트 word 배선을 `address.txt`에서 찾는다. `lo`는 L에 저장할 값을, `ea`는 유효 주소 레지스터에 저장할 값을, `address`는 밖으로 보낼 주소를 고른다. 예를 들어 `$12FF + X`에서 X=1이면 16비트 합은 `$1300`이고, 하위 8비트 Adder의 캐리 `XC=1`이 추가 읽기 주기를 요청한다. 각 MUX의 채널·폭을 표대로 배선하고 **Save**한다.
3. **제어 ROM**은 새 `Microcode control store` 시트에 만든다. 먼저 `control.txt`의 n2(Opcode entry)와 n3(Sequential address)만 놓고 두 입력과 두 출력을 잇는다. n2에 입력할 `A9: 0F1`은 “즉시 LDA를 읽으면 다음 행은 $0F1”, n3에 입력할 `0F1: 001`은 “그 행이 끝나면 fetch 행 1”이라는 뜻이다. 직접 입력하고 opcode를 `0xA9`, state를 `0x0F1`로 바꿔 `dispatch=$0F1, next=$001`을 확인한다.
4. `control.txt`대로 나머지 제어 ROM과 Output을 배선한다. n2는 **주소 8비트·데이터 9비트**, n3부터는 모두 **주소 9비트**다. `state`가 정해지면 모든 ROM이 동시에 같은 행을 내보낸다. 다음 실습에서 이 빈 행들 중 한 명령에 필요한 값부터 입력한다.

**저장한 ALU와 주소 시트**를 각각 단독으로 열어 다음 값을 확인한다. 표에 없는 입력은 0으로 둔다. 입력을 바꾸는 즉시 출력이 정해진다.

| 시트 | 바꿀 입력 | 출력에서 읽을 값 |
|---|---|---|
| `/alu` | `lhs=001`(A 선택), `alu=0100`(덧셈), `A=0x7F`, `data=0x01` | `result=0x80, negative=1, overflow=1, carry=0`. A만 `0xFF`로 바꾸면 `result=0x00, zero=1, carry=1, overflow=0` |
| `/address` | `S=0xFF`, `address=0101`(스택의 현재 위치) | `addr=$01FF`. 주소 선택을 `0110`(스택의 다음 위치)으로 바꾸면 하위 8비트가 0으로 돌아가 `addr=$0100` |

아래 주소 회로 검사는 L에 `$FF`를 저장하고 data에 `$12`, X에 1을 준다. 클록을 보내면 캐리 `XC=1`, 보정 전 주소 `$1200`, 보정 후 `$1300`이 순서대로 맞아야 한다.

```sh
node tests/nes-cpu.mjs --stage alu --circuit "/경로/My ALU.logic.json"
node tests/nes-cpu.mjs --stage address --circuit "/경로/My address.logic.json"
```

### INC $0200 한 명령의 제어행 설계하기

`INC $0200`은 메모리 한 칸의 값을 1 증가시킨다. 프로그램은 `$8000`부터 `EE 00 02`이고 RAM의 `$0200`에는 `$42`가 있다. CPU는 `$00`, `$02`를 낮은 바이트부터 차례로 읽어 주소 `$0200`을 만든다. 그곳에서 원본 `$42`를 읽고, 같은 주소에 원본 `$42`와 결과 `$43`을 한 번씩 쓴다. 두 쓰기의 값을 따로 보관할 레지스터가 `RMW original`과 `Operand temporary`다.

1. 제어 시트에서 리셋과 fetch부터 준비한다. 아래 표의 한 행은 여러 ROM의 **같은 주소**를 가리킨다. 예를 들어 첫 줄의 `address=8`은 **address control → Edit contents**에 `000: 8` 한 줄을 추가하라는 뜻이다. `next`는 **Sequential address**, 나머지 이름은 `이름 control` ROM이다. 편집할 때 기존 줄을 보존하고, 새 줄을 추가한 뒤 **Apply**한다. 모든 주소와 값은 16진수다. 생략한 칸은 기본값 0이다.

   | state | 각 ROM에 넣을 값 | 이 에지에서 하는 일 |
   |---|---|---|
   | `000` | `address=8, lo=1, sp=1, I=3, next=008` | 리셋 벡터 하위 바이트를 L에 보관하고 스택 포인터와 I 플래그를 초기화 |
   | `008` | `address=9, pc=2, next=001` | 상위 바이트와 L을 합쳐 PC에 시작 주소를 저장 |
   | `001` | `pc=4, fetch=1` | PC에서 opcode를 읽고 해당 진입 행으로 이동 |

2. **Opcode entry**에 `EE: 14F`를 추가한다. 이제 다섯 행이 남았다. 아래 선택표를 참고해 각 행에서 켤 제어값과 다음 행(`next`)을 먼저 종이에 적는다.

   | 할 일 | 제어값 |
   |---|---|
   | 버스에 주소 내보내기 | `address=0`은 PC, `address=1`은 유효 주소 레지스터(EA)를 선택한다. |
   | 명령에서 주소 두 바이트 읽기 | `pc=1`은 PC를 1 늘린다. `lo=1`은 읽은 하위 바이트를 L에 저장한다. `ea=1`은 이번에 읽은 상위 바이트와 L을 합쳐 EA에 저장한다. |
   | 읽은 값에 1 더하고 보관하기 | `lhs=0, alu=5`는 읽은 바이트에 1을 더한다. `original=1`은 원본을, `tmp=2`는 계산 결과를 각각 저장한다. `N=2, Z=2`는 결과의 부호와 0 여부를 기록한다. |
   | 읽기 또는 쓰기 선택하기 | **write control**은 4비트다. 0이면 읽고, 8이면 원본을, 9이면 결과를 데이터 버스로 내보낸다. CPU 바깥의 **write** 핀은 1비트여서 두 쓰기 모두 1이다. |

   | state | 상승 에지 직전 버스 | 스스로 결정할 것 |
   |---|---|---|
   | `14F` | `$8001`에서 `$00` 읽기 | 하위 바이트를 어디에 담고 PC를 어떻게 바꿀까? |
   | `14E` | `$8002`에서 `$02` 읽기 | 두 바이트를 어디에 합치고 다음 명령 주소를 어떻게 준비할까? |
   | `14D` | `$0200`에서 `$42` 읽기 | 같은 에지에서 원본·결과를 어떻게 따로 보관하고 플래그를 갱신할까? |
   | `022` | `$0200`에 `$42` 쓰기 | 첫 쓰기에 어느 레지스터를 고를까? |
   | `021` | `$0200`에 `$43` 쓰기 | 마지막 쓰기 뒤 어느 행에서 다음 opcode를 읽을까? |

3. 종이에 적은 값을 각 ROM에 입력한다. `state`에 한 행씩 주고 해당 시트의 Output에서 설계한 값이 보이는지 확인한다. 특히 `022`와 `021`에서는 같은 주소를 선택하며 `write`와 `next`가 각각 달라야 한다.

<details>
<summary>다섯 행을 입력한 뒤 기준값과 대조하기</summary>

| state | 0이 아닌 제어값 |
|---|---|
| `14F` | `lo=1, pc=1, next=14E` |
| `14E` | `ea=1, pc=1, next=14D` |
| `14D` | `address=1, alu=5, original=1, tmp=2, N=2, Z=2, next=022` |
| `022` | `address=1, write=8, next=021` |
| `021` | `address=1, write=9, next=001` |

</details>

### 세 부품으로 INC 실행하기

1. 제어 시트를 **Save**한다. 새 CPU 시트에 2절 표대로 Input·Output을 놓고 **Import subcircuit**으로 ALU·주소·제어 파일을 배치한다. `cpu.txt`의 각 서브회로 연결은 핀 Label로 찾는다. `stall`을 반전한 `run`을 만들고, 제어 주소를 저장하는 **9비트 Register**의 EN에 잇는다. Q를 제어 회로의 state에, dataIn을 opcode에 준다.
2. ALU의 A·X·Y·S 입력은 각각의 레지스터 Q, data 입력은 dataIn을 받는다. ALU의 result를 A·X·Y의 D로 나눈 뒤 `dest = 1, 2, 3`을 각각 검사해 run과 AND한 결과를 해당 EN에 준다. `RMW original`은 `original AND run`일 때 dataIn을 저장하고, `tmp=2`일 때 `Operand temporary`에 ALU의 result를 저장한다. 주소 회로의 addr를 CPU의 addr에, 쓰기 MUX의 8·9번 채널을 각각 원본·결과 레지스터 Q에 잇는다. 나머지 연결은 `cpu.txt`를 따른다.
3. 다음 상태는 먼저 분기 조건으로 `next`와 `alternate` 중 하나를 고른다. fetch에서는 opcode가 고른 `dispatch`를 사용하고, 대기 중인 NMI가 있으면 대신 행 7을 사용한다. 이 결과를 제어 주소 Register의 D에 잇는다. NMI의 두 Register 결선은 아래에 있다.
4. CPU 전체를 `My INC CPU`로 **Save**한다. 아래 검사는 그 파일의 CPU 핀에 메모리를 연결한다. 리셋 뒤 `$8000`에서 시작하여 위 표의 읽기·쓰기 주소, 두 번의 쓰기 데이터, 다음 fetch 주소 `$8003`을 확인한다. 두 번째로 피연산자를 `$12AB`, 원본을 `$FF`로 바꿔 결과가 `$00`이 되는지도 확인한다. 이 단계는 리셋·fetch·INC 제어행만으로 실행할 수 있다.

```sh
node tests/nes-cpu.mjs --stage inc --circuit "/경로/My INC CPU.logic.json"
```

`cycle 6 address`가 다르면 `14E`에서 유효 주소를 저장했는지, `14D`에서 EA를 골랐는지 본다. `cycle 7 write data`에서 `$43`이 나오면 첫 쓰기에 결과를 고른 것이다. `022`의 `write` 값과 쓰기 MUX의 8번 채널을 확인한다.

### 나머지 제어행 채우고 첫 프로그램 다시 실행하기

1. INC 시험판을 보관하고 CPU 이름을 `My full CPU`로 바꾼다. 부모에서 **제어 부품을 더블클릭**해 그 시트의 ROM을 편집한다. n2의 **Edit contents**에서 전체 텍스트를 `opcode-entry.txt`의 내용으로 교체한다. 나머지 ROM도 `node scripts/nes/recipe.mjs cpu /control n3`처럼 해당 ID로 출력한 전체 초기값을 붙여 넣는다. 이 표에는 방금 작성한 INC와 다른 명령들이 공유하는 행도 들어 있다. 총 353개 행에서 리셋은 0과 8, fetch는 1, 정지는 9다. [필드별 선택값](../../scripts/nes/cpu.mjs) · [명령별 제어행](../../scripts/nes/cpu-microcode.mjs)
2. 부모 탭에서 **Save**로 전체 CPU를 저장한다. 제어 부품을 선택해 **Save part source**로 새 제어 시트도 꺼낸다. 이 파일을 단독으로 열고 `state=0x001`, `opcode=0xA9`를 주면 `fetch=1, dispatch=$0F1`이다. `state=0x0F1`로 바꾸면 `dest=1, pc=1, next=1`이다. 아래 명령은 이 제어 파일의 리셋·LDA·STA 신호와 INC의 원본·결과 저장 및 플래그 선택을 점검한다.

   ```sh
   node tests/nes-cpu.mjs --stage control --circuit "/경로/My control.logic.json"
   ```

3. 전체 CPU를 단독으로 열고 3절의 42 쓰기를 다시 실행한다. `clk`가 Input이면 3절 표의 dataIn을 넣은 뒤 **Select**에서 `clk`를 `0 → 1 → 0`으로 두 번 클릭해 한 주기를 보낸다. 9비트 제어 주소 Register의 Q는 상승 에지마다 `000 → 008 → 001 → 0F1 → 001 → 0C5 → 0C4 → 001`(16진수) 순서로 이동한다. `0C4`에서는 `addr=$0010, dataOut=$2A, write=1`이다. 행이 맞고 A가 0이면 ALU의 `lhs=0`(data)과 A.EN을 확인한다. A가 42인데 주소가 0이면 앞 행 `0C5`의 `lo=1`과 L의 CLK를 확인한다. `--stage minimal`, `--stage boot`, `--stage inc`를 모두 이 CPU 파일에 쓸 수 있다.

### 명령 계열마다 배선 점검하기

| 명령·주소 방식 | 데이터가 지나는 곳 | 검산 예 |
|---|---|---|
| LDA, LDX, LDY, 전송 / STA, STX, STY | ALU의 통과 출력 → 선택한 Register. 저장은 Register → write MUX | LDA #$80 뒤 N=1, Z=0. STA는 플래그를 유지 |
| ADC, SBC, CMP / AND, ORA, EOR, BIT | ADC는 A+B+C, SBC는 A+NOT B+C, 비교는 캐리 입력 1. AND·OR·XOR는 ALU의 각 채널 | $7F+1에서 V=1, $FF+1에서 C=Z=1. BIT의 V,N은 메모리 bit 6,7 |
| ASL, LSR, ROL, ROR, INC, DEC | 시프트는 Splitter·Joiner로, 회전은 빈자리에 C를 넣는다. 메모리 연산은 읽은 원본을 저장한 뒤 원본과 결과를 차례대로 씀 | INC $0200에서 $42를 읽으면 연속 쓰기 값은 $42, $43 |
| 제로 페이지, 절대, 인덱스, 간접 | L과 다음 바이트를 합치고 X 또는 Y를 더한다. 제로 페이지 덧셈과 포인터의 다음 바이트 계산은 폭 8에서 먼저 수행 | $FF에 1을 더한 제로 페이지 주소는 $00. LDA $12FF,X에서 X=1이면 $1300을 읽는 데 추가 주기 |
| 분기와 JMP / JSR, RTS | 상대 분기는 4절의 target, JMP는 직접 주소 또는 포인터. JSR은 PC 상·하위 바이트를 스택에 쓰고 RTS가 이를 읽어 1을 더함 | 스택 주소는 $0100+S. 한 바이트 push 뒤 S 감소, pull은 S+1에서 읽음 |
| NMI, BRK, RTI / 상태 플래그 | 상태 P의 bit 7부터 N,V,1,B,D,I,Z,C. NMI에서는 B=0, BRK/PHP에서는 B=1. RTI는 P, PC 하위·상위 순서로 복원 | NMI는 $FFFA·$FFFB, BRK는 $FFFE·$FFFF 벡터 사용 |

NMI는 화면 회로에서 언제든 올라올 수 있다. 공통 clk로 `past ← nmi`를 저장하고 `rise = nmi AND NOT past`를 만든다. `pending.D = rise OR (pending.Q AND NOT(fetch AND run))`를 매 도트 갱신한다. CPU가 다음 fetch를 수행할 때 pending이 1이면 PC 증가를 멈추고 opcode 대신 NMI 행 7을 선택한다. DMA가 CPU를 세워 둔 동안 들어온 NMI도 이렇게 한 번 처리한다. 이 보드는 외부 NMI, BRK와 2A03의 이진 ADC/SBC를 구현한다. 리셋 벡터는 두 주기에 읽고 미정의 opcode는 다음 리셋까지 정지 행에 머문다.

## 6. 직접 만든 전체 CPU 검사하기

```sh
node tests/nes-cpu.mjs --circuit "/경로/My full CPU.logic.json" --stage full
```

검사기는 **최상위 공개 핀의 Label과 폭**으로 회로를 찾아 리셋, stall, NMI, 스택, BRK, RTI를 시험한다. 이어서 공식 opcode 151개를 각각 플래그가 서로 반대인 두 초기 상태에서 실행한다. 모든 주기의 주소를 읽기·쓰기 양쪽에서 대조한다. 페이지를 넘을 때의 보정 전 읽기도 포함한다. 명령 시작 신호와 쓰기 데이터도 기준 CPU와 대조하고, 상태 P와 A·X·Y·S도 스택과 메모리에 쓰게 해서 외부 핀에서 결과를 본다. 마지막 줄은 `All 151 official encodings matched the reference bus addresses, fetches, writes and register dumps`다. 주소·데이터 불일치는 메시지에 나온 opcode와 읽기/쓰기 단계를 위 표에서 찾는다.

검사를 통과한 뒤 내부 Clock을 사용했다면 **1비트 Input**으로 교체하고 `clk`로 이름을 붙인다. 기존 clk가 가던 모든 CLK 핀에 이 Input을 연결한다. 서브회로 몸체의 핀은 Input을 놓은 순서에 따르므로 Inspector에서 이름을 보고 결선한다. **Save**한 뒤 메인 보드에 가져간다. 메인 보드에서는 CPU가 세 도트마다 한 주기를 쓰고 DMA 동안 멈추도록 bus.stall을 cpu.stall에 연결한다. [메인 보드 결선](README.md#4-부품을-메인-보드에-연결하기)

기준 CPU와 두 실습 회로는 `node tests/nes-cpu.mjs`로 점검한다. 참조용 `nestest.nes`와 `nestest.log`를 가지고 있다면 아래 명령으로 기준 CPU의 첫 5,003개 명령 경계에서 PC, A, X, Y, P, S와 주기 수를 독립 실행 기록과 대조할 수 있다. [참조 ROM과 기록](https://github.com/christopherpow/nes-test-roms/tree/master/other)

```sh
node tests/nes-cpu.mjs /path/to/nestest.nes /path/to/nestest.log
```
