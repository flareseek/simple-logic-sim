# 2A03의 CPU 만들기

CPU는 클록이 올라갈 때마다 버스에서 한 바이트를 받아 레지스터에 넣거나, 바이트 하나를 메모리에 쓴다. 이 장에서 만들 회로는 전원을 켠 뒤 시작 주소를 읽고, `LDA #$2A`로 수를 하나 저장하고, `STA $10`으로 그 수를 메모리에 쓰는 데까지 손으로 돌려 볼 수 있다. `$`는 16진수 표기다. 예를 들어 `$2A`는 10진수 42다.

## 1. 레지스터 한 개로 클록 실험하기

1. 빈 회로에 **Input**, **Register**, **Clock**, **Output**을 한 개씩 놓는다.
2. Input, Register, Output을 차례로 선택하고 각각의 **Data Bits**를 8로 설정한다. 바이트 한 개가 8비트다. Clock은 1비트다.
3. Input 출력을 Register의 데이터 입력 D에, Clock 출력을 Register의 클록 입력에 연결한다. Register 출력 Q를 Output에 연결한다. EN과 CLR은 기본값으로 둔다. 이 상태에서 EN은 1이고 CLR은 0이다.
4. Input의 값을 `0x2A`로 설정하고 **Step**을 한 번 누른다. 클록이 0에서 1로 올라가면 Q에 `00101010`이 남는다.
5. Input을 `0x17`로 바꾼다. 다음 Step은 하강 에지여서 Q는 여전히 `00101010`이다. 한 번 더 누르면 Q가 `00010111`이 된다.

완성 CPU의 A(누산기), X와 Y(인덱스), S(스택 포인터)는 이 8비트 Register를 사용한다. PC는 다음에 읽을 명령의 주소를 보관한다. PC에 **Data Bits = 16**인 Register를 쓰면 `$0000`부터 `$FFFF`까지 65,536곳을 가리킬 수 있다.

## 2. 주소와 데이터에 핀 배정하기

CPU를 하나의 서브회로로 만들 때 **Input**과 **Output**에 아래의 폭과 이름을 준다. 같은 표 안의 방향별 순서가 완성 부품의 위에서 아래 핀 순서다.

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

## 3. 덧셈과 상태 비트 연결하기

1. 8비트 Register A의 Q와 8비트 dataIn을 **Adder**의 A, B에 연결한다. Adder의 폭을 8로 설정한다. 1비트 Register C의 Q를 캐리 입력에 연결한다.
2. 8비트 결과를 A의 D로 돌려 보낸다. Adder의 1비트 캐리 출력을 C의 D에 연결한다. A와 C의 EN을 덧셈을 실행할 때만 1로 올리면 같은 클록에서 새 값이 저장된다.
3. 결과를 8비트 **Splitter**에 연결한다. 7번 출력은 새 N(음수)이다. **Comparator**로 결과와 `$00`을 비교한다. 같음 출력이 새 Z(제로)다.
4. 예를 들어 A가 `$FF`, 피연산자가 `$01`, C가 0이면 새 A는 `$00`, 새 C와 Z는 1이다. A가 `$7F`일 때 같은 덧셈을 하면 새 A가 `$80`이고 V(부호 있는 오버플로)가 1이다.
5. 같은 A 앞에 **Multiplexer**를 놓고 Adder 결과, AND 결과, OR 결과, 읽은 바이트를 다른 채널에 연결한다. 명령에 따라 선택 입력을 바꾸면 같은 Register가 여러 명령에 쓰인다. 완성 회로의 **8-bit arithmetic and logic**을 열고 `alu select`로 들어가는 선을 따라가면 각 연산을 볼 수 있다.

## 4. PC에서 오퍼랜드까지 주소 만들기

1. 16비트 PC의 출력과 상수 1을 Adder에 연결한다. 결과 `PC + 1`을 PC 입력 앞의 Multiplexer에 연결한다. CPU가 명령이나 피연산자 한 바이트를 소비할 때 이 채널을 선택한다.
2. `$AD $34 $12`는 `LDA $1234`다. 첫 바이트는 명령, 다음 두 바이트는 주소의 낮은 쪽과 높은 쪽이다. 낮은 바이트 `$34`를 8비트 `Operand low` Register에 보관한다.
3. 낮은 바이트와 다음에 읽은 높은 바이트를 각각 Splitter에 넣는다. 16비트 Joiner의 0–7번에 낮은 쪽, 8–15번에 높은 쪽을 잇는다. 이때 Joiner의 출력은 `$1234`다. 이 값을 `Effective address` Register에 넣고 주소 버스로 내보낸다.
4. `$BD $34 $12`처럼 X를 더하는 명령은 X를 16비트로 **Zero** 확장한 뒤 `$1234 + X`를 만든다. 제로 페이지 인덱싱은 8비트 Adder로 먼저 더하고 나서 16비트로 확장한다. 제로 페이지에서 `$FF + 1`은 `$0000`으로 돌아간다.
5. **PC and addressing modes**에서 `PC`, `Absolute address`, `Effective address`, `address select` 순서로 부품을 찾는다. 마지막 Multiplexer가 PC, 계산한 주소, 스택 주소, 인터럽트 벡터 중 하나를 버스로 연결한다.

## 5. 제어 ROM으로 실행 순서 정하기

어떤 클록에 PC를 증가시키고 어떤 클록에 A를 쓸지 결정하는 한 줄을 *마이크로명령*이라고 한다. `Microinstruction address` Register의 출력이 각 제어 ROM의 주소다. ROM의 한 행은 미리 정한 Multiplexer 채널, 쓰기 제어, 다음 행 주소를 출력한다.

1. 전원을 켜면 Register는 0이다. 0번 행은 `$FFFC`를 주소 버스에 보내고 그 위치의 바이트를 `Operand low`에 저장한다. 다음 행은 `$FFFD`를 읽어 높은 바이트와 합치고 PC를 채운다.
2. 1번 행은 새 명령을 읽는 행이다. PC를 주소 버스에 연결하고 `sync`를 올린다. 메모리에서 오는 8비트를 **Opcode entry** ROM의 주소 핀에 연결한다. 예를 들어 `$A9`가 들어오면 ROM은 `LDA #값`을 수행할 행 번호를 내보낸다.
3. `LDA #값`의 실행 행은 dataIn을 ALU의 통과 채널로 보내고 A와 N, Z를 갱신한다. PC를 한 칸 올리고 다음 행을 1로 정하면 또 다른 명령을 읽게 된다.
4. `STA $10`은 두 행을 더 사용한다. 먼저 PC에서 읽은 `$10`을 낮은 주소 Register에 보관한다. 그다음 행에서 `addr=$0010`, `dataOut=A`, `write=1`을 함께 내보낸다. 이때 RAM의 클록이 올라가야 쓰기가 끝난다.
5. **Microcode control store**를 열면 같은 주소에 물린 ROM마다 무엇을 선택하는지 이름으로 구분할 수 있다. 예를 들어 `pc control`은 PC의 입력, `write control`은 버스에 보낼 값을 정한다. 전체 명령표와 실행 행은 생성기의 `opcodeRows`와 `controlStore()`에 있다. [제어표 생성 코드](../../scripts/nes/cpu-microcode.mjs) · [레지스터와 ALU 배선](../../scripts/nes/cpu.mjs)

## 6. 완성된 CPU에 직접 바이트 공급하기

저장소 루트에서 실행한다. 생성기는 위 부품들과 배선을 편집기에서 읽을 수 있는 회로 파일로 쓴다. 단독 실습 파일에서는 `clk` 입력을 **Clock**으로 바꿔 주므로 보드에서 바로 Step을 누를 수 있다.

```sh
node scripts/nes/build.mjs cpu cpu.logic.json
npm run dev
```

1. 터미널의 로컬 주소를 열고 **Open**에서 `cpu.logic.json`을 선택한다. `nmi`와 `stall`은 0으로 둔다. 보드에 ROM을 연결하기 전이므로, 여기서는 사용자가 `dataIn` 값을 바꾸어 메모리 역할을 한다.
2. 신호 목록이나 캔버스에서 `addr` 출력을 찾는다. 초기값은 `1111111111111100`(`$FFFC`)이다. `dataIn`은 8비트 Input이다. 선택 후 속성 패널에서 표의 값을 입력하고 확정한다.
3. 표를 위에서 아래로 한 줄씩 실행한다. 첫째 줄은 **Step 1회**, 이후 각 줄은 **Step 2회**다. 둘째 줄부터 클록을 한 번 내리고 다시 올려야 다음 바이트를 읽는다.

| 현재 addr | dataIn에 쓸 값 | Step 후 확인할 신호 |
|---|---|---|
| `$FFFC` | `0x00` | `addr=$FFFD`, 시작 주소의 하위 바이트를 보관 |
| `$FFFD` | `0x80` | `addr=$8000`, `sync=1` |
| `$8000` | `0xA9` | `addr=$8001`, `sync=0` |
| `$8001` | `0x2A` | `addr=$8002`, `sync=1`, A에 `$2A` |
| `$8002` | `0x85` | `addr=$8003`, 제로 페이지 목적지를 기다림 |
| `$8003` | `0x10` | `addr=$0010`, `dataOut=$2A`, `write=1` |
| `$0010` | `0x00` | 쓰기를 마쳐 `addr=$8004`, `sync=1` |

주소가 계속 같으면 먼저 `stall`과 클록 위상을 확인한다. `$0080`에서 명령을 읽기 시작했다면 리셋 벡터 두 바이트의 공급 순서를 확인한다. 실제 카트리지를 연결하면 PRG ROM과 CPU 버스가 이 표의 `dataIn`을 각 주소에 맞게 공급한다.

## 7. 인터럽트로 화면 갱신 루틴 호출하기

1. NMI 입력과 직전 NMI 값을 비교한다. 지금 1이고 직전 값이 0이면 `NMI pending`을 세운다. 이 Register는 CPU가 DMA를 기다리는 중에도 요청을 기억한다.
2. CPU가 다음 명령을 읽을 시점에 요청이 있으면 현재 PC와 상태를 `$0100 + S`에서 시작하는 스택에 차례로 쓴다. S는 한 바이트를 쓸 때마다 1씩 감소한다.
3. `$FFFA`와 `$FFFB`에서 처리 루틴의 시작 주소를 읽어 PC를 바꾼다. 처리 루틴의 마지막 명령 `RTI`는 스택에서 상태와 PC를 복원한다. 같은 NMI 입력이 계속 높아도 새 요청은 다음 상승 에지에서 생긴다.
4. 아래 검사를 실행한다. 중단된 쓰기 재개, NMI 한 번 처리, 제로 페이지 경계, 스택 복귀와 BRK를 CPU 핀에서 검사한다.

```sh
npm run wasm
node tests/nes-cpu.mjs
```

출력의 `CPU bus, stalled NMI, RMW, stack, BRK and interrupt return passed`를 확인한다. 별도로 참조용 `nestest.nes`와 `nestest.log`를 가지고 있다면 다음 명령으로 첫 5,003개 명령 경계의 PC, A, X, Y, P, S, 클록 수를 비교할 수 있다. [참조 ROM과 실행 기록](https://github.com/christopherpow/nes-test-roms/tree/master/other)

```sh
node tests/nes-cpu.mjs /path/to/nestest.nes /path/to/nestest.log
```

이 회로는 공식 6502 인코딩 151개, 2A03의 이진수 ADC/SBC, NMI와 BRK를 구현한다. 리셋은 벡터 두 바이트를 읽는 두 주기로 단축했다. 이 보드의 외부 인터럽트 입력은 NMI 한 개이며, 미정의 opcode를 만나면 마이크로명령 주소가 정지 행에 머문다. [6502 명령표와 주소 지정 방식](https://www.masswerk.at/6502/6502_instruction_set.html)
