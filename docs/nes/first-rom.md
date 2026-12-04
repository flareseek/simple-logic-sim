# 내가 만든 보드에서 첫 프로그램 실행하기

첫 프로그램은 숫자 42를 작업 RAM에 저장한다. 주소를 눈으로 따라갈 수 있도록 CPU와 버스만 연결한다. 두 번째 프로그램은 같은 CPU가 PPU와 APU에 쓰는지 흰 화면과 일정한 음으로 확인한다. 마지막에 같은 보드에 게임 카트리지를 넣는다.

## 1. CPU와 버스로 RAM 한 칸에 42 쓰기

준비물은 `LDA #값`과 `STA $10`을 구현한 최소 CPU 부품 파일과 버스 2절에서 저장한 `My memory bus` 파일이다. 이 프로그램은 PRG ROM에서 명령을 읽고 RAM 한 칸에 쓴다. 두 파일 모두 `clk`가 1비트 **Input**이면 부모 보드의 Clock을 연결할 수 있다. [CPU 1~3절](cpu.md) · [버스 2절](bus.md#2-주소에-따라-읽을-부품-고르기)

1. **New**로 빈 메인 보드를 연다. 왼쪽 **New subcircuit** 옆의 **Import**(Import subcircuit)를 눌러 파일 하나를 고르고 격자에 놓는다. 다른 파일도 같은 방법으로 배치한다. **Clock** 하나, 1비트 **Switch** 두 개를 놓는다. 하나는 0, 하나는 1로 둔다. 8비트 **Input**은 Label을 `Zero byte`, 값을 `0x00`으로 둔다. **ROM** 하나를 놓고 Label을 `PRG ROM`, **Data Bits**를 8, **Address Bits**를 15로 정한다.
2. 아래 표대로 연결한다. `cpu`와 `bus` 뒤의 이름은 서브회로의 핀 Label이다. 이 보드에서는 CPU가 매 상승 에지에 일한다.

   | 출력 | 연결할 입력 |
   | --- | --- |
   | Clock | cpu.clk, bus.clk |
   | 1인 Switch | bus.cpuTick |
   | 0인 Switch | cpu.nmi |
   | Zero byte | bus.ppuData (완성 버스를 사용한다면 bus.buttons와 bus.apuStatus에도 연결) |
   | cpu.dataOut / cpu.write | bus.dataIn / bus.write |
   | bus.cpuData / bus.stall | cpu.dataIn / cpu.stall |
   | bus.prgAddr / PRG ROM의 데이터 출력 | PRG ROM의 주소 / bus.prgData |

3. CPU 주소와 RAM 검사 주소를 번갈아 쓰는 **Multiplexer**를 놓는다. **Data Bits**는 16, **Select Bits**는 1이다. 입력 0에는 `cpu.addr`, 입력 1에는 값이 `0x0010`인 16비트 **Input**을 연결한다. 선택 핀에는 별도의 1비트 **Switch**를 연결해 Label을 `Inspect RAM`으로 정하고 0으로 둔다. MUX 출력을 `bus.cpuAddr`에 연결한다. **Probe**를 `cpu.addr`, `cpu.write`, `bus.cpuData`, `cpu.dataOut` 선에 각각 붙이고 Probe의 **Label**도 해당 신호 이름으로 적는다. 네 값을 신호 모니터에서 함께 볼 수 있다. 자동 검사는 `bus.cpuData`로 ROM과 RAM을 읽는다. 나머지 세 Probe도 저장했다면 아래 표의 주소, 읽기·쓰기 구분, 쓸 값까지 대조한다.
4. PRG ROM을 선택해 **Edit contents**에 아래 여섯 줄을 붙여 넣고 **Apply**한다. 왼쪽은 ROM 안의 16진수 주소다. 버스는 CPU 주소의 하위 15비트를 ROM으로 보내므로 CPU의 `$8000`이 ROM의 `0000`에 대응한다.

   ```text
   0000: A9
   0001: 2A
   0002: 85
   0003: 10
   7FFC: 00
   7FFD: 80
   ```

5. 이 메인 보드에 `My first CPU board`라는 이름을 붙이고 **Save**한다. 시뮬레이션이 이미 진행됐다면 저장한 파일을 **Open**해 Edge 0에서 시작한다. 여기서는 부모 보드의 **Clock**이 CPU와 버스의 `clk`를 함께 구동한다. 첫 **Step**은 상승 에지다. 다음 상승 에지까지는 **Step**을 두 번 누른다. 표의 주소는 **다음 상승 에지 직전** CPU가 내보낸 값이다.

   | 상승 에지 직전의 addr | 버스 동작 | 이번 상승 에지에서 일어나는 일 |
   | --- | --- | --- |
   | `$FFFC` | `$00` 읽기 | 시작 주소의 하위 바이트 보관 |
   | `$FFFD` | `$80` 읽기 | PC에 `$8000` 적재 |
   | `$8000` | `$A9` 읽기 | 즉시값을 읽는 LDA 선택 |
   | `$8001` | `$2A` 읽기 | A에 42 저장 |
   | `$8002` | `$85` 읽기 | 제로 페이지에 쓰는 STA 선택 |
   | `$8003` | `$10` 읽기 | 목적지 `$0010` 선택 |
   | `$0010` | `write=1`, `dataOut=$2A` | RAM이 42 저장 |

6. 마지막 쓰기의 상승 에지까지 보낸 뒤 **Step을 멈춘다**. `Inspect RAM`을 1로 바꾸면 버스 주소가 `$0010`으로 고정된다. 클록을 움직이지 않고 `bus.cpuData=00101010`을 읽는다. 이것이 방금 RAM에 남긴 값이다. `$0080`을 읽으러 갔다면 ROM의 `7FFC`와 `7FFD` 순서를 확인한다. 쓰기 핀이 올랐는데도 RAM이 0이면 마지막 상승 에지와 RAM의 WE를 확인한다. 검사가 끝나면 `Inspect RAM`을 0으로 되돌린다.
7. 저장소 루트의 터미널에서 아래 경로를 5단계에 저장한 파일로 바꿔 실행한다. 검사는 파일에 저장된 ROM 바이트를 그대로 실행한다. `Inspect RAM`으로 쓰기 전의 값을 읽고, CPU가 앞의 여섯 바이트를 읽는지와 일곱 번째 상승 에지가 지난 뒤 RAM에 `$2A`가 남는지 확인한다. 이 파일은 이 단계의 배선이 작동하는 비교용으로 보관한다.

   ```sh
   node scripts/nes/workshop.mjs check-ram "/내/경로/My first CPU board.logic.json"
   ```

여기서 첫 메인 보드를 보관한다. [버스 3~5절](bus.md#3-패드의-버튼-여덟-개를-선-하나로-읽기)에서 패드와 DMA를 `My memory bus`에 추가한 뒤, [CPU 4~6절](cpu.md#4-마리오가-화면을-기다리는-데까지-확장하기)과 [PPU](ppu.md)를 마치고 아래 2절로 돌아온다.

## 2. PPU를 추가해 흰 화면 한 장 그리기

이 프로그램은 `LDA absolute`, `STA absolute`, `CMP`, `BNE`, `JMP`도 사용한다. CPU 장에서 해당 명령을 구현하고, 버스의 DMA와 PPU를 완성한 뒤 진행한다. 먼저 화면을 확인한 다음 소리를 더한다.

1. **Open**으로 `My first CPU board`를 열어 `My NES video`로 이름을 바꾼다. `My memory bus` 부품을 이어 그렸다면 버스 인스턴스를 선택하고 Inspector의 **Update all instances**에서 `My full bus` 파일을 고른다. 기존 핀의 ID와 폭이 같아 배선이 유지되고 새 핀이 추가된다. 버스를 별도 시트에 새로 그렸다면 아래 2번의 교체 방법을 쓴다. 새 `bus.apuStatus`와 `bus.buttons`에는 8비트 `Zero byte`를 연결한다. 지금은 같은 CPU와 첫 ROM이 연결되어 있으므로 1절의 일곱 상승 에지로 버스를 다시 시험할 수 있다.
2. 새 시트에서 만든 전체 CPU로 교체한다. 기존 CPU의 연결을 핀 이름별로 적고 인스턴스를 지운 뒤 전체 CPU 파일을 **Import**로 배치해 같은 Label끼리 다시 연결한다.
3. 이제 검사 주소를 고르는 MUX, 16비트 검사 주소 Input, `Inspect RAM` Switch를 제거하고 `cpu.addr`를 `bus.cpuAddr`에 직접 잇는다. 첫 실습에서 쓰던 Probe는 지우거나 새 CPU·버스의 같은 신호에 다시 연결한다. 분주기와 PPU를 배치하고 **Data Bits = 8**, **Address Bits = 13**인 ROM을 추가해 Label을 `CHR ROM`으로 정한다.
4. 전체 결선표의 분주기·버스·CPU·PPU·PRG·CHR 선을 잇는다. 분주기의 `cpuTick`이 기존 상수 1을 대체한다. `cpu.nmi`와 `bus.ppuData`에 붙어 있던 0 공급선을 지우고 각각 `ppu.nmi`와 `ppu.dataOut`을 연결한다. `bus.apuReg`와 `bus.apuWrite`는 다음 실습에서 쓴다. [전체 결선표](README.md#4-부품을-메인-보드에-연결하기)
5. **Runtime I/O → Configure**에서 **Pixel display**를 켠다. Pixel data에 `ppu.rgb`, Pixel strobe에 `ppu.pixel`, Frame sync에 `ppu.frame`을 지정하고 **Apply**한다. **Save**로 이 단계의 메인 보드를 보관한다.
6. 저장소 루트에서 다음 명령을 실행한다. 교육용 NROM의 PRG와 CHR은 실습 코드가 생성한다. 상용 게임 파일 없이 진행할 수 있다.

   ```sh
   mkdir -p /tmp/nes-lab
   node scripts/nes/workshop.mjs rom /tmp/nes-lab/white-tone.nes
   ```

7. 내 보드의 `PRG ROM`에서 **Import ROM image**를 누르고 생성한 파일을 연다. macOS 파일 선택 창에서 임시 폴더를 찾으려면 ⌘⇧G를 누르고 `/tmp/nes-lab`을 입력한다. 대화상자에서 Mapper 0, 32 KiB PRG, 8 KiB CHR, vertical을 확인한다. PRG ROM에는 데이터 8비트·주소 15비트인 소켓, CHR ROM에는 데이터 8비트·주소 13비트인 소켓을 고른다. **Reset and pause at Edge 0**을 켜고 **Import**한다. **Fast**, **Clock (Hz) = 5369318**, **Run**을 선택한다. 두 번째 프레임에는 256×240 전체가 흰색이어야 한다. CHR은 전부 0이고 프로그램은 공통 배경색을 설정한다. CPU는 뒤이어 APU 주소에 값을 쓰고 자기 주소로 점프한다. APU를 읽고 기다리는 코드가 없어서 화면만 연결해도 여기까지 진행한다.
8. 아래 마지막 인자를 방금 **Save**한 파일의 실제 경로로 바꿔 같은 화면을 검사한다. 두 번째 프레임의 61,440개 픽셀이 모두 흰색이어야 통과한다. RAM 미러와 DMA로 복사한 OAM의 첫 바이트·마지막 바이트가 맞아야 프로그램이 흰색을 쓰는 명령에 도달한다.

   ```sh
   node scripts/nes/workshop.mjs check-video "/내/경로/My NES video.logic.json"
   ```

## 3. APU를 연결해 같은 카트리지에서 펄스음 듣기

1. **Pause** 후 APU를 배치한다. 공통 Clock을 `apu.clk`에, 분주기의 `cpuTick`을 `apu.cpuTick`에, CPU의 `dataOut`을 `apu.data`에 잇는다. `bus.apuReg`와 `bus.apuWrite`를 각각 `apu.reg`와 `apu.write`에 연결한다. 기존 `bus.apuStatus`의 0 공급선을 지우고 `apu.status`를 잇는다. 컨트롤러로 쓸 8비트 Input을 `bus.buttons`의 0 공급선 자리에 연결한다.
2. **Runtime I/O → Configure**에서 **Speaker**를 켜고 Audio sample에 `apu.sample`, Sample clock에 `apu.sampleClock`을 지정한다. Controller input에 버튼용 Input을 지정하고 **Apply**한다. **Save**로 완성한 메인 보드를 보관한다.
3. 교육용 ROM을 같은 소켓에 다시 가져온다. **Reset and pause at Edge 0**을 켠 상태에서 가져와야 CPU가 APU 레지스터에도 다시 쓴다. **Enable sound**를 누르고 **Run**을 선택한다. 흰 화면이 나온 상태로 일정한 높이의 펄스음이 들려야 한다.
4. 다음 명령은 **직접 저장한 메인 보드**의 최상위 Label `PRG ROM`, `CHR ROM`을 찾아 교육용 ROM을 넣고 저장된 Runtime I/O 배선으로 실행한다. 성공하면 파일 경로, 보드 이름, 프레임 수, PCM 샘플 수가 표시된다. ROM을 넣은 결과는 검사 프로세스 안에서만 유지된다.

   ```sh
   node scripts/nes/workshop.mjs check "/내/경로/My NES.logic.json"
   ```

| 도달할 지점 | 프로그램이 하는 일 | 실패할 때 관찰할 신호 |
| --- | --- | --- |
| RAM에 쓰고 미러에서 읽기 | `$0A00`에 `$A5`를 쓰고 `$0200`을 읽어 `$A5`와 비교한다. 다르면 같은 분기에서 대기한다. | Bus trace를 켜면 `W $0A00 $A5` 뒤에 `R $0200 $A5`가 나와야 한다. |
| DMA로 RAM 한 페이지를 OAM에 복사하기 | RAM `$0200`에 있는 `$A5`를 그대로 두고 `$02FF`에 `$5A`를 쓴다. `$2003=$00`으로 OAM의 시작 칸을 지정하고 `$4014=$02`로 DMA를 시작한다. CPU가 재개하면 OAM 주소가 한 바퀴 돌아 0이다. `$2004`에서 `$A5`를 읽고, `$2003=$FF`로 마지막 칸을 골라 `$2004`에서 `$5A`를 읽는다. | 두 읽기 중 하나라도 다르면 그 자리에서 분기한다. `bus.stall`과 `bus.dmaWrite → ppu.dmaWrite`, `bus.dmaData → ppu.dmaData`를 확인한다. |
| 흰색으로 칠하기 | `$2006=$3F`, `$2006=$00`, `$2007=$30`을 써서 공통 배경색을 흰색으로 바꾼다. | PPU의 레지스터 6에 두 번, 7에 한 번 쓰는지 확인한다. |
| 펄스 1 재생 | `$4015=$01`, `$4000=$BF`, `$4002=$40`, `$4003=$08`을 쓴 뒤 자기 주소로 점프한다. | `apu.status`의 bit 0이 켜진다. 이 회로에서 약 1.72 kHz의 펄스는 8비트 믹서 출력 65와 103을 오간다. 한 프레임(89,342도트) 동안 `sampleClock`이 797~798번 올라가는지 확인한다. |

## 4. 같은 보드에 게임 카트리지 넣기

**Pause** 후 보유한 `Super Mario Bros. (World).nes`를 같은 소켓에 가져오고 **Reset and pause at Edge 0**을 켠다. **Run**을 눌러 타이틀이 뜬 뒤 화면을 클릭한다. 기본 키에서 Enter로 시작하고, WORLD 1-1에서 →와 X로 이동과 점프를 확인한다. 흰 화면 실습에 사용한 공통 배경색과 달리 이 장면은 실제 CHR 타일, 스프라이트, 스크롤과 컨트롤러 읽기까지 함께 사용한다. [게임 조작과 부팅 신호](player.md)

아래 명령은 Chromium에서 지정한 메인 보드 파일을 **Open**으로 열고 게임을 가져온다. 타이틀, WORLD 1-1, 일시정지 후 한 에지 진행, 이동하며 점프, 오디오까지 검사한다. 메인 보드 저장 시 게임을 넣어 두었어도 다시 가져와 리셋한다. 게임이 다른 위치에 있으면 두 번째 경로를 바꾼다. 기본키를 바꿨다면 저장한 A·Start·Right 키로 검사한다. 브라우저는 검사를 진행하는 동안 클록을 게임 속도에 맞추고 저장된 중단점을 해제한다.

```sh
npm run test:nes:cartridge -- --board "/내/경로/My NES.logic.json" "/내/경로/Super Mario Bros. (World).nes"
```
