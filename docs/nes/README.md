# Logicbench로 NES를 만들어 Super Mario Bros. 실행하기

빈 Logicbench 보드에 회로를 만들어, **내가 저장한 NES에서 Super Mario Bros.의 WORLD 1-1을 시작하고 점프하는 것**이 목표다. 기본 부품은 게이트, 레지스터, 덧셈기, RAM, ROM이다. 이들로 CPU와 영상·소리 회로를 만들고 카트리지의 프로그램을 실행한다. 최종 실습에는 각자 준비한 `Super Mario Bros. (World).nes`를 사용한다. 중간 실습의 작은 프로그램은 이 문서와 저장소 코드로 만들 수 있다.

**편집기 실행 → 분주기 → RAM·ROM을 고르는 버스 → RAM에 42를 쓰는 CPU → 패드와 DMA → 게임의 부팅 명령 → 화면 → 소리 → 카트리지 실행** 순서로 진행한다. 표의 확인값이 나오면 다음 장으로 넘어간다. [실습 순서와 확인값](#3-부품을-하나씩-만들고-시험하기)

## 1. 편집기 열기

1. 터미널에서 이 저장소 폴더로 이동한다. `ls`를 실행했을 때 `Cargo.toml`과 `package.json`이 함께 보이는 위치다. `node --version`으로 Node.js 22.18 이상을, `rustup show active-toolchain`과 `cargo --version`으로 Rust 도구가 준비됐는지 확인한다. 명령을 찾을 수 없다면 Node.js와 Rust 안정판을 설치한 뒤 터미널을 다시 연다. [Node.js 설치](https://nodejs.org/en/download) · [Rust 설치](https://www.rust-lang.org/tools/install)
2. 아래 두 명령을 차례로 실행한다. 첫 실행은 Rust의 WebAssembly 빌드 도구도 준비한다. 터미널에 **Local** 주소가 표시되면 브라우저에서 연다. 이 터미널은 열어 두고 이후 실습 명령은 같은 저장소에서 두 번째 터미널을 열어 입력한다.

   ```sh
   npm ci
   npm run dev
   ```

3. 상단 **New**를 눌러 하단에 **0 components · 0 wires**, **Edge 0**이 보이는지 확인한다. 이전 작업이 있으면 먼저 **Save**로 보관한다. **New**에서 이전 작업을 닫을지 묻는 창이 뜨면 확인한다. 이제 2절에서 회로를 그린다.

완성된 게임 장면을 먼저 살펴보려면 **Examples → NES · NROM**을 열고 **F**를 눌러 전체 보드를 맞춘다. 예제에서는 왼쪽 아래에 있는 PRG ROM을 선택해 아래 카트리지 절차를 따른다. [게임 카트리지 넣기](#게임-카트리지-넣기) · [대조용 완성 회로](../../examples/nes.logic.json)

## 2. 빈 작업대에서 첫 세 사이클 만들기

먼저 게임 없이 CPU와 PPU가 시간을 나누는 회로를 만들어 본다. **Clock**은 0과 1을 교대로 낸다. 0→1을 상승 에지라고 부른다. **Register**는 상승 에지에서 D 입력을 저장하고 다음 에지까지 Q 출력에 유지한다. NES에서는 화면의 점 세 개를 처리할 때 CPU가 한 번 일한다.

**편집기가 처음이라면** 왼쪽 부품 목록에서 **Switch**를 누른 뒤 가운데 격자를 한 번 눌러 놓는다. 같은 방법으로 오른쪽에 **LED**를 놓는다. **Wire**(W)로 Switch 오른쪽 핀을 누르고 LED 왼쪽 핀을 누른다. **Select**(V)로 Switch를 클릭할 때마다 LED가 켜지고 꺼지면 신호 하나를 전달한 것이다. LED를 선택하면 오른쪽 **Inspector → Signal value**에서도 0과 1을 읽을 수 있다.

- 한 선에 담는 0 또는 1 한 자리가 **비트**다. 여러 비트를 함께 보내는 선을 **버스**라고 한다. 연결하는 두 **핀의 폭**이 같아야 한다. 예를 들어 2비트 Comparator는 2비트 값 두 개를 비교하고 등호 핀으로 1비트 결과를 내보낸다. 2비트는 `00, 01, 10, 11`로 0부터 3까지 표현한다.
- **AND**는 두 입력이 모두 1일 때, **OR**는 하나라도 1일 때 1이다. **NOT**은 0과 1을 뒤집는다. **MUX**(Multiplexer)는 선택 핀에 들어온 값에 따라 입력 하나를 출력으로 보낸다. 예를 들어 선택 핀이 1비트면 값 0에서 입력 0을, 값 1에서 입력 1을 고른다.
- **ROM**의 주소는 읽을 칸의 번호이고 그 칸의 내용이 데이터다. **RAM**은 클록과 쓰기 허용 신호로 칸의 값을 바꿀 수도 있다. 문서에서 `$2A`는 16진수 2A(십진수 42)이고, 다중 비트 Input에 입력할 때는 `0x2A`로 쓴다.

MUX·Adder·Register가 처음이면 [게이트로 선택하고, 더하고, 한 비트 기억하기](logic.md)에서 각각 1비트로 만들어 본 뒤 여기로 돌아온다.

1. **New**를 눌러 빈 보드를 연다. **Clock**, **Register**, **Adder**, **Comparator**, **Multiplexer**, **Output**을 하나씩 놓는다. 부품을 놓으면 오른쪽 Inspector에 속성이 열린다. 다른 부품은 **Select**로 몸체를 선택한다. 숫자와 Label을 입력한 뒤 **Enter**를 눌러 적용한다. Register에 `phase`라는 Label을 준다. Register, Adder, Comparator, Multiplexer의 **Data Bits**를 2로, Multiplexer의 **Select Bits**를 1로 둔다.
2. **Switch** 하나를 놓고 **Off (0)**에 둔다. **ROM** 세 개를 놓아 각각 **Data Bits = 2**, **Address Bits = 1**로 설정하고 Label을 `상수 0`, `상수 1`, `상수 2`로 정한다. **Wire**(W)로 Switch의 출력을 세 ROM의 주소 입력에 연결한다. 이제 세 ROM 모두 주소 0을 읽는다.
3. 상수 0 ROM은 비워 둔다. 상수 1 ROM을 선택해 **Edit contents**에 `00: 01`을 입력하고 **Apply**를 누른다. 같은 방법으로 상수 2 ROM에는 `00: 02`를 넣는다. 이렇게 만들면 나중에 분주기를 다른 보드에 꽂아도 세 상수가 부품 내부에서 공급된다.
4. Register의 Q와 상수 1을 Adder의 A, B에 연결한다. 그 결과는 `phase + 1`이다. Q에서 두 번째 선을 시작해도 기존 Adder 연결은 유지된다. Q와 상수 2를 Comparator의 두 입력에 연결한다. 비교기의 오른쪽 가운데 등호 핀이 `phase = 2`일 때만 1이 된다.
5. MUX의 입력 0에 합을, 입력 1에 상수 0을, 아래 선택 핀에 등호 출력을 연결한다. MUX 출력을 Register의 D에 돌려 넣는다. Clock을 Register의 CLK에 연결한다. 이 부품의 EN은 선이 없으면 1, CLR은 선이 없으면 0이다.
6. 등호 출력을 1비트 Output에도 연결하고 Label을 `cpuTick`으로 한다. **Select**로 Register 몸체를 선택한다. **Inspector → Signal value**에서 Q를, 그 아래 **Signal monitor**에서 Clock과 cpuTick을 읽는다. **Step** 여섯 번을 천천히 누르며 아래 표와 대조한다. Step 4에서 5로 넘어가는 상승 에지가 CPU가 버스를 사용하는 순간이다.

| 누른 Step 횟수 | CLK | phase | cpuTick |
| --- | --- | --- | --- |
| 0 | 0 | 00 | 0 |
| 1 | 1 | 01 | 0 |
| 2 | 0 | 01 | 0 |
| 3 | 1 | 10 | 1 |
| 4 | 0 | 10 | 1 |
| 5 | 1 | 00 | 0 |
| 6 | 0 | 00 | 0 |

![빈 보드에 배선한 분주기의 Step 3. Register의 Q는 10, Comparator의 등호 출력과 cpuTick은 1, MUX 출력은 00이다.](images/divider-step-3.png)

그림에서 Register의 오른쪽 Q를 따라가면 한 선이 Adder와 Comparator로 갈라진다. 이때 Adder는 `10 + 01 = 11`을 내지만 Comparator가 1이어서 MUX 출력은 `00`이다. 이 값이 왼쪽의 Register D로 돌아가 다음 상승 에지에 저장된다.

선이 연결되지 않고 **Width mismatch**가 보이면 양 끝 핀에 표시된 폭(예: `2b`)을 대조한다. Signal key에서 `Z`는 그 선을 구동하는 출력이 없거나 출력을 해제했다는 뜻이고, `X`는 값이 결정되지 않았다는 뜻이다. 먼저 신호를 내는 부품의 출력부터 따라간다.

Step 3에서 Q가 `10`인데 cpuTick이 0이면 Comparator의 등호 출력과 상수 2의 ROM 주소 0을 본다. Step 5에서 Q가 `11`이면 MUX가 입력 0의 덧셈 결과를 다시 저장한 것이다. 등호가 MUX의 선택 핀에, 상수 0이 입력 1에 연결됐는지 본다.

**직접 만든 분주기를 메인 보드에 가져가기**

1. **Select**(V)로 실습에 쓴 **Clock**을 선택하고 **Delete**를 누른다. 그 자리에 1비트 **Input**을 놓고 Label을 `clk`로 바꾼다. 이 Input의 출력을 Register의 CLK에 잇는다. 이제 메인 보드의 클록이 이 핀을 통해 분주기를 구동한다.
2. 상단 회로 이름 옆 연필(**Rename circuit**)을 눌러 `My divider`로 바꾸고 **Save**를 누른다. 내려받은 `.logic.json` 파일을 보관한다. 4절에서 파일을 가져올 때는 왼쪽 부품 목록 위의 **New subcircuit** 옆 **Import**를 누른다. 이 안내서에서 **Import subcircuit**이라고 부르는 버튼이다. 배치한 분주기 왼쪽에 `clk`, 오른쪽에 `cpuTick`이 하나씩 있어야 한다.

저장한 분주기를 바로 확인하려면 `node tests/nes-bus.mjs timing "/내/경로/My divider.logic.json"`을 실행한다. 마지막 인자에는 브라우저가 내려받은 파일의 실제 경로를 넣는다. `timing passed` 뒤에 그 경로가 나오면 외부 clk와 cpuTick으로도 위 표가 재현된 것이다.

위 표와 대조할 독립 실습판이 필요하면 다음 명령으로 생성해 **Open**한다.

```sh
mkdir -p /tmp/nes-lab
node scripts/nes/build.mjs timing /tmp/nes-lab/timing.logic.json
```

## 3. 부품을 하나씩 만들고 시험하기

아래 순서에서 각 장의 예상값을 확인한 뒤 다음 장으로 넘어간다. 모든 명령은 저장소 루트에서 실행한다. 명령 예시는 macOS·Linux 셸을 사용한다. Windows에서는 작업 폴더를 따로 만들고 출력 경로를 그 폴더로 바꿀 수 있다.

```mermaid
flowchart LR
    PAD["버튼 8개"] --> BUS["주소 디코더 · 패드 · DMA"]
    CPU["CPU"] <-->|"주소 · 읽기 · 쓰기"| BUS
    BUS <--> RAM["작업 RAM"]
    PRG["PRG ROM · 명령과 데이터"] --> BUS
    BUS <--> PPU["PPU"]
    CHR["CHR ROM · 타일 그림"] --> PPU
    PPU -->|"NMI"| CPU
    PPU -->|"RGB · 픽셀 · 프레임"| TV["화면"]
    BUS --> APU["APU"] --> SPK["스피커"]
```

카트리지에는 **PRG ROM**(게임 명령과 데이터)과 **CHR ROM**(8×8칸 그림 조각인 타일의 픽셀 데이터)이 있다. CPU는 PRG에서 명령을 읽고, 영상 회로인 **PPU**는 CHR에서 그림을 읽어 배경과 움직이는 물체를 그린다. 소리 회로인 **APU**는 CPU가 써 준 음높이·음량으로 파형을 만든다.

CPU가 `$8000`을 읽으면 주소 디코더가 PRG ROM의 바이트를 선택한다. 같은 CPU가 `$2007`에 쓰면 이번에는 PPU가 그 바이트를 받는다. 이렇게 주소가 목적지를 결정하므로 프로그램은 한 개의 데이터 버스로 여러 장치를 다룰 수 있다.

| 단계 | 직접 해 볼 일 | 도달할 확인값 |
| --- | --- | --- |
| 1 | 2절의 분주기에서 세 번째 상승 에지까지 Step | `phase`가 0으로 복귀 |
| 2 | [버스 2절](bus.md#2-주소에-따라-읽을-부품-고르기)에서 RAM과 PRG ROM을 고르는 회로를 만들고 `My memory bus`로 저장 | RAM의 `$0200`에 쓴 `$A5`가 `$0A00`에서도 읽히고, CPU 주소 `$FFFC`가 PRG 주소 `$7FFC`로 바뀜 |
| 3 | [CPU 1~3절](cpu.md)에서 최소 CPU를 만든 뒤 [첫 ROM 1절](first-rom.md#1-cpu와-버스로-ram-한-칸에-42-쓰기)에서 `My memory bus`와 연결 | 일곱 번째 상승 에지 뒤 RAM `$0010`에서 `$2A` 읽기 |
| 4 | [버스 3~5절](bus.md#3-패드의-버튼-여덟-개를-선-하나로-읽기)에서 패드와 DMA를 만들어 앞의 버스에 연결 | 패드 값 `0x89`가 A부터 `1,0,0,1,0,0,0,1`로 읽히고, DMA가 256바이트를 보낸 뒤 CPU가 재개됨 |
| 5 | [CPU 4~6절](cpu.md#4-마리오가-화면을-기다리는-데까지-확장하기)에서 부팅 명령을 만든 뒤 [INC 한 명령의 제어행](cpu.md#inc-0200-한-명령의-제어행-설계하기)을 직접 작성하고 전체 CPU로 확장 | `INC $0200`이 원본 `$42`와 결과 `$43`을 차례로 씀. 전체 CPU는 인터럽트에서 복귀 |
| 6 | [PPU](ppu.md)에서 배경과 스프라이트를 만든 뒤 [첫 ROM 2절](first-rom.md#2-ppu를-추가해-흰-화면-한-장-그리기)에서 기존 메인 보드에 연결 | [두 스프라이트가 겹친 곳](ppu.md#겹친-두-스프라이트에서-어느-색이-보일까)에서 0번의 빨강이 보임. 메인 보드의 두 번째 프레임은 256×240 전체가 흰색 |
| 7 | [APU](apu.md)를 만든 뒤 [첫 ROM 3절](first-rom.md#3-apu를-연결해-같은-카트리지에서-펄스음-듣기)에서 같은 보드에 연결 | 펄스 실습에서 65 → 103 → 65, 메인 보드에서 흰 화면과 펄스음 |
| 8 | [메인 보드 결선표](#4-부품을-메인-보드에-연결하기)를 점검하고 [내 게임 카트리지](#게임-카트리지-넣기)를 가져오기 | 타이틀 → WORLD 1-1 → 이동·점프·소리 |

### 부품 파일 보관하기

각 장에서 만든 회로를 다음 장에서도 쓴다. 내가 그린 파일은 한 폴더에 모으고, 최소 CPU·영상까지 연결한 보드·완성 보드처럼 다시 시험할 단계마다 다른 이름으로 **Save**한다. 이 안내서에서 `/tmp/nes-lab`은 비교용 파일을 만드는 폴더다. 브라우저의 **Save**는 브라우저가 정한 다운로드 폴더에 저장한다. **Open**은 편집 중인 보드를 교체하므로, 참고용 회로는 내 파일을 저장한 뒤 열거나 다른 브라우저 탭에서 연다.

| 어디에서 만들었는가 | 다음 장에서 쓸 파일을 얻는 방법 |
| --- | --- |
| 빈 최상위 보드에서 Clock으로 시험했다 | 모든 클록 연결을 적어 둔다. 시험용 Clock을 지우고 1비트 **Input** 하나에 Label `clk`를 준 뒤 같은 곳에 연결한다. **Save**로 저장한다. |
| 빈 최상위 보드에서 `clk` Input을 클릭해 시험했다 | `My memory bus`처럼 `clk`가 이미 1비트 Input인 부품은 **Save**한 파일을 바로 가져온다. |
| 부모의 **New subcircuit**로 만들었다 | 하위 시트에는 처음부터 `clk` Input을 둔다. 부모 탭에서 **Subcircuits** 목록의 해당 부품을 한 번 배치한다. 그 인스턴스를 선택하고 **Save part source**로 부품 파일을 받는다. 상단 **Save**를 누르면 부모와 하위 시트 전체가 저장된다. |
| 생성한 부품과 핀을 대조한다 | `node scripts/nes/build.mjs --part bus /tmp/nes-lab/ref-bus.logic.json`처럼 `--part`를 붙이면 외부 `clk` 입력을 가진 부품이 나온다. `--part`를 빼면 **Open**으로 열고 Step을 누르는 단독 실습판이 나온다. |

새 부모 보드에서 **Import subcircuit**을 누르고 저장한 부품 파일을 고른 뒤 캔버스를 클릭한다. 인스턴스를 선택해 Inspector의 Input·Output **이름과 폭**을 각 장과 대조한다. 예를 들어 분주기에는 `clk(1)`와 `cpuTick(1)`이 보인다. **New subcircuit**로 만든 정의를 같은 부모에 다시 놓을 때는 왼쪽 목록에서 고르면 된다.

### 핀 하나와 ROM 한 칸까지 대조하기

큰 부품은 장의 작은 실험부터 진행하고, 배선 하나가 불확실해지면 아래 명령으로 그 시트의 제작표를 연다. 제작표는 저장소의 회로 정의에서 읽으며 **부품 종류·Label·폭·설정과 모든 출력 → 입력 연결**을 보여 준다. 부품을 놓을 때 공개 Input과 Output은 목록 순서로 만들면 핀 순서도 같아진다. ID는 제작표 안에서 같은 Label을 가진 부품을 구분하는 용도다. 편집기가 내 부품에 붙인 ID는 그대로 둔다.

```sh
node scripts/nes/recipe.mjs timing /
node scripts/nes/recipe.mjs cpu
node scripts/nes/recipe.mjs cpu /control
node scripts/nes/recipe.mjs cpu /control n2
```

첫 명령에서 `phase.Q → compare-1.A`는 레지스터의 Q를 비교기 A에 연결하라는 뜻이다. 두 번째 명령은 CPU의 하위 시트 경로를 나열한다. 세 번째 표에서 `n2`의 Label은 **Opcode entry**이며 Data Bits는 9, Address Bits는 8이다. 네 번째 명령의 출력 전체를 해당 ROM의 **Edit contents**에 붙여 넣고 **Apply**한다. 표시되지 않은 주소의 값은 0이다. 스프라이트의 여덟 슬롯처럼 같은 정의를 여러 번 쓰는 곳은 하위 시트를 한 번 만든 뒤 필요한 수만큼 배치한다. 별도의 생성 파일을 열지 않고도 이 순서로 부품을 만들 수 있다.

예를 들어 CPU의 제어 시트를 그릴 때는 `node scripts/nes/recipe.mjs cpu /control > control.txt`로 제작표를 저장하고 텍스트 편집기에서 연다. `n2` 행에서 ROM의 폭과 Label을 맞춘 뒤, `n2.`을 검색하면 그 ROM의 주소 입력과 데이터 출력에 닿는 선만 차례로 찾을 수 있다. 하위 시트의 공개 핀에는 제작표의 Label을 그대로 붙인다. 이 이름이 부모 시트에서 상대 부품을 찾는 기준이다.

## 4. 부품을 메인 보드에 연결하기

1. 첫 ROM 실습을 진행했다면 마지막으로 저장한 메인 보드를 **Open**하고, 아래 표에서 아직 없는 부품과 선만 추가한다. 메인 보드를 처음 조립할 때는 **New**를 눌러 **Import subcircuit**으로 2절에서 저장한 `My divider` 파일을 골라 배치한다. 아래 표의 `timing`이 이 부품이다. CPU·버스·PPU·APU도 직접 만든 부품 파일을 같은 방식으로 배치한다. 비교용 부품이 필요하면 아래 명령으로 만든 파일을 사용한다.

   ```sh
   for part in timing cpu bus ppu apu; do
     node scripts/nes/build.mjs --part "$part" "/tmp/nes-lab/$part-part.logic.json"
   done
   ```

2. 메인 보드에 Clock 하나와 8비트 Input 하나를 놓는다. Input의 Label을 `Controller 1`로 바꾸고 Value를 `00000000`으로 둔다. 8비트 ROM 두 개를 놓아 `PRG ROM`과 `CHR ROM`이라고 이름 붙인다. **Address Bits**는 각각 15, 13이다. 이때 ROM의 데이터 폭은 모두 8이다.
3. 다음 표에서 왼쪽 출력을 오른쪽 입력에 연결한다. 쉼표는 한 출력에서 여러 입력으로 선을 나누는 표시이고, 슬래시(/)는 같은 순서로 일대일 대응하는 신호를 나눈 표시다. 부품 옆에 적힌 이름은 **각 서브회로 핀의 Label**이다. 긴 전선은 **Tunnel** 두 개를 두고 같은 Label·Data Bits로 설정해 나눌 수 있다. 완성 예제의 `DOT` 터널이 한 예다. CLK를 공유하고 `cpuTick`을 enable로 쓰므로 CPU와 PPU가 같은 상승 에지에서 일관된 값을 본다.

| 출력 | 연결할 입력 |
| --- | --- |
| Clock (1) | timing.clk, cpu.clk, bus.clk, ppu.clk, apu.clk |
| timing.cpuTick (1) | bus.cpuTick, ppu.cpuTick, apu.cpuTick |
| Controller 1 (8) | bus.buttons |
| cpu.addr (16) / cpu.write (1) | bus.cpuAddr / bus.write |
| cpu.dataOut (8) | bus.dataIn, ppu.dataIn, apu.data |
| bus.cpuData (8) / bus.stall (1) | cpu.dataIn / cpu.stall |
| ppu.nmi (1) | cpu.nmi |
| bus.ppuReg (3) / bus.ppuRead (1) / bus.ppuWrite (1) | ppu.reg / ppu.cpuRead / ppu.cpuWrite |
| ppu.dataOut (8) | bus.ppuData |
| bus.dmaWrite (1) / bus.dmaData (8) | ppu.dmaWrite / ppu.dmaData |
| bus.prgAddr (15) / PRG ROM 데이터 (8) | PRG ROM 주소 / bus.prgData |
| ppu.chrAddr (13) / CHR ROM 데이터 (8) | CHR ROM 주소 / ppu.chrData |
| bus.apuReg (5) / bus.apuWrite (1) | apu.reg / apu.write |
| apu.status (8) | bus.apuStatus |

4. 메인 보드의 **Runtime I/O → Configure**를 연다. **Pixel display**를 켜고 PPU의 `rgb(24)`, `pixel(1)`, `frame(1)`을 각각 **Pixel data**, **Pixel strobe ↑**, **Frame sync ↑**로 지정한다. **Controller input**에는 `Controller 1` 8비트 Input을 지정한다. **Speaker**를 켜고 APU의 `sample(8)`은 **Audio sample**, `sampleClock(1)`은 **Sample clock ↑**에 지정한 뒤 **Apply**한다.
5. **Runtime I/O → Configure**를 다시 열고 **Bus trace**를 켠다. **Address bus**에 `cpu.addr`, **Data bus**에 `bus.traceData`, **Read / write**에 `bus.readCycle`, **Sample strobe**에 `bus.cpuAccess`를 지정한다. **Strobe edge → Rising**을 고르고 **Apply**한다. 작은 ROM과 게임이 어느 주소까지 도달했는지 이 네 신호로 추적한다.
6. 손으로 조립한 보드에서는 속도 메뉴의 **Fast**를 선택하고 **Clock (Hz)**에 `5369318`을 입력한 뒤 Enter를 누른다. 이 값은 화면 재생과 오디오 샘플링의 기준이 되는 초당 전체 클록 주기 수다.
7. 상단 연필(**Rename circuit**)로 이름을 `my-nes`로 정하고 **Save**로 완성 보드를 보관한다. [첫 ROM](first-rom.md)에서 흰 화면과 한 음을 확인했으면 아래에서 게임을 넣는다.
8. 전체 보드를 같은 순서대로 자동 조립하려면 아래 한 줄을 실행한다. 결과를 **Open**해서 직접 조립한 것과 대조한다. 터미널에는 서브회로를 펼친 부품 수가 나온다. [메인 보드 배치와 전체 결선](../../scripts/nes/board.mjs)

```sh
node scripts/nes/build.mjs nes /tmp/nes-lab/nes.logic.json
```

<a id="1-완성-화면부터-확인하기"></a>

### 게임 카트리지 넣기

1. **Pause** 상태에서 직접 만든 보드의 **PRG ROM** 몸체를 **Select**(V)로 선택한다. **Inspector → Import ROM image**를 눌러 각자 준비한 `Super Mario Bros. (World).nes` 파일을 연다. 좁은 창에서는 먼저 오른쪽 Inspector를 펼친다.
2. 가져오기 창에 **Mapper 0 (NROM)**, **32 KiB PRG ROM**, **8 KiB CHR ROM**, **vertical**이 표시된다. PRG는 최상위 `PRG ROM · 8 data bits · 15 address bits`, CHR은 `CHR ROM · 8 data bits · 13 address bits` 소켓을 고른다. **Reset and pause at Edge 0**을 켜고 **Import**를 누른다.
3. **Fast**, **Clock (Hz) = 5369318**을 확인하고 **Run**을 누른다. **Runtime I/O**에 타이틀과 `1 PLAYER GAME`이 나오면 게임 화면을 클릭하고 **Enter**를 잠시 눌렀다 뗀다. 검은 `WORLD 1-1` 안내가 지나면 첫 언덕과 마리오가 보인다.
4. **→**를 누른 채 **X**를 눌러 오른쪽으로 점프한다. **Z**는 달리기(B), **Shift**는 Select다. **Enable sound**를 누른 뒤 게임 화면을 다시 클릭하면 소리를 들으면서 움직일 수 있다. **Pause → Step**은 게임을 한 에지 진행하고 **Run**은 그 자리에서 재개한다. [조작 및 실행 신호](player.md)

**Save**는 배선과 가져온 ROM 초기값을 함께 보관한다. 이 파일을 나중에 **Open**하면 같은 카트리지로 처음부터 부팅한다.

## 5. 부팅이 어디까지 갔는지 확인하기

| 관찰한 현상 | 다음에 확인할 곳 |
| --- | --- |
| Import에서 용량 오류 | 최상위 PRG는 주소 15비트, CHR은 주소 13비트인지 확인한다. CPU 안의 제어 ROM은 목적지가 다르다. |
| 프레임은 진행하는데 타이틀이 나타나지 않음 | PRG ROM 초기 이미지에서 로컬 주소 `$7FFC`, `$7FFD`가 각각 `00`, `80`인지 확인한다. 이 카트리지의 첫 CPU 명령 주소는 `$8000`이다. CHR ROM 소켓도 다시 확인한다. |
| 배경은 있는데 화면이 멈추거나 아래쪽이 어긋남 | PPU 실습의 vblank, NMI, sprite-zero hit, 가로 스크롤 순서대로 검사한다. 버스의 DMA PUT이 한 전송에서 256번 나오는지 확인한다. |
| Run을 눌렀는데 화면이 계속 비어 있음 | **Fast → Run**을 누른 뒤 하단 **Edge**가 올라가는지 본다. **Clock (Hz)**는 예제값 `5369318` 또는 **Auto**로 둘 수 있다. 이 마리오 카트리지는 처음 약 588만 에지 동안 타이틀을 준비한다. 그 이후에도 화면이 비면 PRG·CHR 소켓을 확인한다. |
| Enter를 눌러도 변화가 없음 | 타이틀이 나온 뒤 오른쪽 **Runtime I/O**의 게임 화면을 클릭하고 Enter를 잠시 눌렀다 뗀다. 수동 회로에서는 Controller input과 패드의 strobe를 확인한다. |
| 화면은 움직이는데 핀 값이 멈춰 있음 | 캔버스의 **Live signals**를 켠다. 이전에 직접 끈 적이 있으면 브라우저에 그 선택이 저장된다. |
| 지금 보이는 장면에서 신호를 조사하고 싶음 | 상단 **Pause**를 누른다. 부품의 신호나 Runtime I/O 아래 **Bus trace**를 확인하고 **Step**으로 한 에지씩 진행한다. |

이 보드는 대상 파일에 맞춘 NTSC NROM, CHR ROM, 수직 미러링, 패드 하나를 사용한다. CPU는 공식 6502 명령을 처리한다. 소리는 두 펄스·삼각파·노이즈와 게임이 `$4011`에 쓴 7비트 DAC 레벨을 비선형 믹서에서 합성한다. 다른 매퍼, DMC 샘플 재생, APU 프레임 IRQ, 아날로그 색 강조 및 칩의 예외 타이밍은 이 실습의 호환 범위 밖이다. 화면 재생 속도는 실행 기기에 따라 달라진다.

## 6. 같은 결과를 자동으로 검사하기

**Save**로 다운로드한 파일 중, 지금 완성한 단계에 해당하는 한 줄을 골라 경로를 바꾼다. 첫 RAM 검사에는 직접 입력한 여섯 ROM 행이 저장돼 있어야 한다. 영상·소리 검사는 교육용 ROM을 메모리에서 넣는다.

```sh
node scripts/nes/workshop.mjs check-ram "/내/경로/My first CPU board.logic.json"
node scripts/nes/workshop.mjs check-video "/내/경로/My NES video.logic.json"
node scripts/nes/workshop.mjs check "/내/경로/my-nes.logic.json"
```

마지막으로 다음 명령은 Chromium 편집기에 **내 보드**를 열고 각자 준비한 게임을 가져온다. 타이틀과 WORLD 1-1, 이동·점프와 소리를 확인한다. [작은 ROM과 게임의 기대값](first-rom.md)

```sh
npm run test:nes:cartridge -- --board "/내/경로/my-nes.logic.json" "/내/경로/Super Mario Bros. (World).nes"
```

참고용 회로 자체를 검사하려면 다음 두 명령을 쓴다.

```sh
npm run test:nes
npm run test:nes:cartridge -- "/경로/Super Mario Bros. (World).nes"
```

첫 명령은 생성기에서 만든 부품과 보드를 검사하고, 이 문서의 메인 보드 결선표를 읽어 모든 입력이 같은 폭의 올바른 신호에 연결되는지도 확인한다. 두 번째는 **Examples → NES · NROM**을 열어 같은 게임을 실행한다. Chromium을 찾지 못하면 저장소에서 `npx playwright-core install chromium`을 한 번 실행한 뒤 다시 검사한다. 이미 설치한 Chrome을 쓰려면 `CHROME_PATH`에 실행 파일의 경로를 지정한다.

Safari와 같은 WebKit 엔진에서 **Fast + Auto**를 검사하려면 다음 명령을 실행한다. 첫 명령은 테스트용 브라우저를 설치한다. 두 번째는 클록을 Auto로 저장한 회로를 다시 열어 작은 화면에 게임이 뜨고 조작에 반응하는지 확인한다.

```sh
npx playwright-core install webkit
npm run test:nes:cartridge -- --webkit --auto "/경로/Super Mario Bros. (World).nes"
```

## 제작 이력 읽기

부품과 실행 기능을 나누어 커밋했다. 예를 들어 `git show --stat 1291553`은 **Play from reset**이 추가한 파일을 보여 준다. `--stat`을 빼면 실제 코드를 볼 수 있다.

| 따라갈 변경 | 커밋 |
| --- | --- |
| 클록·CPU 주소 버스·패드·OAM DMA | `f7f1f23` |
| CPU 레지스터·ALU·공식 명령의 제어 ROM | `1b7d507` |
| PPU 타일·스크롤·스프라이트·화면 타이밍 | `38cae15` |
| APU 채널·프레임 시퀀서와 직접 DAC·믹서 | `087b3a8`, `31786ca` |
| 전체 보드를 Examples에 등록 | `fdcf19f` |
| 실제 배선에서 플레이어 실행 코드 생성 | `1291553` |
