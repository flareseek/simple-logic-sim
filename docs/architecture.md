# Logicbench 아키텍처

Logicbench는 브라우저에서 디지털 회로를 그리고 실행하는 편집기다. TypeScript 편집기는 사용자가 저장할 회로 문서와 화면을 관리한다. Rust 엔진은 Web Worker 안에서 WebAssembly로 실행되며 신호, 클록, 메모리의 현재 값을 관리한다. 두 쪽이 공유하는 단위는 부품 ID와 핀 번호다.

**Runtime I/O → Play from reset**은 화면을 연결한 동기식 이진 회로를 별도 Worker에서 실행한다. 같은 평탄화된 배선과 ROM 초기값으로 레지스터 갱신식·RAM 쓰기·픽셀 샘플링을 컴파일한다. 편집기의 Step과 Run에서 멈춘 Rust 엔진은 계속 그 시점의 신호를 보관한다. [재생 경로](../web/compiled/netlist.ts) · [회로를 조립하고 실행하는 실습](nes/README.md)

## CMOS 인버터의 입력을 바꿨을 때

**Examples → CMOS inverter**를 열고 입력 부품 **A**의 몸체를 클릭해 보자. A가 `0`에서 `1`로 바뀌면 PMOS가 출력을 해제하고 NMOS가 접지 값을 전달해 Q가 `1`에서 `0`으로 바뀐다. 예제 파일에서 A의 ID는 `a`, Q의 ID는 `q`다. 이 ID를 따라가면 한 번의 클릭이 화면에 반영되기까지의 코드를 읽을 수 있다. [예제 회로](../examples/cmos-inverter.logic.json)

```mermaid
sequenceDiagram
    participant C as CircuitCanvas
    participant E as 편집기 · main.ts
    participant W as Web Worker
    participant R as Rust Simulator
    C->>E: toggle(id)
    E->>W: Simulation.send({ op: 'input', node, value })
    W->>R: set_input(id, value)
    loop 안정 또는 발진 판정까지
        W->>R: run_edges(0, budget)
        R-->>W: 진행 상태
    end
    W->>R: take_changes()
    W-->>E: 요청 ID, 변경된 출력, 발진 부품 ID
    E->>C: setValues(현재 값, 발진 부품)
```

캔버스는 클릭한 부품을 찾아 `toggle` 콜백을 호출한다. 편집기는 `DocumentCommands`에 편집을 등록하고, `changeValue`에서 Worker의 응답을 받은 뒤 문서의 입력값을 갱신한다. `applyResult`를 따라가면 같은 결과가 신호 모니터와 캔버스에 어떻게 반영되는지 볼 수 있다. [캔버스](../web/canvas.ts) · [편집기 진입점](../web/main.ts) · [명령 큐](../web/editor/commands.ts) · [신호 모니터](../web/editor/signals.ts)

## 세 가지 회로 표현

| 표현 | 담고 있는 정보 | 읽어볼 코드 |
| --- | --- | --- |
| 저장 문서 `CircuitDocument` | 버전 1의 `.logic.json`. 부품 ID, 종류, 설정, 좌표, 회전, 배선 끝점과 경유점, 메모리 초기 이미지를 담는다. 선택적 `parts`는 재사용 회로의 정의를, `runtime`은 디스플레이·컨트롤러·버스 관찰 연결을 저장한다. | [타입과 부품 정의](../web/model/components.ts) · [파일 검증](../web/model/document.ts) |
| 엔진 입력 `EngineCircuit` | 핀 사이에 신호가 어떻게 흐르는지 나타내는 방향성 연결 목록이다. 같은 이름의 터널과 여러 드라이버가 연결된 버스를 여기서 해석한다. | [연결과 폭 검사](../web/model/wiring.ts) · [토폴로지 변환](../web/model/topology.ts) |
| 실행 중인 `Circuit`와 `Engine` | 문자열 ID와 핀을 배열 인덱스로 바꾼다. `Fanout`은 목적지 입력들을 출력 슬롯별로 묶어 하나의 배열에 저장한다. 출력값이 바뀌면 엔진은 해당 슬롯의 구간만 읽어 다음에 계산할 부품을 찾는다. | [Rust 회로 컴파일](../src/circuit.rs) · [전파 엔진](../src/engine.rs) |

파일을 열 때의 출발점은 `prepareDocument`다. 이 함수는 검증한 문서, 엔진 입력, 화면의 각 핀에서 읽을 엔진 출력을 가리키는 `wireSources`를 함께 반환한다. 예를 들어 출력 두 개가 한 버스를 구동하면 변환기가 내부 `Resolved Net` 노드를 만든다. 캔버스는 이 노드의 출력으로 배선을 칠하고, **Save**는 사용자가 그린 부품과 배선을 저장한다. 실행 중인 클록 위상과 RAM에 기록된 값은 엔진이 소유하며, 파일을 다시 열면 문서에 저장된 초기 상태에서 시작한다. [모델 공개 API](../web/model.ts) · [토폴로지 변환](../web/model/topology.ts)

## 편집 명령과 상태 보존

편집, 실행 취소, 다시 실행, 회로 열기가 완료되면 편집기는 최상위 `CircuitDocument`를 IndexedDB에 저장한다. 하위 회로에서 편집해도 같은 문서에 반영된다. 저장 도중에 편집이 이어지면 가장 최근 문서를 다음에 기록한다. 홈에 다시 접속하면 파일을 열 때와 같은 `prepareDocument`로 저장본을 검증하고 시뮬레이터를 초기화한다. [자동 저장](../web/editor/autosave.ts) · [브라우저 저장소](../web/editor/draft-store.ts) · [복원 테스트](../tests/browser-autosave.mjs)

| 사용자 동작 | 편집기가 하는 일 | 시뮬레이터에서 일어나는 일 |
| --- | --- | --- |
| 부품 이동·회전·크기 변경 | 문서의 레이아웃과 캔버스의 핀·배선 경로를 갱신한다. | 실행 중인 엔진을 그대로 사용한다. |
| 입력값 변경 | `input` 요청의 결과를 문서와 화면에 반영한다. | 해당 입력에서 시작해 영향을 받는 부품을 다시 계산한다. |
| 배선 추가, 핀 수 변경, 터널 이름 변경 | 수정한 문서를 검증하고 `edit` 요청을 보낸다. | `Simulator::edited`가 호환되는 신호·저장 상태와 클록 위상을 이어받아 새 연결을 계산한다. |
| 파일 열기·재시작 | `load` 요청이 성공하면 준비한 회로를 표시한다. | 새 시뮬레이터가 초기 상태부터 계산한다. |

`DocumentCommands`는 편집을 요청 순서대로 처리하고, 실행 취소용으로 문서와 선택 상태를 최대 100개 편집까지 기록한다. 속성 패널에 입력하던 값을 저장하거나 파일을 교체할 때도 이 순서를 사용한다. **Step**과 **Run**은 편집 기록과 별개로 클록을 진행시킨다. [명령과 기록](../web/editor/commands.ts) · [속성 입력](../web/editor/inspector.ts) · [재생 제어](../web/editor/playback.ts)

## 화면과 엔진의 경계

**캔버스.** `CircuitCanvas`는 포인터·터치·키보드 입력과 그리기를 담당한다. `CanvasLayout`은 회로 좌표계의 핀, 부품 경계, 개별 배선 경로와 접점을 계산한다. 한 배선이 다른 배선과 일부 경로를 공유해도 각각 선택할 수 있어야 하므로, 선택에 쓰는 개별 경로(`lines`)와 실제로 칠하는 선(`traces`)을 따로 유지한다. 드래그 중에는 배치를 미리 보여 주고, 놓을 때 편집 콜백으로 문서를 갱신한다. [배치](../web/canvas-layout.ts) · [핀과 도형 치수](../web/canvas-geometry.ts) · [배선 경로 탐색](../web/wire-routing.ts) · [기호 그리기](../web/canvas-symbols.ts)

**Worker.** `Simulation.send`는 요청 ID로 응답을 연결한다. Worker는 요청을 도착 순서대로 실행하고, Rust의 `run_edges`에 작업량 한도를 넘겨 한 번의 호출에서 여러 에지를 실행한다. 한도에 도달하면 다음 호출에서 같은 전파 라운드를 이어간다. `step`은 현재 입력을 먼저 안정시킨 다음 모든 클록을 함께 토글하고 다시 계산한다. 응답의 `edgesAdvanced`는 실제 진행한 에지 수다. 회로를 열거나 편집할 때는 후보 시뮬레이터의 계산이 끝나야 기존 인스턴스를 교체한다. [메시지 규약과 클라이언트](../web/simulation.ts) · [Worker 처리 루프](../web/worker.ts) · [WASM 진입점](../src/lib.rs)

**Rust.** `Signal`은 두 개의 `u128` 마스크로 최대 128비트의 각 자리에 `0`, `1`, `X`, `Z`를 표현한다. 한 전파 라운드에서 각 부품은 직전에 확정된 신호를 읽고 결과를 임시 보관한다. 라운드 전체가 끝나면 결과를 함께 반영하므로 계산 도중에 작업량 한도에 도달해도 일부 부품의 새 값만 먼저 노출되지 않는다. 부품 한 개의 평가 규칙은 `Node::evaluate`에서, 반복 상태 탐지와 다음 라운드 예약은 `Engine`에서 읽을 수 있다. [신호 표현](../src/signal.rs) · [부품 평가](../src/circuit/node.rs) · [전파 라운드](../src/engine.rs)

클록을 분배할 때는 배선의 전파 순서도 중요하다. 예를 들어 Splitter의 0번 비트를 같은 버스의 1번 비트로 복사하면 그림에는 고리가 생기지만 신호는 0번에서 1번으로만 흐른다. 컴파일러는 비트별 경로를 확인해, 같은 버스의 2번 비트에 실제 피드백이 있어도 그 지연은 2번 비트에만 적용한다. 엔진이 클록을 먼저 안정시키므로, 같은 상승 에지에서 첫 번째 레지스터는 새 입력을 받고 두 번째 레지스터는 첫 번째의 직전 출력을 받는다. [피드백 경로 판정](../src/circuit/feedback.rs) · [클록 회귀 테스트](../tests/simulator.rs)

## 하위 회로에서 프레임이 나오기까지

**회로 경계.** 각 하위 회로의 Input과 Output이 이름과 폭을 가진 포트가 된다. 컴파일러는 인스턴스 경로를 사용해 내부 부품 ID와 터널 이름을 구분한다. 포트를 실제 드라이버로 연결한 뒤 임시 경계 노드를 제거하므로, 회로를 중첩해도 레지스터가 클록을 받는 순서는 같다. 화면의 포트를 Rust에서 관찰할 때도 같은 `wireSources`를 사용한다. [하위 회로 확장](../web/model/subcircuits.ts) · [핀 연결 변환](../web/model/topology.ts) · [포트별 런타임 설정](../web/model/runtime.ts)

**편집 탭.** 탭은 최상위 보드에서 시작하는 경로와 캔버스 위치, 선택 상태를 보관한다. 경로에는 배치된 인스턴스 ID와 라이브러리의 부품 정의 ID를 구분해 기록한다. 새 하위 회로는 현재 시트의 라이브러리에 빈 정의로 추가되며, 미배치 상태에서도 상위 보드 파일에 저장된다. 실행 중인 인스턴스가 있는 탭에서는 해당 인스턴스의 신호를 표시한다. `replaceSheet`는 하위 회로를 고치면 공유 정의와 상위 포트 연결을 갱신한다. 미배치 정의를 편집할 때는 기존 시뮬레이터와 버스 기록을 유지한다. [탭 전환](../web/editor/sheet-tabs.ts) · [정의 갱신과 신호 매핑](../web/model/sheets.ts)

**실행과 관찰.** Fast를 선택하면 편집기는 한 번에 하나의 실행 요청을 보낸다. Rust는 각 클록 에지의 전파가 끝날 때 픽셀, 프레임 동기, 버스 스트로브, 중단 조건을 검사한다. 자동 속도에서는 프레임 경계에서 반환하며, 모든 속도에서 중단 조건에 도달하면 즉시 반환한다. 긴 계산 중에는 짧은 작업 단위로 Worker에 제어권을 돌려준다. Worker는 완성된 RGBA 버퍼를 브라우저로 전송하고, Pause 시 누적된 변경 신호를 캔버스에 반영한다. 버스의 최근 256개 접근은 Rust에서 기록한다. 중단 조건만 재설정하는 `observe` 요청은 같은 엔진에서 새 캡처를 시작한다. [관찰과 캡처](../src/observe.rs) · [Worker](../web/worker.ts) · [재생 제어](../web/editor/playback.ts)

**Fast 기준 클록.** 회로의 선택 속성 `clockHz`는 마스터 클록의 초당 전체 주기 수다. 편집기와 Worker는 이 값의 두 배를 초당 에지 수로 사용한다. Worker는 요청당 약 10 ms 분량의 에지를 상한으로 잡고, 편집기는 실제 완료한 에지 수에 맞춰 다음 요청을 예약한다. 화면에는 각 배치에서 마지막으로 완성된 프레임을 표시한다. 값이 없는 회로는 기존 자동 속도로 실행한다. [시간 계산](../web/clock.ts) · [실행 예약](../web/editor/playback.ts)

**회로 표시.** Fast에서 `Live signals`를 켜면 Worker가 초당 최대 30회 실행 응답에 누적된 신호 변경분을 담는다. 편집기는 이 값으로 현재 시트의 회로와 신호 모니터를 갱신한다. 표시할 배치는 직전 표본과 반대 클록 위상에서 끝나도록 에지 수를 조정한다. 프레임 경계나 작업량 제한으로 같은 위상에서 끝나면 변경분을 보관했다가 다음 에지에서 표시한다. 일시정지나 중단점에서는 남은 변경분을 즉시 반영한다. [Worker](../web/worker.ts) · [시트의 신호 표시](../web/main.ts)

**스피커.** 회로 파일의 `runtime.audio`는 샘플 값과 샘플 클록의 핀을 저장한다. 샘플 클록이 0에서 1로 바뀌면 Rust가 안정된 1~8비트 값을 부호 없는 8비트 PCM으로 변환해 다음 샘플까지 보관한다. 첫 샘플을 받기 전의 출력은 무음이다. 일반 Run이나 24 kHz 미만의 Fast 기준 클록에서 소리가 켜져 있으면 Worker는 마스터 클록 에지마다 이 값을 전송 버퍼에 담는다. 편집기는 선택한 실행 속도에 맞춰 Web Audio의 `ConstantSourceNode`에 값이 변하는 시점을 예약한다. 24 kHz 이상의 기준 클록에서는 Rust가 마스터 클록과 48 kHz 출력 간의 위상을 배치 사이에 유지하면서 저장된 값을 리샘플링한다. Fast 자동 속도에서는 샘플 클록이 포착한 값을 48 kHz로 재생한다. 모든 속도에서 같은 고역 통과 필터로 직류 성분을 제거하며, 일시정지하거나 음소거하면 대기 중인 소리를 취소한다. [샘플 캡처](../src/observe.rs) · [브라우저 오디오 출력](../web/editor/audio-output.ts)

**외부 입출력.** 컨트롤러에 포커스가 있으면 브라우저가 누른 키와 게임패드 버튼을 8비트 값으로 합쳐 회로의 Input에 전달한다. 회로 파일의 `runtime.controllerKeys`는 각 비트에 할당된 물리 키 코드 목록을 비트 0부터 순서대로 저장한다. 이 필드가 없으면 기본 매핑을 사용한다. 대상 핀과 중단 조건도 회로에 저장되며, 현재 눌린 키, 프레임, 버스 기록은 실행 세션에 속한다. 카트리지 가져오기는 별도의 문서 편집으로 처리한다. PRG·CHR 파일 내용을 한 번에 메모리 초기 이미지로 옮기며, 주소 디코딩과 CPU·PPU의 동작은 사용자가 배선한 회로가 결정한다. [입출력 패널](../web/editor/runtime-panel.ts) · [컨트롤러 키 매핑](../web/model/controller-keys.ts) · [카트리지 모델](../web/model/cartridge.ts) · [전체 프레임 검증](../tests/browser-raster-example.mjs)

## 변경하려는 기능별 출발점

| 변경하려는 것 | 먼저 볼 파일 | 확인할 테스트 |
| --- | --- | --- |
| 파일 열기·저장, 기존 파일 호환성 | [파일 메뉴와 다운로드](../web/editor/files.ts), [문서 검증과 기본값 복원](../web/model/document.ts) | [모델](../tests/model.test.mjs), [편집기 파일 왕복](../tests/browser-editor.mjs) |
| 부품 종류, 기본값, 핀 너비 | [부품 정의](../web/model/components.ts), [문서 읽기](../web/model/document.ts), [Rust 핀과 평가 규칙](../src/circuit/node.rs). 새 종류는 [팔레트](../web/editor/palette.ts)에서도 등록한다. | [모델](../tests/model.test.mjs), [시뮬레이터](../tests/simulator.rs) |
| 속성 필드와 편집 동작 | [속성 패널](../web/editor/inspector.ts), [부품 설정 변경 규칙](../web/model/component-properties.ts), [편집 명령](../web/editor/commands.ts). 값의 변경이 레이아웃, 입력, 토폴로지 중 어디에 해당하는지 확인한다. | [게이트 속성](../tests/browser-gate-properties.mjs), [실행 취소](../tests/browser-history.mjs) |
| 핀 위치, 회전, 자동 배선 | [기하 계산](../web/canvas-geometry.ts), [배선 탐색](../web/wire-routing.ts), [캔버스 배치](../web/canvas-layout.ts) | [핀 기하](../tests/canvas-geometry.test.mjs), [경로](../tests/wire-routing.test.mjs), [브라우저 배선](../tests/browser-wiring.mjs) |
| 연산기, 레지스터, RAM | [산술](../src/arithmetic.rs), [메모리](../src/memory.rs), [부품 평가](../src/circuit/node.rs) | [Rust 통합 테스트](../tests/simulator.rs), [브라우저 메모리](../tests/browser-memory.mjs) |
| 피드백 회로가 편집 후 값을 유지하는 방식 | [편집 시 상태 복원](../src/circuit/edit.rs), [피드백 경로](../src/circuit/feedback.rs), [래치 경합](../src/circuit/latch.rs) | [Rust 통합 테스트](../tests/simulator.rs), [상태 회로 예제](../tests/browser-state-circuits.mjs) |

저장소 루트에서 `cargo test`로 브라우저 없이 엔진을 검증하고, `npm run test:model`로 문서·기하·배선을 검증할 수 있다. `npm test`는 두 테스트와 WASM 빌드, Chromium 브라우저 시나리오를 차례로 실행한다. `npm run build`는 WASM 생성, TypeScript 타입 검사, 배포용 번들 생성을 확인한다. [로컬 실행 환경](../README.md#run-locally) · [테스트 명령](../package.json) · [대형 회로 벤치마크](../bench/README.md)

브라우저 시나리오를 추가할 때는 `withBrowser`로 Vite와 Chromium을 시작하고, `workbench(page)`에서 회로 업로드·저장과 회로 좌표 클릭을 재사용한다. 시나리오에서는 사용자가 확인할 수 있는 신호나 문서 상태를 기다린 뒤 결과를 검사한다. [브라우저 세션](../tests/browser-session.mjs) · [공통 편집 동작](../tests/workbench.mjs) · [트랜지스터 테스트](../tests/browser-transistor.mjs)
