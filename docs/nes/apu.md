# APU 만들기 — CPU가 쓴 숫자를 소리로 바꾸기

APU(Audio Processing Unit)는 CPU의 쓰기 신호를 받아 음높이, 음량, 길이를 저장한다. 그다음 클럭마다 파형의 어느 위치를 내보낼지 계산한다. 먼저 빈 시트에 펄스 채널 하나를 조립해 출력이 0과 10 사이를 오가는지 본다. 그다음 시간에 따른 감쇠, 삼각파, 잡음을 만들고 네 채널을 스피커에 연결한다.

## 1. 빈 APU에 채널 자리 만들기

**New**로 빈 보드를 열고 이름을 `My APU`로 정한다. 최상위 핀을 다음처럼 놓는다. 괄호 속 숫자는 Data Bits다.

| 방향 | 핀 |
| --- | --- |
| Input | clk (1), cpuTick (1), reg (5), write (1), data (8) |
| Output | sample (8), status (8), sampleClock (1) |

이 보드 안에서 **New subcircuit**로 먼저 `Pulse 1`을 만든다. 이어서 만들 채널은 `Pulse 2`, `Triangle`, `Noise`다. 각 채널의 입력은 clk, tick, quarter, half, on, wr가 각각 1비트, reg가 2비트, data가 8비트다. 출력 sample은 4비트, active는 1비트다. Pulse 1에 이 핀들을 만든 뒤 부모 탭으로 돌아와 **Subcircuits**에서 채널을 골라 캔버스에 한 번 놓는다. 채널을 선택하고 **Save part source**를 누르면 그 채널만 꺼낼 수 있다. 상단 **Save**로 보관하는 파일은 APU 전체다. 다음 명령은 회로를 조립하면서 대조할 부품 속성과 실제 핀별 배선을 출력한다.

```sh
node scripts/nes/recipe.mjs apu
node scripts/nes/recipe.mjs apu /
node scripts/nes/recipe.mjs apu '/Pulse 1'
```

## 2. 펄스 채널의 데이터 경로 조립하기

1절에서 만든 `My APU` 보드의 **Subcircuits** 목록에서 `Pulse 1` 옆 **Edit**를 눌러 해당 시트를 연다. 아래 순서로 조립한다. 같은 계열끼리는 Data Bits를 맞추고 한 비트짜리 조건은 Register의 **EN**으로 보낸다. 모든 저장 부품의 **CLK**는 공통 클럭에 연결한다.

1. **쓰기를 구분한다.** 1절에서 만든 입력 핀 `data`(8비트), `reg`(2비트), `wr`(1비트)를 사용한다. Comparator로 `reg=0, 1, 2, 3`을 검사하고 각각을 `wr`와 AND한다. 첫 번째 신호로 8비트 `control` 레지스터에 data를 저장한다. bit 6~7이 duty 번호, bit 5가 길이 유지/엔벨로프 반복, bit 4가 고정 음량 선택, bit 0~3이 음량 또는 감쇠 주기다.
2. **타이머를 만든다.** 11비트 `period`에 두 번 나누어 쓴다. reg 2 쓰기는 아래 8비트를, reg 3 쓰기는 위 3비트를 교체한다. 별도의 11비트 `timer`에 Comparator, Adder, Multiplexer를 연결한다. `tick`이 1일 때 timer=0이면 period를 넣고, 아니면 1을 뺀다. 1을 빼는 회로는 같은 폭에서 모든 비트가 1인 상수를 더해도 된다. `timer=0 AND tick`을 다음 단계의 enable로 보낸다.
3. **duty를 읽는다.** 3비트 `duty-step` 레지스터를 0→1→…→7→0으로 순환시킨다. reg 3을 쓰면 위상 0으로 돌아간다. **Joiner**로 아래 3비트에 위상, 위 2비트에 duty 번호를 넣어 주소 5비트·데이터 1비트 ROM에 연결한다. 위상 0부터 순서대로 높은 칸은 duty 0에서 1번, duty 1에서 1·2번, duty 2에서 1~4번, duty 3에서 0번과 3~7번이다. ROM의 다른 주소는 0이다.
4. **주기를 검산한다.** 펄스의 `tick`은 APU 상위 시트에서 CPU 두 사이클마다 한 번 온다. period=8이면 타이머는 이 tick을 9번 받아야 다음 위상으로 간다. 즉 2 × (8+1) = 18 CPU 사이클마다 위상이 바뀐다. 8개 위상을 모두 거쳐야 파형 한 주기가 된다.
5. **길이와 음량을 고른다.** Data Bits 8, Address Bits 5인 `length-table` ROM의 주소에 reg 3에 쓴 data의 상위 5비트를 넣는다. 그 값을 8비트 `length`에 적재한다. on=0인 상승 에지에는 length를 0으로 지운다. on=1이고 길이 유지가 0이며 length>0일 때 half마다 1씩 줄인다. 같은 에지에 reg 3 쓰기가 있으면 새 길이를 적재한다. length>0, duty=1, 유효한 주기 조건을 모두 만족하면 4비트 음량을 내보낸다.

**첫 채널만 시험하기.** 먼저 음량으로 control[3:0]을 선택하고, `length>0 AND duty AND period≥8`이면 그 음량, 아니면 0을 sample에 보낸다. active에는 length>0을 연결한다. 두 ROM의 초기값은 아래 명령으로 얻는다. 해당 ROM의 **Edit contents**에 출력 전체를 붙여 넣고 **Apply**한다.

```sh
node scripts/nes/recipe.mjs apu '/Pulse 1' duty-patterns
node scripts/nes/recipe.mjs apu '/Pulse 1' length-table
npm run wasm
node tests/nes-apu.mjs --pulse "/경로/Pulse 1.logic.json"
```

마지막 명령에는 부모에서 **Save part source**로 꺼낸 내 Pulse 1 파일을 준다. 검사기는 on=1·tick=0에서 reg 0에 `0x9A`(50% duty, 고정 음량 10), reg 2에 8, reg 3에 0을 각각 한 사이클 쓴다. 이때 active=1, sample=0이다. 단독 검사에서 tick을 1로 유지하면 각 상승 에지가 채널 tick 한 번이다. wr=0·tick=1로 바꾸면 빈 타이머가 첫 에지에 울린다. 채널 tick 1~36에서 sample=10, 37~72에서 0, 73에서 다시 10이다. tick을 0으로 내리고 half를 열 사이클 주면 길이 10이 소진되어 active와 sample이 모두 0이 된다. 이 단계에서는 다른 세 채널이나 믹서를 조립하기 전에 잘못된 duty 주소나 타이머 분주를 찾을 수 있다.

**스윕으로 주기 바꾸기.** reg 1에 쓴 바이트를 sweep-control에 저장한다. bit 7은 허용, bit 4~6은 분주기 재로드값, bit 3은 감소 선택, bit 0~2는 시프트 횟수다. 논리 오른쪽 Shifter로 `delta = period >> shift`를 만든다. 증가 목표는 period+delta, 감소 목표는 Pulse 1에서 period−delta−1, Pulse 2에서 period−delta다. 11비트 Adder의 Cout으로 증가 목표의 넘침을 검출한다. period<8이거나 증가 방향에서 넘치면 음소거한다.

감소 목표를 만드는 11비트 Subtractor의 A에는 period, B에는 delta, Bin에는 1을 넣는다. 3비트 sweep-divider와 1비트 sweep-reload를 만든다. reg 1을 쓰면 reload를 세운다. half가 오면 divider=0 또는 reload=1일 때 분주기를 재로드하고, 그 밖에는 하나 줄이며 reload를 지운다. 에지 **직전**에 divider=0이고 sweep 허용·shift≠0·길이 활성·주기 유효이면 그 half에서 period를 목표값으로 바꾼다. period의 D는 reg 3 쓰기, reg 2 쓰기, 스윕 갱신 순으로 고른다.

## 3. 시간에 따라 음량 줄이기

1. `Pulse 1` 안에 1비트 `envelope-start`, 4비트 `envelope-divider`와 `envelope-level`을 놓는다. reg 3 쓰기는 start를 세운다. 다음 quarter 신호에서 start가 1이면 level에 15, divider에 control의 하위 4비트를 넣고 start를 지운다.
2. 이후 quarter마다 divider를 감소시킨다. divider가 0이면 다시 로드하고 level을 한 단계 줄인다. level이 0에 도달하면 그대로 유지하고, control bit 5가 1이면 15부터 반복한다.
3. control bit 4를 MUX 선택 핀에 잇는다. 1이면 고정 음량인 control 하위 4비트, 0이면 envelope-level을 선택한다. `0xBF`는 bit 4가 1이어서 레벨 15가 바로 출력된다.

**Pulse 2 복제하기.** Pulse 1에 엔벨로프까지 연결한 뒤 그 시트에서 전체 선택·복사한다(Ctrl+A, Ctrl+C 또는 Mac에서 ⌘A, ⌘C). 부모에서 **New subcircuit**로 빈 Pulse 2를 만들고 붙여 넣는다. 감소 목표 Subtractor의 Bin만 1에서 0으로 바꾼다. 부모에 Pulse 2를 놓았을 때 reg(2), data(8), sample(4), active(1) 등 포트가 Pulse 1과 같아야 한다. 예를 들어 period=16·shift=1로 한 번 감소시키면 Pulse 1은 7이 되어 음소거되고 Pulse 2는 8이 되어 계속 울린다.

상위 시트의 16비트 `frame-sequencer`를 CPU tick마다 1 증가시킨다. 초기 4단계 모드에서 7,457·14,913·22,371·29,829번째 CPU 사이클에 quarter가 발생한다. 두 번째·네 번째에는 half도 발생하고, 29,830번째에 다시 0부터 센다. 5단계 모드에서는 네 번째 quarter/half가 37,281번째로 이동하고, 37,282번째에 다시 시작한다.

비교기는 상승 에지 직전의 frame-sequencer 값을 읽는다. 따라서 7,457번째 CPU 사이클의 quarter는 `cpuTick AND (frame-sequencer=7456)`으로 만든다. 다른 시점도 표기한 사이클 번호에서 1을 빼서 비교한다. `$4017` 쓰기의 data bit 7로 모드를 저장하고 카운터를 0으로 되돌린다. bit 7이 1인 그 쓰기 자체도 quarter와 half의 OR 입력에 연결한다.

## 4. 삼각파의 계단과 잡음 만들기

부모에서 두 채널을 각각 **New subcircuit**로 만들고 1절의 핀을 배치한다. 둘 다 reg 3 쓰기에서 같은 length-table로 길이를 적재하고 active에 length>0을 내보낸다. Triangle의 길이 유지 비트는 control[7]이고 Noise는 펄스와 같은 control[5]다. Noise에는 3절의 엔벨로프도 연결한다.

### 삼각파

1. `Triangle` 시트에서 5비트 `wave-step`과 펄스에서 만든 타이머 방식을 연결한다. 이 채널의 타이머는 CPU tick마다 진행한다. wave-step의 하위 4비트와 그 NOT을 4비트 MUX에 연결한다. bit 4가 0이면 NOT 쪽, 1이면 원래 하위 4비트를 고른다. 위상 0~15의 출력은 15에서 0까지 내려가고, 16~31의 출력은 0에서 15까지 올라간다. level 0과 15가 경계에서 각각 두 번 이어지는 32단계 파형이다.
2. 위상 진행 enable에는 타이머 펄스, `length>0`, 7비트 `linear-counter>0`을 AND한다. `$4008`의 하위 7비트가 linear counter의 재로드 값이다. `$400B`를 쓰면 1비트 재로드 플래그를 세운다. quarter에서 이 플래그가 1이면 counter를 로드하고, 0이고 counter가 남았으면 1 줄인다. `$4008` bit 7이 0이면 그 quarter 뒤 플래그를 지운다. bit 7이 1이면 플래그와 길이를 유지한다. 두 카운터 중 하나가 0이 되면 DAC는 마지막 위상을 유지한다.
3. **APU 조립 후**에는 6절의 시험판을 새로 열고 cpuTick=1에서 다음 쓰기를 각각 한 사이클 실행한다. `$4015=0x04`, `$4008=0x81`, `$400A=0x02`, `$400B=0x00`, `$4017=0x80` 순서다. 이제 `status=4`, `linear-counter=1`, `wave-step=0`이다. write를 0으로 내리고 두 사이클 진행하면 위상 1, 메인 sample 61이다. 그다음 세 사이클 뒤에는 위상 2, sample 58이 된다.

삼각파 단독 검사는 tick=0·on=1로 시작한다. reg 0·2·3에 차례로 `0x81`, 2, 0을 쓰고 quarter를 한 사이클 보내 재로드한다. tick=1로 바꾸면 첫 사이클에 채널 sample이 15에서 14로 내려가고 세 사이클 더 지나면 13이 된다. on을 끄면 이 값이 유지된다.

```sh
node tests/nes-apu.mjs --triangle "/경로/Triangle.logic.json"
```

### 잡음

1. `Noise` 시트에서 15비트 `noise-shift-register`를 놓는다. 타이머가 울리면 각 비트를 낮은 자리로 한 칸 옮긴다. 비어 있는 bit 14에는 bit 0과 탭 비트를 XOR한 값을 넣는다. 탭은 `$400E` bit 7이 0이면 bit 1, 1이면 bit 6이다. 이런 회로를 선형 피드백 시프트 레지스터(LFSR)라고 한다. 시작값이 0이면 첫 tick에서 1을 넣어 패턴이 진행되게 한다.
2. `$400E` 아래 4비트를 `noise-periods` ROM에 넣어 16개 속도 중 하나를 고른다. 0을 고르면 4 CPU 사이클마다 한 번 시프트한다. 길이가 남아 있고 LFSR bit 0이 0인 때만 엔벨로프의 음량을 내보낸다.
3. **APU 조립 후**에는 6절의 시험판을 새로 열어 cpuTick=1로 두고 `$4015=0x08`, `$400C=0x3F`, `$400E=0x00`, `$400F=0x00`을 각각 한 사이클씩 쓴다. write를 내렸을 때 `status=8`, LFSR 값은 1이다. 한 사이클 뒤 LFSR은 `0x4000`이 되고 메인 sample은 65에서 98로 바뀐다.

채널만 검사할 때는 아래 표로 noise-periods를 먼저 채운다. 검사기는 tick=0·on=1에서 reg 0·2·3에 차례로 `0x3F`, 0, 0을 쓴다. tick을 올리면 첫 사이클에 LFSR이 1이 되어 sample=0이고, 다섯째 사이클에는 LFSR이 `0x4000`이 되어 sample=15다.

```sh
node tests/nes-apu.mjs --noise "/경로/Noise.logic.json"
```

### 음원 ROM 채우기

다음 표에서 주소 순서는 0부터다. 숫자는 10진수이며 잡음 주기의 단위는 CPU 사이클이다. 타이머가 0인 한 사이클도 주기에 포함하므로 잡음 ROM에 저장하는 값은 **주기−1**이다.

| ROM | Address Bits / Data Bits | 주소 0부터 쓸 값 |
| --- | --- | --- |
| duty-patterns | 5 / 1 | 2절의 네 duty 패턴을 8칸씩 배치한다. |
| length-table | 5 / 8 | 10, 254, 20, 2, 40, 4, 80, 6, 160, 8, 60, 10, 14, 12, 26, 14, 12, 16, 24, 18, 48, 20, 96, 22, 192, 24, 72, 26, 16, 28, 32, 30 |
| noise-periods | 4 / 12 | 주기 4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068에서 각각 1을 뺀 값 |

**Edit contents**는 한 줄에 16진수 주소와 데이터 하나를 받는다. 아래 명령을 하나씩 실행해 해당 ROM의 **Edit contents**에 출력을 붙여 넣고 **Apply**한다. length-table 출력은 네 채널에서 공용으로 쓴다. 예를 들어 잡음 ROM의 첫 행은 `0: 003`, 마지막 행은 `F: FE3`이다.

```sh
node scripts/nes/recipe.mjs apu '/Pulse 1' duty-patterns
node scripts/nes/recipe.mjs apu '/Pulse 1' length-table
node scripts/nes/recipe.mjs apu /Noise noise-periods
```

## 5. 네 채널을 스피커에 연결하기

**상위 시트와 연결하기.** 4비트 Register에 `write AND reg=$15`일 때 data[3:0]을 저장한다. bit 0부터 차례로 Pulse 1, Pulse 2, Triangle, Noise의 on에 연결한다. 모든 채널의 reg와 data에는 각각 외부 reg[1:0]과 data를 넣는다. quarter와 half도 네 채널에 공통으로 연결한다. 각 채널의 wr는 `write AND (reg[4:2]=채널 번호)`다. 1비트 Register `even-cpu-cycle`은 cpuTick마다 반전하고, 두 펄스의 tick은 `cpuTick AND even-cpu-cycle`이다. Triangle과 Noise의 tick에는 cpuTick을 직접 연결한다. 네 채널의 active를 같은 순서대로 status[3:0]에 모으고 상위 네 비트는 0으로 채운다. 완성 보드의 write는 CPU 버스에서 해당 쓰기 주기에만 켜 준다. 이 결선에서 Pulse 1은 $4000~$4003, Pulse 2는 $4004~$4007, Triangle은 $4008~$400B, Noise는 $400C~$400F를 받는다.

1. **펄스 합을 주소로 바꾼다.** 두 펄스의 4비트 sample을 각각 **Bit Extender → Zero**로 5비트까지 늘린 뒤 **Adder**에 넣는다. 합 0~30을 Address Bits 5, Data Bits 8인 ROM `pulse-mixer`의 주소에 연결한다. 예를 들어 펄스 1 레벨이 15이고 펄스 2가 0이면 15번 내용을 읽어 38을 얻는다.
2. **직접 DAC를 만든다.** 7비트 Register `DMC-direct-DAC`의 D에 data 하위 7비트를 연결한다. `write AND reg=0x11`을 EN에 넣는다. CPU가 `$4011`에 쓰면 DAC는 다음 쓰기까지 그 레벨을 유지한다. 6절의 시험판을 새로 열어 cpuTick=1로 두고 `$4011=0x7F`를 한 번 쓰면 DAC 값 127, status 0, sample 173을 확인할 수 있다.
3. **삼각파·잡음·직접 DAC도 표를 만든다.** 색인은 `3 × 삼각파 + 2 × 잡음 + 직접 DAC`다. 2배는 Joiner로 최하위에 0 한 비트를 붙이고, 3배는 여기에 원래 값을 더한다. 모두 8비트로 맞춰 합하면 0~202다. 이 합으로 Address Bits 8, Data Bits 8인 ROM `triangle-noise-DAC-mixer`를 읽는다. 두 ROM의 출력을 8비트 Adder로 더해 `sample`에 보낸다. 두 표는 소리가 커질수록 출력의 증가폭이 달라지는 NES 믹서를 근사한다. `apu.mjs`의 `curve`가 표의 각 바이트를 계산하므로 ROM을 선택해 **Edit contents**에서 값을 대조할 수 있다. [믹서 표 계산과 연결](../../scripts/nes/apu.mjs)
4. 별도의 7비트 레지스터 `sample-divider`에 Adder와 MUX를 연결해 **공통 마스터 클럭**을 0~111까지 센다. 값이 111인 동안 `sampleClock`이 1이고 다음 사이클에는 0이다. 완성 보드의 마스터 5,369,318 Hz에서는 초당 약 47,940번 샘플을 수집한다.

믹서 ROM의 주소를 i라고 하면 0번은 두 표 모두 0이다. i>0에서 펄스 표는 `round(255 × 95.52 ÷ (8128/i + 100))`, 삼각파·잡음·DAC 표는 `round(255 × 163.67 ÷ (24329/i + 100))`를 저장한다. round는 가장 가까운 정수로 반올림한다. 다음 두 출력을 각각 해당 ROM에 붙여 넣는다. 사용하지 않는 주소는 0으로 둔다.

```sh
node scripts/nes/recipe.mjs apu / pulse-mixer
node scripts/nes/recipe.mjs apu / triangle-noise-DAC-mixer
```

## 6. 내 APU에 CPU 대신 네 번 쓰기

먼저 부모에서 **Save**로 `My APU`를 저장한다. 새 빈 보드에 **Import subcircuit**로 그 파일을 배치한다. Clock을 clk에, 조작용 Input 네 개를 cpuTick·reg·write·data에 연결한다. sample·status·sampleClock에는 폭이 같은 Output을 하나씩 달고 같은 이름을 붙인다. 이 시험판에서 입력을 바꾸면 **Step**이 내 APU의 클록을 구동한다. 게임 보드에 가져갈 파일은 시험판을 만들기 전에 저장한 `My APU`다.

**Select**로 1비트 입력 cpuTick을 켠다. 완성 NES에서는 도트 세 개마다 이 입력이 한 사이클 동안 올라간다. 독립 실습에서는 1로 유지한다. 클럭을 진행하기 전 status는 0, sample은 65다. 삼각파가 위상 0의 레벨 15를 유지해 믹서 색인 45를 읽기 때문이다. 시험판을 **Save**해 두면 매 실험을 **Open**으로 처음부터 다시 시작할 수 있다.

CPU 주소 `$4000`~`$4017`에서 APU의 `reg` 핀으로 오는 것은 하위 5비트다. 따라서 `$4015`를 쓰려면 `reg`에는 `0x15`를 입력한다. 아래에서 **한 사이클**은 CLK가 0인 상태에서 **Step 두 번**이다. 첫 번째가 상승 에지라서 데이터를 저장하고, 두 번째는 클럭을 다시 0으로 내린다.

1. `write`를 1로 올린다. `cpuTick`도 1로 둔다. `reg`나 `data` 같은 버스 입력은 신호 모니터의 행을 선택한 뒤 Inspector의 **Input value**에 표의 값을 입력하고 Enter를 누른다.
2. 표를 위에서 아래로 한 줄씩 실행한다. 한 줄의 두 입력값을 모두 설정한 다음에만 한 사이클을 진행한다. 표의 출력은 그 사이클이 **끝난 뒤**의 값이다.

| 누적 사이클 | CPU 주소 | reg | data | 저장하는 값 | status / sample |
| --- | --- | --- | --- | --- | --- |
| 1 | $4015 | 0x15 | 0x01 | 펄스 1의 길이 카운터 허용 | 0 / 65 |
| 2 | $4000 | 0x00 | 0xBF | 50% duty, 길이 유지, 고정 음량 15 | 0 / 65 |
| 3 | $4002 | 0x02 | 0x08 | 주기의 하위 8비트에 8 | 0 / 65 |
| 4 | $4003 | 0x03 | 0x00 | 주기 상위 3비트에 0, 길이 표의 0번(10) 로드, duty 위상 0 | 1 / 65 |

3. `write`를 0으로 내린다. 이때부터 `write`를 0으로 유지해야 타이머가 진행되는 동안 위상이 반복해서 초기화되지 않는다. `Pulse 1` 시트에서 `period = 8`, `length = 10`, `duty-step = 0`을 확인한다. 메인 시트의 `status` bit 0은 길이가 0보다 크다는 뜻이다.
4. 메인 또는 채널 시트에서 **Step 36번**(18사이클)을 더 보낸다. 누적 22사이클에서 `duty-step`이 1, `Pulse 1.sample`이 15, 메인 `sample`이 `01100111`(103)이 된다. 펄스 표의 15번 값 38과 삼각파·잡음·직접 DAC 표의 45번 값 65를 더한 결과다. 속도를 올려서 확인하려면 입력을 그대로 둔 채 **Run**으로 진행하고 **Pause**에서 멈춘다.

| 누적 사이클 | duty-step | 믹서 sample | 확인할 변화 |
| --- | --- | --- | --- |
| 4~21 | 0 | 65 | 첫 위상을 유지한다. |
| 22~39 | 1 | 103 | 펄스가 켜진다. |
| 76~93 | 4 | 103 | 50% duty 패턴의 마지막 높은 구간이다. |
| 94~111 | 5 | 65 | 펄스가 내려간다. 111에서는 `sampleClock`도 1이다. |
| 112 | 6 | 65 | `sampleClock`이 0으로 돌아간다. |

**엔벨로프의 첫 두 레벨 확인하기.** 새 시험판에서 cpuTick=1로 놓고 `$4015=0x01`, `$4000=0xA0`, `$4002=0x08`, `$4003=0x00`을 한 사이클씩 쓴다. write=0으로 18사이클 보내 duty가 높은 구간에 둔다. `$4017=0x80`을 한 사이클 쓰면 quarter와 half가 즉시 들어가 envelope-level=15, sample=103이 된다. 같은 값을 한 사이클 더 쓰면 감쇠 주기가 0이므로 level=14, sample=101이다. write를 내린다.

**소리 듣기.** 저장한 시험판을 새로 열고 위 네 번 쓰기를 반복하되 `$4002=0x3F`로 쓴다. 마지막 쓰기 후 write=0, cpuTick=1을 유지한다. **Runtime I/O → Configure → Speaker**에서 상위 sample을 **Audio sample**, sampleClock을 **Sample clock ↑**로 지정하고 **Apply**한다. **Enable sound**를 누르고 **Fast**에서 **Clock (Hz)**를 `224000`으로 설정한 뒤 **Run**을 누른다. 음의 주파수는 224,000 ÷ (2 × 64 × 8) = 218.75 Hz다. 완성 NES 보드에서는 CPU tick을 분주기가 구동한다.

## 7. 완성 보드에서 검증하고 구현 범위 읽기

입력 clk가 있는 내 APU 보드를 **Save**한다. 다른 보드의 하위 부품으로 만들었다면 부모 시트에 배치한 APU를 선택해 **Save part source**로 꺼낸다. 아래 첫 검사에 이 파일을 주면 외부 핀에서 두 펄스의 22번째 사이클, 감소 스윕의 채널별 차이, 두 프레임 모드의 길이 만료, 엔벨로프, 삼각파, 잡음, 직접 DAC, 111번째 사이클의 샘플 클록을 각각 확인한다. 단독 실습판처럼 clk가 Clock으로 된 파일도 사용할 수 있다. 인자를 생략하면 기준 APU가 검사 대상이다. 마지막 명령은 작은 프로그램으로 기준 NES 보드의 CPU를 구동해 스피커에 여러 값의 PCM 바이트가 도달하는지 검사한다. PCM 한 바이트는 그 순간의 파형 레벨이다. [채널별 입력과 기대값](../../tests/nes-apu.mjs) · [전체 보드 검사](../../tests/nes-board.test.mjs)

```sh
npm run wasm
node tests/nes-apu.mjs "/경로/My APU.logic.json"
node --test --test-name-pattern="programs the speaker" tests/nes-board.test.mjs
```

이 회로가 구현한 음원은 펄스 두 채널, 삼각파 한 채널, 잡음 한 채널이다. `$4015`의 하위 네 비트로 채널 길이를 제어하며 읽기 결과도 이 네 길이의 활성 상태다. `$4011` 쓰기는 삼각파·잡음과 함께 믹서에 전달된다. 실기와의 차이에는 DMC가 메모리에서 바이트를 가져와 자동으로 델타 샘플을 재생하는 기능, DMC·프레임 IRQ, 아날로그 필터 및 `$4017` 쓰기의 하드웨어 지연이 있다. 이 동작들을 사용하는 다른 카트리지에서는 음량·음색 또는 인터럽트 동작이 달라진다. [APU 회로 생성기](../../scripts/nes/apu.mjs)

완성 배선을 편집기에서 대조하려면 `node scripts/nes/build.mjs apu /tmp/apu.logic.json`을 실행해 별도 탭에서 **Open**한다. 이 참고판은 clk 위치에 Clock이 있다. 6절의 실험을 하려면 cpuTick을 켜고 새로 연 상태에서 시작한다.
