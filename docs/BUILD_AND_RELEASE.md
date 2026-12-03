# macOS 빌드 및 설치

앱 설치와 초기 설정은 [사용자 가이드](INSTALL.md)를 참고하세요. 배포 번들에는 whisper-cli, mewno-decode, mewno-record, Chrome 확장, 웹 UI, 폰트와 고지가 포함됩니다. 전사 모델은 앱에서 처음 한 번 내려받습니다.

## 개발 빌드

Apple Silicon Mac, 정상 설치된 Xcode Command Line Tools/macOS SDK, CMake, Git, Node 24 이상, npm, Rust/Cargo, Python 3이 필요합니다. Python은 릴리스 고지 수집과 시험 데이터 생성에 사용합니다. 디버그 및 릴리스 빌드에는 서로 호환되는 최신 stable Rust와 잠긴 의존성을 사용합니다.

```sh
npm ci
scripts/engines.sh
npm run tauri -- dev
```

엔진 빌드 스크립트는 whisper.cpp v1.9.5의 커밋 d1be6fde11ac6e0407606b4e42fe72d34add8037을 검사합니다. whisper-cli를 정적 GGML, 내장 Metal 셰이더로 빌드하고 CPU 전용 실행도 허용합니다. 세 실행 파일의 소스 접미사는 aarch64-apple-darwin이며 Tauri가 앱의 Contents/MacOS에 접미사 없이 복사합니다. 디코더는 macOS 시스템 프레임워크만 링크합니다.

```sh
scripts/package.sh
(cd release && shasum -a 256 -c SHA256SUMS)
hdiutil verify release/Mewno-0.3.0-macOS-arm64.dmg
codesign --verify --deep --strict src-tauri/target/release/bundle/macos/Mewno.app
```

기본 서명은 ad-hoc입니다. MEWNO_SIGN_IDENTITY에 사용할 Developer ID를 명시할 수 있습니다. 공증과 stapling은 별도 릴리스 작업입니다. 프로젝트의 최소 버전 설정은 macOS 14이며 실제 시험 OS는 시험 보고서를 따릅니다.

검증 Mac의 SDK에는 CarbonCore/Folders.h가 없었습니다. 이번 빌드는 개발용 .build/sdk-include에 공개 Apple SDK 보관본의 해당 헤더를 두고 CFLAGS와 CXXFLAGS의 include 경로를 지정했습니다. CMake의 기존 캐시에도 같은 C/C++/Objective-C 플래그를 사용했습니다. 이 헤더는 설치본에 포함하지 않습니다. 정상 SDK에서는 추가 경로가 필요 없습니다.

## 시험

```sh
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo test --locked --release --manifest-path src-tauri/Cargo.toml
```

실음성 시험은 별도 실행합니다. 테스트 음원과 FFmpeg 경로를 지정해 파생 녹음을 만들고, src-tauri/models.json의 Base URL에서 받은 파일을 .build/ggml-base.bin에 둡니다. 시험이 크기와 해시를 검사합니다. 디스크에 약 250 MB 이상의 추가 작업 공간이 필요합니다.

```sh
python3 scripts/test-audio.py /path/to/ffmpeg
cargo test --locked --release --manifest-path src-tauri/Cargo.toml real_recordings -- --ignored --nocapture
```

기본 시험은 로컬 패키지의 sidecar를 사용합니다. 설치본 시험은 MEWNO_TEST_BIN=/Applications/Mewno.app/Contents/MacOS로 지정합니다. 네트워크 차단 시험은 컴파일된 Rust 시험 바이너리를 다음 macOS Seatbelt 프로파일 안에서 실행했습니다.

```text
(version 1) (allow default) (deny network-outbound (remote ip "*:*"))
```

### 녹음과 고급 모델 시험

설치한 앱의 바이너리를 시험하려면 다음처럼 실행합니다. 하드웨어 시험은 기본 마이크 또는 시스템 오디오를 짧게 열고 공개 샘플을 재생합니다. 임시 녹음은 시험 종료 시 정리됩니다. 실제 마이크가 듣는 소리는 스피커·헤드폰 설정에 따라 달라집니다. 스피커가 들리는 환경에서 문구까지 검사하려면 `MEWNO_AUDIBLE_SPEAKER=1`을 추가합니다.

```sh
export MEWNO_TEST_BIN="/Applications/Mewno.app/Contents/MacOS"
python3 scripts/test-models.py medium large-v3-turbo large-v3 large-v3-turbo-q5_0
MEWNO_CAPTURE_MODE=mic cargo test --locked --release --manifest-path src-tauri/Cargo.toml hardware_capture -- --ignored --nocapture
```

시스템 소리 시험은 `MEWNO_CAPTURE_MODE=system`을 지정합니다. macOS는 터미널에서 실행한 시험과 응용 프로그램에서 누른 녹음에 서로 다른 권한을 적용할 수 있습니다. 시스템 오디오 녹음 권한을 바꿨다면 해당 실행 주체를 다시 엽니다.

## GitHub Releases

[릴리스 페이지](https://github.com/makerjy/mewno/releases)에서 Apple Silicon용 macOS 설치 이미지와 SHA-256 체크섬을 받을 수 있습니다.

GitHub Actions는 Apple Silicon macOS 러너에서 패키징과 Rust 테스트를 수행하고 설치 이미지와 체크섬을 아티팩트로 보관합니다. 새 버전의 태그에서 워크플로를 수동 실행하면 빌드 성공 후 검토용 릴리스 초안을 만듭니다.


### 녹음 권한과 서명

macOS 14.2 이상의 시스템 소리 모드는 Core Audio의 비공개 범위 프로세스 탭과 임시 합성 장치를 사용합니다. 여기서 비공개 범위는 해당 프로세스에서만 보이는 장치를 뜻합니다. macOS 14.0~14.1은 ScreenCaptureKit 호환 경로를 사용합니다.

개발용 ad-hoc 서명은 빌드마다 코드 해시가 달라질 수 있습니다. 같은 Bundle ID와 설치 경로여도 기존 권한과 새 코드 서명이 일치하지 않으면 macOS가 다시 요청할 수 있습니다. 배포 시 `MEWNO_SIGN_IDENTITY`에 같은 팀의 Developer ID Application 서명 ID를 지정합니다. 권한을 바꾼 뒤에는 응용 프로그램 폴더의 설치본을 완전히 종료하고 다시 엽니다.

[Apple의 Core Audio 탭 사용 문서](https://developer.apple.com/documentation/coreaudio/capturing-system-audio-with-core-audio-taps)

### 강의 녹음 회귀 시험

아래 명령은 임시 폴더에 생성한 음원으로 패키지의 Native Messaging 및 녹음 도우미를 실행합니다. 두 독립 입력, 타이머 변경, 일시정지 중 예약 종료, 무음 종료, 장시간 PCM 저장을 검사합니다. Chrome의 실제 탭 선택과 macOS 알림 배너는 설치본에서 별도로 시험합니다.

```sh
python3 tests/capture/lecture.py /Applications/Mewno.app/Contents/MacOS/mewno-record --long
```
