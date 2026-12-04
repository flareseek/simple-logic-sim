# PPU 만들기 — 주소 하나에서 화면의 한 점까지

PPU(Picture Processing Unit)는 매 클럭마다 화면의 다음 위치로 이동한다. CPU는 PPU 레지스터에 타일 번호·색·스크롤 값을 쓰고, PPU는 카트리지의 CHR에서 타일 그림을 읽는다. 이 실습의 목표는 화면 좌표 하나가 배경색과 스프라이트색 가운데 어느 것을 고르는지 배선으로 따라가는 것이다.

## 1. 빈 PPU 시트와 핀 준비하기

**New**로 빈 보드를 열고 이름을 `My PPU`로 정한다. **Input**과 **Output**을 놓고 Inspector에서 아래 Label과 Data Bits를 설정한다. `clk`는 밖에서 공통 클럭을 받을 1비트 Input이다.

| 방향 | 바깥 회로에 보일 핀 |
| --- | --- |
| 입력 | clk (1), cpuTick (1), reg (3), cpuRead (1), cpuWrite (1), dataIn (8), chrData (8), dmaWrite (1), dmaData (8) |
| 출력 | dataOut (8), chrAddr (13), rgb (24), pixel (1), frame (1), nmi (1) |

먼저 **New subcircuit**로 `timing`을 만든다. 2절을 마치면 부모 탭으로 돌아와 **Subcircuits**에서 timing을 골라 캔버스에 한 번 놓는다. 그 부품을 선택해 **Save part source**를 누르면 timing 한 장을 파일로 얻는다. 상단 **Save**는 내 PPU 전체를 보관한다. 이후 `background` 안의 `scroll`, `sprites` 안의 `one-slot`도 각 부모에서 같은 방법으로 꺼내 검사한다. 아래 명령의 파일 경로는 실제 다운로드 위치로 바꾼다.

각 시트의 부품 설정, 핀 이름, 배선 양끝은 다음 명령에서 볼 수 있다. 첫 줄로 시트 경로를 찾고 배선이 막힌 시트만 펼친다. 참고 회로를 화면에서도 대조하려면 별도 브라우저 탭에서 연다.

```sh
node scripts/nes/recipe.mjs ppu
node scripts/nes/recipe.mjs ppu /
node scripts/nes/recipe.mjs ppu /timing
node scripts/nes/recipe.mjs ppu /background/scroll
node scripts/nes/recipe.mjs ppu /sprites/one-slot
```

숫자 앞의 `$`는 16진수 주소다. 비트 번호 0은 최하위 비트다. **Joiner**의 맨 위 입력이 비트 0이다. 부품 안의 고정값은 1비트 **Switch** 또는 주소 0에 값을 넣고 주소 입력을 0에 고정한 **ROM**으로 만든다. 단독 실험에서 **한 사이클**은 clk가 0인 상태에서 **Step 두 번**이다. 첫 클릭의 상승 에지에서 저장하고 둘째 클릭의 하강 에지에서 출력이 유지되는지 본다.

## 2. 먼저 화면의 시간 만들기

timing 시트에 Input `clk, rendering`을 각각 1비트로 놓는다. Output `dot, line`은 9비트, `active, present, setVblank, clearFlags`는 1비트로 놓는다. 이 핀 Label로 저장하면 아래 검사기가 이름과 폭을 찾아 연결한다.

1. 9비트 **Register** 두 개를 놓고 각각 horizontal-dot과 vertical-line이라고 이름 붙인다. 이들의 Q를 dot과 line에 연결한다. 9비트는 0부터 511까지 담을 수 있다. 각 레지스터의 클럭에 같은 dot clock을 연결한다.
2. horizontal-dot의 Q와 상수 1을 9비트 **Adder**에 연결한다. **Comparator**로 dot와 340이 같은지 검사한다. **Multiplexer**의 입력 0에는 합, 입력 1에는 상수 0, 선택에는 비교기의 등호 출력을 연결한다. MUX 출력을 horizontal-dot의 D로 돌려보낸다.
3. line도 같은 방식으로 261 다음이 0이 되게 한다. line의 enable에는 dot가 끝나는 신호를 연결한다. 이제 한 줄은 341사이클, 한 화면은 262줄이다. `odd-frame`이라는 1비트 Register를 놓고 D에는 NOT Q를 연결한다. `skip = (line=261) AND rendering AND odd-frame AND (dot=339)`를 만든다. 위의 dot=340 비교값과 skip을 OR한 신호를 dot MUX의 선택과 line의 EN 양쪽에 쓴다. odd-frame의 EN은 이 신호 AND (line=261)이다. 첫 프레임은 89,342사이클, 렌더링을 켠 둘째 프레임은 89,341사이클이다.
4. `active = (dot < 256) AND (line < 240)`를 만든다. `present, setVblank, clearFlags`는 각각 line이 240, 241, 261일 때 (dot=0)과 AND한 결과다. 부모 PPU에서 `active AND (NOT clk)`를 pixel로, present를 frame으로 보낸다. 좌표가 상승 에지에서 바뀐 뒤 하강 에지에서 RGB를 샘플한다.

**timing만 시험하기.** 부모의 timing 부품에서 저장한 파일을 다음 명령에 준다. 검사기는 clk와 rendering을 구동한다. 255사이클에 dot=255·active=1, 256사이클에 active=0, 341사이클에 line=1·dot=0이 나와야 한다. 두 번째 준비 줄에서 dot=339 다음에 곧바로 line=0·dot=0이 되는지도 확인한다.

```sh
npm run wasm
node tests/nes-ppu.mjs --timing "/경로/timing.logic.json"
```

## 3. CPU가 쓰는 레지스터 만들기

부모 PPU 시트로 돌아온다. CPU 버스에서 PPU를 선택하면 주소의 아래 3비트가 `reg`로 온다. 예를 들어 CPU 주소 `$2006`과 `$200E`는 모두 6을 보낸다. `cpuTick AND cpuWrite`와 `reg = n`을 AND해서 레지스터마다 한 사이클 길이의 쓰기 enable을 만든다. `clk`는 각 저장 부품의 클럭 핀에 직접 연결한다. reg 0·1의 쓰기 enable로 두 개의 8비트 Register에 dataIn을 저장한 것이 PPUCTRL·PPUMASK다. 읽기 쪽도 `cpuTick AND cpuRead`에 reg=2, 4, 7을 각각 AND해 statusRead·oamRead·dataRead를 만든다.

| reg | 이름 | 쓰거나 읽을 때의 변화 |
| --- | --- | --- |
| 0 | PPUCTRL | 쓰기. 배경·스프라이트 CHR 뱅크, 네임테이블, 주소 증가량, 스프라이트 높이와 NMI 허용을 저장한다. |
| 1 | PPUMASK | 쓰기. 배경, 스프라이트, 왼쪽 8픽셀 표시 및 회색조를 제어한다. |
| 2 | PPUSTATUS | 읽기. bit 7은 수직 공백, bit 6은 sprite zero hit, bit 5는 스프라이트 초과다. 읽은 에지에서 bit 7과 쓰기 순번이 지워진다. |
| 3, 4 | OAMADDR, OAMDATA | 3에 스프라이트 메모리 주소를 쓰고, 4로 그 주소의 바이트를 읽거나 쓴다. 쓰면 다음 주소로 이동한다. |
| 5 | PPUSCROLL | 두 번 쓰면 가로 스크롤과 세로 스크롤을 차례로 설정한다. |
| 6 | PPUADDR | 주소의 상위, 하위 바이트 순으로 쓴다. 두 번째 쓰기에서 현재 VRAM 주소가 설정된다. |
| 7 | PPUDATA | 현재 VRAM 주소의 메모리로 연결된다. 접근 뒤 주소가 1 또는 32만큼 증가한다. |

PPUCTRL의 bit 0~1은 t의 네임테이블 번호, 2는 주소 증가량(0이면 1, 1이면 32), 3·4는 각각 8×8 스프라이트와 배경 CHR 뱅크, 5는 스프라이트 높이(0이면 8, 1이면 16), 7은 NMI 허용이다. PPUMASK의 bit 0은 회색조, 1·2는 왼쪽 여덟 열의 배경·스프라이트 허용, 3·4는 화면 전체의 배경·스프라이트 허용이다. `rendering`은 bit 3 OR bit 4다.

**읽기 버스 만들기.** 8비트 Register `CPU-I-O-latch`에 CPU가 쓸 때는 dataIn, 읽을 때는 dataOut, DMA가 OAM에 쓸 때는 dmaData를 저장한다. EN은 이 세 조건의 OR다. reg를 선택 입력으로 하는 8채널 MUX에 reg 순서대로 latch Q, Q, 상태값, Q, OAM 바이트, Q, Q, VRAM 읽기값을 연결한다. 상태값은 Q의 하위 5비트와 overflow·hit·vblank를 낮은 자리부터 합친다. 4~6절에서 VRAM과 OAM을 만든 뒤 7절의 쓰기·읽기 실험으로 확인한다. [PPU 버스 검증 프로그램](https://github.com/christopherpow/nes-test-roms/blob/master/ppu_open_bus/source/ppu_open_bus.s)

## 4. v, t, w와 스크롤 주소 조립하기

부모 PPU에 `background` 시트를 만들고 그 안에 `scroll` 시트를 만든다. scroll의 Input은 8비트 data와 1비트 clk, ctlWrite, scrollWrite, addrWrite, statusRead, dataAccess, stride32, tileStep, lineStep, copyX, copyY다. Output은 v(15), fineX(3)다.

1. `scroll` 시트에 15비트 레지스터 두 개를 놓는다. `temporary-t`는 CPU가 준비하는 다음 좌표, `current-v`는 실제로 읽을 주소다. 아래 표대로 **Splitter**와 **Joiner**로 필드를 꺼내거나 다시 합친다.
2. 1비트 `second-write-w`는 `$2005`나 `$2006`을 쓸 때마다 반전된다. `$2002`를 읽으면 0으로 돌아간다. 첫 `$2005` 쓰기의 상위 5비트는 t의 coarse X, 하위 3비트는 별도 `fine-X` 레지스터에 넣는다. 두 번째 쓰기는 같은 방식으로 coarse Y와 fine Y를 구성한다.
3. 8픽셀마다 coarse X를 증가시킨다. 31 다음은 0이고 가로 테이블 비트를 반전시킨다. 보이는 줄의 마지막에서는 fine Y를 증가시킨다. fine Y가 7에서 넘어갈 때 coarse Y도 증가한다. coarse Y 29의 다음은 0이며 세로 테이블 비트가 반전된다.
4. 각 줄의 dot 256에서 가로 필드를 t에서 v로 복사한다. 준비 줄(line 261)의 dot 279~303에서 세로 필드를 복사한다. 게임이 화면 윗줄과 플레이 영역에 다른 가로 스크롤을 주는 데 이 가로 복사를 사용한다.

`$2006`의 첫 쓰기는 data의 아래 6비트를 t[13:8]에 넣고 t[14]를 0으로 만든다. 둘째 쓰기는 t[7:0]에 data를 넣고 **그 새 주소** 전체를 v에도 적재한다. v의 D 앞에 MUX를 두어 둘째 주소 쓰기, `$2007` 읽기·쓰기 뒤의 증가, 렌더링용 갱신 순으로 우선권을 준다. coarse Y=31에서 넘어갈 때에는 테이블 비트를 유지한 채 0으로 돌아간다.

| v 또는 t의 비트 | 뜻 |
| --- | --- |
| 0~4 / 5~9 | 현재 테이블 안의 타일 열 / 행 |
| 10 / 11 | 가로 / 세로 네임테이블 번호 |
| 12~14 | 8픽셀 타일 안의 세로 줄 |

자료의 하드웨어 dot 1이 이 회로의 dot 0이다. 예를 들어 자료의 dot 257은 이 시트에서 256으로 비교한다. [NESdev 스크롤 레지스터와 타이밍](https://www.nesdev.org/wiki/PPU_scrolling)

**스크롤 시트만 시험하기.** background 탭에 방금 만든 scroll을 배치하고 **Save part source**로 저장한다. 검사기는 addrWrite와 함께 `23`, `FE`를 한 사이클씩 보내 v가 0에서 `$23FE`로 바뀌는지 확인한다. dataAccess 한 번에 `$23FF`, stride32=1에서 한 번 더 보내면 `$241F`다. 이어서 첫·둘째 쓰기 구분과 타일 행·열의 끝에서 테이블이 바뀌는지를 검사한다.

```sh
node tests/nes-ppu.mjs --scroll "/경로/scroll.logic.json"
```

## 5. 타일 번호에서 배경 픽셀까지

background 시트에는 clk(1), dot(9), line(9), data(8), ctrl(8), rendering(1), writes(8), statusRead(1), dataRead(1), chrData(8)를 입력으로 둔다. 출력은 color(4), chrAddr(13), cpuChr(1), readBuffer(8), paletteAddr(5), paletteAccess(1)다. 상위 PPU에서 `writes[n]`은 reg n의 쓰기 enable이다. scroll에는 writes의 bit 0·5·6을 ctlWrite·scrollWrite·addrWrite로, `writes[7] OR dataRead`를 dataAccess로, ctrl bit 2를 stride32로 보낸다.

1. **RAM**의 Data Bits를 8, Address Bits를 11로 잡는다. 2,048바이트 중 각 1KiB의 처음 960바이트는 32열 × 30행 타일 번호, 마지막 64바이트는 색 조합 속성이다. 대상 카트리지는 수직 미러링이므로 v의 아래 11비트가 이 RAM 주소가 된다. `$2000`과 `$2800`이 같은 셀을 가리키는 이유다.
2. dot의 아래 3비트를 **Splitter**로 꺼내면 0~7이 반복된다. 단계 0에 네임테이블의 타일 번호를 저장한다. 단계 1엔 속성 바이트를 읽는다. 속성 바이트 하나에는 4개 영역의 2비트 팔레트 번호가 담긴다. coarse X와 Y의 bit 1로 영역을 고르고 `quadrant-palette`에 저장한다.
3. CHR 주소의 bit 12는 PPUCTRL의 배경 뱅크, bit 4~11은 타일 번호, bit 3은 비트플레인 번호, bit 0~2는 타일 안의 줄이다. 단계 2에 비트플레인 0을, 단계 3에 비트플레인 1을 CHR에서 읽는다. 예를 들어 뱅크 0, 타일 1, 줄 2의 주소는 `$0012`와 `$001A`다. 양쪽 바이트의 맨 왼쪽 bit 7이 그 줄의 첫 픽셀이다.
4. 단계 7에서 `tile-plane-0`, `tile-plane-1`의 하위 8비트를 읽어 둔 두 바이트로 교체한다. 두 레지스터의 폭은 16이다. 시프트할 때 윗바이트로 넘어간 이전 타일까지 남아 있어 `15 − fine X`에서 현재 픽셀을 얻을 수 있다. 팔레트 번호의 두 비트도 각각 8번 복제해 같은 방식으로 옮긴다.
5. 두 비트플레인의 픽셀 번호가 0이면 투명이다. 그 밖의 값이면 `팔레트 번호 × 4 + 픽셀 번호`가 색 RAM 주소다. 예를 들어 팔레트 1의 픽셀 1은 `$3F05`를 읽는다.

**언제 읽고 옮길지 배선하기.** `drawLine = rendering AND (line < 240 OR line = 261)`을 만든다. 아래 비교기의 결과를 각 Register의 EN에 연결한다.

| 조건 | 한 상승 에지에서 할 일 |
| --- | --- |
| drawLine이고 dot가 0~255 또는 320~335 | 시프트 레지스터 네 개를 왼쪽으로 한 비트씩 민다. 단계 0·1·2·3의 읽기와 단계 7의 로드도 이 구간에서만 허용한다. |
| 위 조건에서 단계 7 | 새 하위 바이트와 이전 Q의 bit 7~14를 각각 D의 bit 0~7, 8~15에 넣는다. coarse X도 증가시킨다. 320~335에서 다음 줄의 첫 **두 타일**을 미리 채운다. |
| drawLine이고 dot=255 / dot=256 | 255에서 세로 좌표를 증가시킨다. 256에서 t의 가로 필드를 v로 복사한다. |
| rendering이고 line=261, dot=279~303 | t의 세로 필드를 v로 복사한다. |

**공유 주소선 만들기.** CIRAM의 주소 MUX는 CPU가 `$2007`에 접근하면 v[10:0]을 선택한다. 렌더링 단계 1에는 `(v[10] × $400) + $3C0 + ((coarseY >> 2) × 8) + (coarseX >> 2)`를 선택하고, 나머지 단계에는 v[10:0]을 선택한다. 속성 바이트에서 꺼낼 2비트 묶음 번호는 `2 × coarseY[1] + coarseX[1]`이다. CIRAM의 쓰기 EN은 `$2007` 쓰기 중 VRAM 주소가 `$2000~$3EFF`일 때만 1이다. VRAM 영역 판정에는 v의 아래 14비트를 쓴다.

하나뿐인 `chrAddr` 출력에도 MUX가 필요하다. CPU가 `$2007`로 `$0000~$1FFF`를 읽으면 v[12:0], 그 밖에서 dot=256~319이면 스프라이트 패턴 주소, 나머지에는 배경 패턴 주소를 선택한다. `$2007`을 읽는 에지에서 읽기 버퍼에는 CHR 영역이면 chrData, 그 밖에는 CIRAM 출력을 저장한다. CPU의 dataOut은 보통 **갱신 전 버퍼**를 내보낸다. `$3F00~$3FFF` 읽기에서는 현재 팔레트의 하위 6비트와 CPU-I-O-latch의 상위 2비트를 합쳐 즉시 내보낸다. [주소 선택과 fetch 회로](../../scripts/nes/ppu-background.mjs)

background 출력에서 color[1:0]은 두 비트플레인, color[3:2]는 속성의 팔레트 번호다. cpuChr은 CHR 영역의 CPU 읽기 신호, paletteAccess는 팔레트 영역의 CPU 읽기 또는 쓰기 신호, paletteAddr는 v[4:0]이다. readBuffer에는 앞서 만든 읽기 버퍼 Q를 연결한다. 부모에 background를 배치해 **Save part source**로 저장한 후 아래처럼 검사한다. 외부에서 타일 1·팔레트 2·하위 플레인 `$80`을 주면 타일의 첫 픽셀은 color=9, 다음 픽셀의 하위 두 비트는 0이다. 배경이 여기까지 통과하면 색 RAM이나 스프라이트까지 조립하기 전에 CHR 읽기와 시프트 순서를 확인한 것이다.

```sh
node tests/nes-ppu.mjs --background "/경로/background.logic.json"
```

## 6. 스프라이트 한 줄 조립하기

PPU 부모에 `sprites` 시트를 만든다. 입력은 clk(1), dot(9), line(9), ctrl(8), rendering(1), oamAddrWrite(1), oamWrite(1), oamRead(1), data(8), dmaWrite(1), dmaData(8), chrData(8)다. oamAddrWrite·oamWrite에 reg 3·4의 쓰기 enable을 보낸다. 출력은 sample(6), chrAddr(13), oamByte(8), overflow(1)다.

1. `sprites` 시트의 `primary-OAM-Y`, `primary-OAM-tile`, `primary-OAM-attributes`, `primary-OAM-X`는 각각 64×8비트 RAM이다. 한 스프라이트가 Y·타일·속성·X 순으로 네 바이트를 차지한다. OAMADDR 하위 두 비트로 RAM을 고르고 상위 여섯 비트로 스프라이트를 고른다. 속성 RAM의 데이터 입력 앞에 8비트 AND를 놓고 다른 입력을 `0xE3`에 연결한다. 사용하지 않는 비트 2~4는 읽으면 항상 0이다. OAMADDR는 oamAddrWrite에서 data를 적재하고 oamWrite 또는 dmaWrite에서 1 증가한다. 두 쓰기 중 선택된 뱅크에만 WE를 준다. DMA 때에는 dmaData, CPU 쓰기 때에는 data를 RAM에 보낸다. CPU 읽기·쓰기나 DMA 쓰기 중 네 뱅크의 주소는 OAMADDR[7:2], 나머지에는 dot[5:0]이다. 네 뱅크의 Q를 OAMADDR[1:0]으로 골라 oamByte에 낸다.
2. 각 줄의 dot 64~127 동안 64개 항목을 하나씩 비교한다. 저장된 Y는 첫 표시 줄보다 1 작다. 현재 line에서 Y를 뺀 값이 0~7이면 다음 줄에 그릴 8×8 스프라이트다. `secondary-OAM`에는 먼저 찾은 8개를 순서대로 넣는다. 8×16 설정에서는 0~15를 검사한다.
3. dot 256~319의 수평 공백을 여덟 구간으로 쓴다. 각 구간에서 CHR 두 바이트를 한 `slot`에 넣는다. 수직 뒤집기는 패턴 줄을 반대로, 수평 뒤집기는 비트 선택 순서를 반대로 잡는다. 다음 줄에서 `dot − 왼쪽 X`가 0~7일 때만 그 슬롯의 불투명 픽셀을 사용할 수 있다.
4. 두 슬롯이 겹치면 OAM 번호가 작은 것이 우선이다. 선택한 스프라이트의 속성 bit 5가 1이고 배경도 불투명하면 배경을 표시한다. 스프라이트 0과 배경 양쪽 픽셀이 불투명하면 `sprite-zero-hit`가 1로 유지된다. 왼쪽 가장자리 마스크와 마지막 열 예외를 적용한다. 게임은 이 신호로 화면을 그리는 도중 스크롤을 바꿀 시점을 찾는다.

secondary-OAM을 폭 29, 주소 3비트 RAM으로 만든다. 낮은 비트부터 패턴 행(4), 타일(8), 속성(8), X(8), 원래 OAM 번호가 0인지(1)를 저장한다. dot 0에서 찾은 수를 0으로 지우고, 보이는 줄의 dot 64~127에서 rendering이 1일 때 높이 범위 안의 항목을 센다. 8개가 찼을 때 다음 후보가 오면 overflow를 세운다. dot 256~319에서는 `slot=(dot >> 3) AND 7`이 읽기 주소다. 각 슬롯의 단계 0에서 하위 플레인, 1에서 상위 플레인과 속성·X를 적재한다. 이때 slot 번호가 찾은 수보다 작을 때만 그 슬롯을 유효하게 만든다.

세로 뒤집기(bit 7)는 행 번호를 높이−1과 XOR한다. 8×16에서는 타일 번호의 bit 0이 뱅크이고 `(타일 번호 AND $FE) OR 행[3]`이 실제 타일 번호다. 8×8에서는 PPUCTRL bit 3과 원래 타일 번호를 쓴다. CHR 주소는 어느 쪽이든 `4096 × 뱅크 + 16 × 타일 + 8 × 플레인 + (행 AND 7)`이다. 화면에서 읽을 비트는 가로 뒤집기(bit 6)가 꺼졌을 때 `7 − (dot − X)`, 켜졌을 때 `dot − X`다. 겹침 플래그는 보이는 구간이고 dot<255이며 양쪽 마스크를 적용한 뒤 두 픽셀이 모두 불투명하고 이 슬롯이 OAM 0일 때 세운다.

**슬롯 하나를 먼저 시험하기.** sprites 안에서 `one-slot` 한 장을 만든다. Input은 clk(1), dot(9), fetchLow(1), fetchHigh(1), chr(8), x(8), attr(8), enabled(1), spriteZero(1)다. fetchLow는 하위 플레인을, fetchHigh는 상위 플레인과 x·attr·enabled·spriteZero를 저장한다. Output sample(6)의 낮은 비트부터 픽셀 번호(2), 팔레트(2), 배경 뒤로 보내기(1), 스프라이트 0 여부(1)를 합친다. 또 다른 Output opaque(1)는 저장된 enabled AND (9비트 dot−X < 8) AND (픽셀 번호 ≠ 0)이다. x=16에서 하위 플레인 `$80`과 상위 플레인 `$01`을 주면 x=16·23의 픽셀은 각각 1·2이고 가운데 여섯 픽셀은 투명하다. sprites 탭에서 one-slot을 한 번 배치해 **Save part source**로 꺼낸 뒤 아래 명령으로 검사한다. 통과하면 같은 정의를 일곱 번 더 배치한다. slot-i의 fetchLow와 fetchHigh는 dot=256~319이고 slot=i일 때 각각 단계 0과 1에서만 켠다. 6비트 상수 0에서 시작해 7번부터 0번까지 MUX를 잇는다. 각 MUX는 opaque=1이면 그 슬롯의 sample, 0이면 앞선 결과를 고른다. 마지막 MUX가 sprites.sample이다.

```sh
node tests/nes-ppu.mjs --slot "/경로/one-slot.logic.json"
```

## 7. 프레임 경계와 색 확인하기

부모에 `palette` 시트를 만든다. 입력에는 clk(1), dot(9), mask(8), dataIn(8), dataWrite(1), backgroundColor(4), spriteSample(6), paletteAccess(1), cpuAddress(5)를 둔다. mask는 PPUMASK, dataWrite는 reg 7 쓰기 신호다. background에서 color·paletteAccess·paletteAddr를, sprites에서 sample을 받는다. 출력은 rgb(24), cpuColor(6), zeroOverlap(1)이다.

1. line 241, dot 0에서 수직 공백 플래그를 세운다. PPUCTRL bit 7이 1이면 `nmi`가 올라가 CPU에 알린다. CPU가 `$2002`를 읽으면 읽기 전 상태를 받아가고 그 에지에서 공백 플래그가 내려간다. 준비 줄의 시작에서는 공백과 sprite zero hit 등의 플래그를 지운다.
2. `palette` 시트에 주소 5비트·데이터 6비트 RAM을 놓는다. 스프라이트가 이기면 주소는 `16 + 4 × 팔레트 번호 + 픽셀 번호`, 배경이 이기면 `4 × 팔레트 번호 + 픽셀 번호`, 둘 다 투명하면 0이다. CPU의 팔레트 접근 중에는 v[4:0]을 선택한다. 주소 하위 2비트가 00이면 bit 4를 0으로 만들어 `$3F10/14/18/1C`를 `$3F00/04/08/0C`와 겹친다. RAM의 D에는 dataIn[5:0], WE에는 dataWrite AND paletteAccess, CLK에는 clk를 넣는다. 회색조가 켜지면 RAM 출력에 `$30`을 AND한다. 이 6비트를 주소로 쓰는 24비트 ROM이 RGB를 만든다. 회색조 적용 뒤 6비트는 cpuColor에도 보낸다. `zeroOverlap`은 배경과 스프라이트가 모두 불투명하고 spriteSample[5]가 1일 때 1이다. 각각의 불투명 판정에는 픽셀 번호가 0보다 크고 화면 표시 마스크가 켜져 있어야 하며, dot<8이면 왼쪽 마스크도 필요하다. 다음 명령의 출력 전체를 **NTSC-RGB → Edit contents**에 붙여 넣고 **Apply**한다.

```sh
node scripts/nes/recipe.mjs ppu /palette NTSC-RGB
```

### 내 PPU에 테스트 타일 꽂기

1. 부모 PPU에서 clk·dot·line과 3절의 CPU 신호를 해당 하위 시트에 연결한다. palette.rgb를 최상위 rgb에 연결한다. dataOut은 3절의 8채널 MUX, chrAddr는 5절의 CHR 주소 MUX, pixel·frame은 2절의 신호, nmi는 vblank AND PPUCTRL[7]에 잇고 **Save**한다. 새 보드에 **Import subcircuit**으로 이 PPU를 배치한다. Clock을 clk에 연결한다. cpuTick에는 켜진 Switch를 연결하고 dmaWrite와 cpuRead는 초기에 0으로 둔다. reg(3), dataIn(8), cpuRead(1), cpuWrite(1), dmaWrite(1), dmaData(8)에 대응하는 Input을 만들어 잇는다. **ROM** 하나를 주소 13비트·데이터 8비트로 설정한다. PPU의 chrAddr를 ROM 주소에, ROM 출력을 PPU의 chrData에 잇는다.
2. 아래 내용을 ROM의 **Edit contents**에 붙여 넣는다. 타일 0은 여덟 픽셀이 모두 불투명하다. 타일 1은 맨 왼쪽 한 픽셀만 불투명하다. 나머지 주소는 0이다.

```text
0000: FF
0001: FF
0002: FF
0003: FF
0004: FF
0005: FF
0006: FF
0007: FF
0010: 80
0011: 80
0012: 80
0013: 80
0014: 80
0015: 80
0016: 80
0017: 80
```

3. PPU의 dataOut에 8비트 Output을 연결해 같은 이름을 붙인다. 시험판을 **Save**한 뒤 버스부터 확인할 수 있다. 처음에는 cpuTick=1, cpuRead=0, cpuWrite=1이다. reg=6에서 dataIn에 `0x20`, `0x00`을 한 사이클씩 쓰고, reg=7에 `0x34`를 한 사이클 쓴다. reg=6에 `0x28`, `0x00`을 한 사이클씩 쓴다. reg=7, cpuWrite=0, cpuRead=1로 바꿔 한 사이클 보내면 버퍼가 채워져 dataOut에 `0x34`가 보인다. 한 사이클 더 보내고 reg=0으로 바꾸어도 마지막 읽기값 `0x34`가 남는다. 화면 실험은 저장한 시험판을 새로 열어 클럭과 RAM을 초기 상태로 돌린 뒤 시작한다.

4. **Runtime I/O → Configure → Pixel display**에 PPU의 rgb, pixel, frame을 차례로 지정한다. 같은 창에서 **Pause on signal**에 frame의 **Rising edge**를 지정한다. **Apply** 후 **Save**로 이 시험판을 보관한다. 아래 두 실험은 각각 이 파일을 새로 연 상태에서 시작한다. 레지스터에 쓰는 바이트는 16진수다. Inspector에는 `10`을 `0x10`처럼 적는다. 화면의 줄과 x 좌표는 0부터 세는 10진수다. `reg ← data` 한 번마다 cpuWrite=1에서 값을 설정한 뒤 **Step 두 번** 누른다. `VRAM[$주소] ← 값`은 reg 6에 주소 상위·하위 바이트를 차례로 쓰고 reg 7에 값을 쓰는 세 사이클이다.

### 겹친 두 스프라이트에서 어느 색이 보일까?

1. `3←00`으로 OAM 쓰기 주소를 0으로 잡는다. reg를 4에 두고 dataIn에 `00 00 00 10`을 한 바이트씩 네 사이클에 걸쳐 쓴다. 이것이 0번의 Y·타일·속성·X다. 주소는 자동으로 증가한다. 곧이어 `00 00 01 16`을 같은 방법으로 쓴다. 두 스프라이트 모두 여덟 픽셀이 불투명한 타일 0을 쓰고, 0번은 x=16, 1번은 x=22에서 시작한다. 속성의 하위 두 비트가 고른 팔레트는 각각 0, 1이다.
2. VRAM[$3F00]←21, VRAM[$3F01]←30, VRAM[$3F11]←16, VRAM[$3F15]←21을 쓴다. 배경 타일은 흰색, 스프라이트 0번은 빨강, 1번은 파랑이 된다. `0←00`, `5←00`, `5←00`, `6←20`, `6←00`, `1←1E`로 스크롤과 주소를 맞추고 표시를 켠다.
3. x=22에서 두 색 중 어느 것이 보일지 먼저 예상한다. cpuWrite를 0으로 내리고 **Fast → Run**한다. 첫 frame에서 멈추면 다시 **Run**한다. 두 번째 화면의 줄 3을 왼쪽부터 확인한다.

| x 좌표 | 이 위치를 덮는 스프라이트 | 표시할 RGB |
| --- | --- | --- |
| 15 | 없음 | 흰 배경 `FFFFFF` |
| 16~21 | 0번 | 빨강 `C72E00` |
| 22~23 | 0번과 1번 | OAM 번호가 작은 0번의 빨강 `C72E00` |
| 24~29 | 1번 | 파랑 `53AEFF` |
| 30 | 없음 | 흰 배경 `FFFFFF` |

reg=2로 두면 dataOut의 bit 6도 1이다. 0번이 불투명한 배경과 겹쳤기 때문이다. x=24가 흰색이면 1번 슬롯의 fetchHigh와 enabled, 팔레트 1의 색을 살핀다. x=24는 파랑인데 x=22까지 파랑이면 0번과 1번의 sample을 고르는 MUX 순서를 확인한다.

### 가로 스크롤 경계 확인하기

시험판을 **Open**으로 새로 연다. VRAM[$3F00]←21, VRAM[$3F01]←30, VRAM[$2400]←01, VRAM[$27C0]←01, VRAM[$3F05]←16을 쓴다. `0←00`, `5←FF`, `5←00`, `1←0A`를 쓴 뒤 cpuWrite를 0으로 내린다. **Run**으로 첫 frame에서 멈추고 다시 **Run**하여 두 번째 화면을 본다. 줄 0의 x=0은 흰색, x=1은 빨강, x=2~8은 파랑 `53AEFF`, x=9는 다시 빨강이다.

### 내 PPU의 여덟 슬롯 검사하기

아래 명령에 **시험판에 가져온 내 PPU 부품 파일**을 준다. 검사기가 같은 CHR을 연결하고 위 실험을 여덟 슬롯으로 늘린다. x=16, 22, 28, 34, 40, 46, 52, 58에 빨강과 파랑을 번갈아 놓고, 줄 3의 x=15~66에서 각 슬롯만 보이는 구간과 이웃 슬롯이 겹친 두 픽셀을 모두 비교한다. 오류 메시지에 나오는 슬롯과 x 좌표로 해당 배선을 찾는다. 같은 실행에서 VRAM 읽기, DMA, 프레임 스트로브, sprite-zero-hit, NMI, 가로 스크롤도 확인한다. 인자를 생략하면 저장소의 기준 PPU를 검사한다.

```sh
npm run wasm
node tests/nes-ppu.mjs "/경로/My PPU.logic.json"
```

그림이 단색이면 `PPUMASK` bit 3과 4, CHR 주소와 데이터, 비트플레인 시프트 레지스터, 팔레트 번호 순으로 본다. 상태 폴링이 끝나지 않으면 `timing → vertical-line`, `vblank-flag`, `sprite-zero-hit`를 살핀다. 이 시트는 대상 NROM의 수직 미러링과 고정 CHR ROM 배선을 사용한다. RGB 표는 NTSC 색의 근삿값이다. 실기 차이로는 PPUMASK 색 강조, 아날로그 출력, OAM 초과 검사의 하드웨어 오류와 개별 VRAM 버스 접근 타이밍이 있다. [PPU 레지스터 참고](https://www.nesdev.org/wiki/PPU_programmer_reference) · [렌더링 순서](https://www.nesdev.org/wiki/PPU_rendering)

완성 배선을 편집기에서도 비교하려면 `node scripts/nes/build.mjs ppu /tmp/ppu.logic.json`을 실행해 별도 탭에서 **Open**한다. 이 참고판은 clk가 Clock이라 바로 **Step**으로 진행할 수 있다. **Select**에서 timing을 더블클릭해 horizontal-dot과 vertical-line을 선택하면 Inspector에서 Q 값을 읽을 수 있다.
