# Logicbench로 NES를 만들어 Super Mario Bros. 실행하기

이 실습의 완성품은 Logicbench에서 한 부품씩 열어보고 고칠 수 있는 회로 파일이다. CPU가 리셋 주소를 읽는 순간부터 게임이 기록한 스프라이트와 팔레트가 화면에 나타나는 순간까지 같은 배선이 동작한다. 목표 카트리지는 저장소의 `cartridge/Super Mario Bros. (World).nes`이다. 예제에는 빈 PRG·CHR 소켓이 들어 있다. [완성 회로](../../examples/nes.logic.json)

## 1. 완성 화면부터 확인하기

1. 터미널에서 이 저장소 폴더로 이동한다. `ls`를 실행했을 때 `Cargo.toml`, `package.json`, `cartridge`가 함께 보이는 위치다.
2. `node --version`으로 Node.js 22.18 이상을, `rustup --version`과 `cargo --version`으로 rustup 및 안정판 Rust 설치를 확인한다. 처음에는 `npm ci`, 이어서 `npm run dev`를 실행한다. 처음 실행 시 Rust의 WebAssembly 빌드 도구를 준비하므로 잠시 기다린다.
3. 터미널에 표시된 **Local** 주소를 브라우저에서 연다. **Examples → NES · NROM**을 누른다. 같은 주소 뒤에 `?example=nes`를 붙여도 된다. **F**를 누르면 회로 전체가 보인다.
4. **Select**(V)로 보드 **왼쪽 아래의 PRG ROM** 몸체를 클릭한다. 오른쪽 속성 패널에서 **Import ROM image**를 누르고 위의 `.nes` 파일을 선택한다. 좁은 창에서는 먼저 오른쪽 Inspector를 연다.
5. 대화상자에 **Mapper 0 (NROM)**, **32 KiB PRG ROM**, **8 KiB CHR ROM**, **vertical**이 표시되는지 확인한다. **PRG ROM** 칸에서 최상위 `PRG ROM · 8 data bits · 15 address bits`, **CHR ROM** 칸에서 `CHR ROM · 8 data bits · 13 address bits`를 선택한다. **Reset and pause at Edge 0**을 켜고 **Import**를 누른다. 빈 소켓으로 미리 **Step**을 눌렀더라도 CPU가 새 카트리지의 시작 주소를 읽을 수 있다.
6. 상단의 **Run**을 누르고 오른쪽 **Inspector → Runtime I/O** 화면을 본다. NES 예제를 열면 속도는 **Fast**, **Clock (Hz)**는 `5369318`로 설정된다. CPU가 화면을 준비하면 `SUPER MARIO BROS.` 타이틀과 `1 PLAYER GAME`이 보인다. 이 화면을 한 번 클릭하고 **Enter**를 잠시 눌렀다 뗀다. 검은 `WORLD 1-1` 안내가 지나면 첫 번째 언덕과 마리오가 보인다.
7. **→**로 걸어가면서 **X**를 눌러 점프한다. **Z**는 B(달리기), **Shift**는 Select다. **Runtime I/O → Enable sound**를 누르면 소리가 켜진다. 게임 키를 다시 쓰려면 화면을 클릭한다.
8. **Live signals**가 켜져 있으면 게임 중에 CPU 부품 안의 주소 핀과 신호 모니터 값도 바뀐다. 위쪽 **Pause**로 게임을 멈추고 **Step**으로 클록을 한 에지 진행해 본다. **Run**을 다시 누르면 같은 위치에서 이어진다. 별도의 게임을 처음부터 실행하고 싶을 때는 화면 아래 **Play from reset**을 쓴다. [실행 모드와 조작](player.md)

**회로 저장.** 편집기의 **Save**는 현재 배선과 가져온 ROM 초기값을 포함한 `.logic.json`을 다운로드한다. **Open**으로 다시 열면 같은 카트리지로 처음부터 부팅한다.

## 2. 빈 작업대에서 첫 세 사이클 만들기

먼저 게임 없이 CPU와 PPU가 시간을 나누는 회로를 만들어 본다. **Clock**은 0과 1을 교대로 낸다. 0→1을 상승 에지라고 부른다. **Register**는 상승 에지에서 D 입력을 저장하고 다음 에지까지 Q 출력에 유지한다. NES에서는 화면의 점 세 개를 처리할 때 CPU가 한 번 일한다.

1. **New**로 빈 보드를 연다. **Clock**, **Register**, **Adder**, **Comparator**, **Multiplexer**, **Output**을 하나씩 놓는다. 부품을 놓은 뒤 **Select**로 선택해 속성을 바꾼다. Register에 `phase`라는 Label을 준다. Register, Adder, Comparator, Multiplexer의 **Data Bits**를 2로, Multiplexer의 **Select Bits**를 1로 둔다.
2. **Switch** 하나를 놓고 **Off (0)**에 둔다. **ROM** 세 개를 놓아 각각 **Data Bits = 2**, **Address Bits = 1**로 설정하고 Label을 `상수 0`, `상수 1`, `상수 2`로 정한다. **Wire**(W)로 Switch의 출력을 세 ROM의 주소 입력에 연결한다. 이제 세 ROM 모두 주소 0을 읽는다.
3. 상수 0 ROM은 비워 둔다. 상수 1 ROM을 선택해 **Edit contents**에 `00: 01`을 입력하고 **Apply**를 누른다. 같은 방법으로 상수 2 ROM에는 `00: 02`를 넣는다. 이렇게 만들면 나중에 분주기를 다른 보드에 꽂아도 세 상수가 부품 내부에서 공급된다.
4. Register의 Q와 상수 1을 Adder의 A, B에 연결한다. 그 결과는 `phase + 1`이다. Q와 상수 2를 Comparator의 두 입력에 연결한다. 비교기의 오른쪽 가운데 등호 핀이 `phase = 2`일 때만 1이 된다.
5. MUX의 입력 0에 합을, 입력 1에 상수 0을, 아래 선택 핀에 등호 출력을 연결한다. MUX 출력을 Register의 D에 돌려 넣는다. Clock을 Register의 CLK에 연결한다. 이 부품의 EN은 선이 없으면 1, CLR은 선이 없으면 0이다.
6. 등호 출력을 1비트 Output에도 연결하고 Label을 `cpuTick`으로 한다. **Step** 여섯 번을 천천히 누르며 아래 표와 대조한다. Step 4에서 5로 넘어가는 상승 에지가 CPU가 버스를 사용하는 순간이다.

| 누른 Step 횟수 | CLK | phase | cpuTick |
| --- | --- | --- | --- |
| 0 | 0 | 00 | 0 |
| 1 | 1 | 01 | 0 |
| 2 | 0 | 01 | 0 |
| 3 | 1 | 10 | 1 |
| 4 | 0 | 10 | 1 |
| 5 | 1 | 00 | 0 |
| 6 | 0 | 00 | 0 |

**직접 만든 분주기를 메인 보드에 가져가기**

1. **Select**(V)로 실습에 쓴 **Clock**을 선택하고 **Delete**를 누른다. 그 자리에 1비트 **Input**을 놓고 Label을 `clk`로 바꾼다. 이 Input의 출력을 Register의 CLK에 잇는다. 이제 메인 보드의 클록이 이 핀을 통해 분주기를 구동한다.
2. 상단 회로 이름을 `My divider`로 바꾸고 **Save**를 누른다. 내려받은 `.logic.json` 파일을 보관한다. 4절에서 이 파일을 **Import subcircuit**으로 가져오면 왼쪽에 `clk`, 오른쪽에 `cpuTick`이 하나씩 있어야 한다.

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

CPU가 `$8000`을 읽으면 주소 디코더가 PRG ROM의 바이트를 선택한다. 같은 CPU가 `$2007`에 쓰면 이번에는 PPU가 그 바이트를 받는다. 이렇게 주소가 목적지를 결정하므로 프로그램은 한 개의 데이터 버스로 여러 장치를 다룰 수 있다.

| 단계 | 직접 해 볼 일 | 도달할 확인값 |
| --- | --- | --- |
| 1 | 2절의 분주기에서 세 번째 상승 에지까지 Step | `phase`가 0으로 복귀 |
| 2 | [메모리·패드·DMA](bus.md)에서 Input 하나를 바꾸고 패드를 직렬로 읽기 | `0x89`가 A부터 `1,0,0,1,0,0,0,1` |
| 3 | [CPU](cpu.md)에서 리셋 벡터 두 바이트를 공급하고 작은 프로그램 실행 | `LDA #$2A` 뒤 A에 `$2A`가 남고 이어지는 저장에서 쓰기 핀이 1 |
| 4 | [PPU](ppu.md)에서 네임테이블·팔레트에 쓰고 스크롤과 스프라이트 연결 | `$2000`에 쓴 값을 `$2800`으로 읽고, 겹친 픽셀에서 sprite zero hit |
| 5 | [APU](apu.md)에서 펄스 채널 하나만 켜기 | 타이머와 duty에 따라 sample이 두 값 사이에서 변함 |
| 6 | 아래처럼 부품을 한 보드에 조립하고 ROM 가져오기 | 타이틀 → WORLD 1-1 → 이동·점프 |

`timing`, `pad`, `dma`, `bus`, `cpu`, `ppu`, `apu`, `nes`를 각각 생성할 수 있다. 예를 들어 `node scripts/nes/build.mjs cpu /tmp/nes-lab/cpu.logic.json`은 단독 CPU 실습판을 만든다. 각 생성기는 빈 노드·배선 목록에서 시작한다. `node`는 부품을 놓고, `wire`는 그 핀에 실제 선을 잇는다. 실행할 때는 그 결과로 저장된 배선을 평가한다. 생성기에 수치를 바꾸면 새 파일을 만든 뒤 **Open**으로 열어 차이를 확인한다. [배선 도우미](../../scripts/nes/sheet.mjs) · [생성 명령](../../scripts/nes/build.mjs)

## 4. 부품을 메인 보드에 연결하기

1. **New**로 빈 보드를 열고 **Import subcircuit**으로 2절에서 저장한 `My divider` 파일을 골라 배치한다. 아래 표의 `timing`이 이 부품이다. CPU·버스·PPU·APU도 직접 만든 부품 파일을 같은 방식으로 배치한다. 비교용 부품이 필요하면 아래 명령으로 만든 파일을 사용한다.

   ```sh
   for part in timing cpu bus ppu apu; do
     node scripts/nes/build.mjs --part "$part" "/tmp/nes-lab/$part-part.logic.json"
   done
   ```

2. 메인 보드에 Clock 하나와 8비트 Input 하나를 놓는다. Input의 Label을 `Controller 1`로 바꾸고 Value를 `00000000`으로 둔다. 8비트 ROM 두 개를 놓아 `PRG ROM`과 `CHR ROM`이라고 이름 붙인다. **Address Bits**는 각각 15, 13이다. 이때 ROM의 데이터 폭은 모두 8이다.
3. 다음 표에서 한 행의 왼쪽 출력과 오른쪽의 모든 입력을 연결한다. 부품 옆에 적힌 이름은 **각 서브회로 핀의 Label**이다. 긴 전선은 **Tunnel** 두 개를 두고 같은 Label·Data Bits로 설정해 나눌 수 있다. 완성 예제의 `DOT` 터널이 한 예다. CLK를 공유하고 `cpuTick`을 enable로 쓰므로 CPU와 PPU가 같은 상승 에지에서 일관된 값을 본다.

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

4. 메인 보드의 **Runtime I/O → Configure**를 연다. **Pixel display**에 PPU의 `rgb`, `pixel`, `frame`을 각각 Pixel, Pixel strobe, Frame sync로 지정한다. Controller에는 8비트 Input을 지정한다. Speaker에는 APU의 `sample`과 `sampleClock`을 지정하고 **Apply**한다.
5. 버스를 관찰하려면 Configure에서 **Bus trace**도 켠다. Address에 `cpu.addr`, Data에 `bus.traceData`, Read/write에 `bus.readCycle`, Strobe에 `bus.cpuAccess`를 지정한다. 상승 에지를 선택한다. 완성 예제에서는 이미 연결되어 있다.
6. 손으로 조립한 보드에서는 속도 메뉴의 **Fast**를 선택하고 **Clock (Hz)**에 `5369318`을 입력한 뒤 Enter를 누른다. 이 값은 화면 재생과 오디오 샘플링의 기준이 되는 초당 전체 클록 주기 수다.
7. 1절의 4~7단계대로 직접 조립한 보드에 카트리지를 넣고 실행한다. PRG와 CHR을 서로 다른 시트에 배치했다면 PRG가 있는 시트에서 가져오기를 열고 각 소켓의 경로를 고른다.
8. 전체 보드를 같은 순서대로 자동 조립하려면 아래 한 줄을 실행한다. 결과를 **Open**해서 직접 조립한 것과 대조한다. 터미널에는 서브회로를 펼친 부품 수가 나온다. [메인 보드 배치와 전체 결선](../../scripts/nes/board.mjs)

```sh
node scripts/nes/build.mjs nes /tmp/nes-lab/nes.logic.json
```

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

```sh
npm run test:nes
npm run test:nes:cartridge
```

첫 명령은 직접 만든 짧은 ROM과 부품 회로로 CPU, PPU, DMA, 컨트롤러, 오디오를 검사한다. 두 번째는 Chromium에서 로컬 Mario 파일을 가져와 상단 **Run**으로 부팅한다. Runtime I/O의 타이틀·WORLD 1-1, 변하는 CPU 주소 핀과 버스 추적, Pause·Step 후 이어서 하는 점프와 소리를 확인한다. 다른 위치에 같은 게임 파일이 있으면 `npm run test:nes:cartridge -- "/경로/Super Mario Bros. (World).nes"`처럼 경로를 준다. Chromium 자동 검색이 실패하면 `CHROME_PATH`에 실행 파일 경로를 지정한다.

Safari와 같은 WebKit 엔진에서 **Fast + Auto**를 검사하려면 다음 명령을 실행한다. 첫 명령은 테스트용 브라우저를 설치한다. 두 번째는 클록을 Auto로 저장한 회로를 다시 열어 작은 화면에 게임이 뜨고 조작에 반응하는지 확인한다.

```sh
npx playwright-core install webkit
npm run test:nes:cartridge -- --webkit --auto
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
