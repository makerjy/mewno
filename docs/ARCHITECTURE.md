# 로컬 전사 구조

React는 Tauri 명령으로 현재 작업 상태와 편집 결과를 읽습니다. 파일 선택은 macOS 선택 창, 드래그는 Tauri의 파일 드롭 이벤트를 사용합니다. 디렉터리와 존재하지 않는 경로는 큐에 넣지 않습니다. 여러 파일 추가는 한 트랜잭션이며 실행 중인 동일 경로는 중복 제외합니다.

Rust 작업자 한 개가 SQLite의 삽입 순서대로 작업합니다. 대기 → 모델 확인 → 음원 변환 → 구간 준비 → 전사 → 완료로 진행합니다. 앱이 다시 열리면 대기 작업을 이어가며, 실행 중 중단된 작업에는 재시도를 표시합니다. 취소된 작업의 일부 전사문은 게시하지 않습니다.

AVFoundation sidecar는 첫 오디오 트랙을 16 kHz 모노 PCM으로 스트리밍합니다. 수동 WAV 경로는 PCM16 모노 16 kHz 헤더를 검사합니다. 현재 5분씩 순차 처리하며 모든 구간의 시작 시간은 원본 PCM의 샘플 위치에서 계산합니다. 첫 유음 구간의 감지 언어를 이후 구간에 사용합니다. 편집 경계에 걸친 단어와 도중에 언어가 바뀌는 녹음에는 검토가 필요합니다. 1시간당 약 115 MB의 임시 PCM과 한 구간 약 10 MB의 WAV 저장 공간을 사용합니다. 파일과 모델은 자식 프로세스의 인자로 전달합니다.

TranscriptionBackend의 whisper.cpp 구현은 패키지 안의 whisper-cli를 호출합니다. Metal 자동 선택을 먼저 시도하고 실행 실패 시 CPU로 재시도합니다. CLI가 자체 CPU 폴백을 수행할 수도 있어 화면은 실제 계산 장치를 추정하지 않습니다. 구간의 출력은 정수 밀리초로 읽어 해당 청크 길이에 맞게 제한합니다. 완료 상태, 원문, 편집본, 원본 파일 식별 정보는 한 트랜잭션으로 기록합니다.

SQLite의 jobs는 녹음 경로와 실행 설정, segments는 (작업 UUID, 구간 순번)과 인식 원문 및 수정본, sources는 파일 식별 정보, prefs는 설정을 담습니다. 원본과 다른 파일이 동일 위치에 놓이면 재생을 보류합니다. 사용자가 지정한 Markdown 파일은 같은 디렉터리의 임시 파일에 먼저 쓴 뒤 교체합니다.


## 직접 녹음

왼쪽 녹음 화면에서 선택한 모드·마이크 ID·앱 번들 ID를 Rust가 macOS 도우미에 전달합니다. 도우미는 AVFoundation 마이크 입력과 시스템 오디오 출력(macOS 14.2 이상은 Core Audio 프로세스 탭, 14.0~14.1은 ScreenCaptureKit)을 공통 호스트 시간에 맞춥니다. 원본 트랙은 48 kHz 모노 PCM16 WAV이며, 중첩된 프레임은 한 번만 쓰고 간격은 무음으로 남깁니다. 일시정지 시간은 양쪽 트랙에서 제외합니다. 입력 레벨은 소스별 65 ms 피크 64개로 표시합니다.

종료 시 원본 트랙에서 16 kHz 재생·전사용 WAV를 블록 단위로 만듭니다. 기본값은 녹음을 저장하고 전사 대기열에 넣는 `queued` 상태입니다. 자동 전사를 끄면 `recorded` 상태로 보관하고, **전사하기**를 누르면 같은 기록을 `queued`로 바꿉니다. 저장과 DB 등록 사이에 종료된 경우 다음 실행에서 완료된 WAV를 다시 등록합니다. 부분 전사는 최근 12초 단위로 표시하고, 다음 구간에서 직전 1초를 다시 들으며 이전 구간의 문장을 걸러냅니다. 마지막 구간을 포함한 전체 원본으로 최종 전사합니다.

Rust는 녹음 도우미와 표준 입출력으로 소통합니다. 다른 OS의 녹음 구현을 추가할 때 장치 목록, 상태·레벨 이벤트, 저장 파일 규약을 재사용할 수 있습니다.

## 강의 세션과 복구 (0.3.0)

세션 UUID가 캡처 도우미, 녹음 폴더, SQLite 작업, 알림을 연결한다. 사용자가 바꾸는 제목은 메타데이터에만 반영한다. 파일 경로와 전사 구간 키는 UUID에 묶여 있다. 세션마다 도우미를 하나씩 실행해 개별 종료와 입력 오류를 격리한다. 도우미의 메모리 비용은 동시 세션 수에 비례한다.

경과 시간은 잠자기를 포함하는 Swift ContinuousClock, 특정 시각은 시스템 시계, 원본 길이는 PCM 프레임 수로 계산한다. Mac이 잠든 동안은 오디오를 수집할 수 없으며 종료 처리는 도우미가 다시 실행될 때 이루어진다. 세션 종료 시 트랙에서 합본을 만들고 WAV 헤더·길이를 검사한 뒤 작업과 녹음 메타데이터를 한 SQLite 트랜잭션으로 등록한다. 저널이 남으면 다음 실행 시 완성된 합본 또는 복구 가능한 트랙을 사용한다. 녹음 중에는 새 전체 전사를 대기시킨다. 이미 시작한 추론과 사용자가 켠 부분 전사는 자원을 함께 쓴다.

무음 판정에는 일정 시간 안에 도착한 입력 버퍼의 RMS를 사용한다. 기준은 약 −50 dBFS다. 강의 중 음악도 유효 신호로 취급하므로 배경 소음 때문에 무음 종료가 늦어질 수 있다.

Chrome 확장은 MV3의 사용자 동작으로 시작한 tabCapture 스트림을 offscreen document에서 읽는다. AudioWorklet이 48 kHz 모노 PCM을 만들고 서비스 워커가 지정 확장 ID 전용 Native Messaging 호스트와 연결한다. 탭마다 사용자 전용 디렉터리와 FIFO가 하나씩 생긴다. 청취 중인 탭의 오디오 출력을 유지하며, 입력 지연이 한도를 넘으면 연결을 종료한다. 사용자가 선택한 이 구성은 로컬 수신 포트가 필요 없고 최초 호스트 등록과 확장 설치가 필요하다. 확장과 도우미는 이 프로젝트에서 작성했다. [Chrome tabCapture](https://developer.chrome.com/docs/extensions/reference/api/tabCapture) · [Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) · [Chrome 공식 예제](https://github.com/GoogleChrome/chrome-extensions-samples/tree/main/functional-samples/sample.tabcapture-recorder)

macOS UserNotifications는 세션별 경고를 예약하고, 저장이나 전사 성공은 DB 반영 뒤 통지한다. 앱이 백그라운드에 있어도 녹음 도우미와 OS 알림은 동작한다. 정상 종료는 예약 경고를 취소한다. 강제 종료 뒤에는 다음 실행에서 정리하기 전까지 OS에 예약이 남을 수 있다. iPhone 연동은 후속 설계로, 사용자가 연결한 기기에 상태와 공개를 허용한 제목만 전달하는 범위다. [Apple UserNotifications](https://developer.apple.com/documentation/usernotifications)

## 주요 모듈 및 빌드·테스트 요약

- **프런트엔드 (`src/`):** React 19 + TypeScript + Vite 8 + Tailwind CSS v4 (`App.tsx`, `Recording.tsx`, `LectureControls.tsx`, `RecordingPlayer.tsx`, `Result.tsx`, `Setup.tsx`, `Waveform.tsx`, `DisplaySettings.tsx`, `WorkPreferences.tsx`, `index.css`).
- **백엔드 (`src-tauri/src/`):** Tauri 2 + Rust (`main.rs`, `engine.rs`, `capture.rs`, `lecture.rs`, `store.rs`, `models.rs`, `notifications.rs`, `profile.rs`, `tests.rs`). SQLite(`rusqlite` bundled), `hound`, `fs2`, `sha2`.
- **네이티브 도우미 (`native/`):** Swift/Obj-C (`record.swift`, `SystemAudioTap.swift`, `RecordingTracks.swift`, `ChromeTab.swift`, `Lecture.swift`, `decode.m`, `Playback.m`, `Notifications.m`).
- **Chrome 확장 (`chrome-extension/`):** MV3 (`manifest.json`, `background.js`, `offscreen.js`, `pcm.js`, `host.json`).
- **빌드 및 테스트:** 상세 절차와 로컬 SDK 헤더 보완은 [빌드 및 설치 문서](BUILD_AND_RELEASE.md)를 따른다.
