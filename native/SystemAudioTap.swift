import AVFoundation
import CoreAudio
import Foundation

/// HAL supplies no public three-state TCC query for process taps. Request on Start,
/// surface explicit denials, and confirm delivery separately from silence.
func systemAccessDenied(_ legacy: Bool) -> NSError {
  let pane = legacy ? "화면 및 시스템 오디오 녹음" : "시스템 오디오 녹음만"
  return NSError(
    domain: "Mewno.SystemAudioPermission", code: 1,
    userInfo: [
      NSLocalizedDescriptionKey:
        "시스템 설정 → 개인정보 보호 및 보안 → \(pane)에서 응용 프로그램 폴더의 Mewno를 허용해 주세요. 권한을 바꾼 뒤 Mewno를 완전히 종료하고 다시 열어 주세요."
    ])
}

@available(macOS 14.2, *)
final class SystemAudioTap {
  private var tap = AudioObjectID(kAudioObjectUnknown)
  private var device = AudioObjectID(kAudioObjectUnknown)
  private var proc: AudioDeviceIOProcID?
  private let ioQueue = DispatchQueue(label: "app.mewno.system-audio.io")
  private let slots = DispatchSemaphore(value: 32)

  private func check(_ status: OSStatus, _ operation: String) throws {
    guard status != noErr else { return }
    // Core Audio exposes kAudioDevicePermissionsError for exclusive device access,
    // which is a device-busy condition, not a TCC denial.
    if status == OSStatus(kAudioUnitErr_Unauthorized) || status == OSStatus(0x7065_726d) {
      throw systemAccessDenied(false)
    }
    throw failure("\(operation)에 실패했어요 (Core Audio \(status)). 출력 장치와 재생 중인 앱을 확인해 주세요.")
  }

  private func description(for source: String) throws -> CATapDescription {
    if source.isEmpty { return CATapDescription(monoGlobalTapButExcludeProcesses: []) }
    // Chromium outputs audio through its bundled utility process, shared by windows.
    let chromeBundles = ["com.google.Chrome", "com.google.Chrome.beta", "com.google.Chrome.dev",
                         "com.google.Chrome.canary", "com.google.chrome.for.testing"]
    let bundleIDs = chromeBundles.contains(source) ? [source, source + ".helper"] : [source]
    if #available(macOS 26, *) {
      let d = CATapDescription(monoMixdownOfProcesses: [])
      d.bundleIDs = bundleIDs
      d.isProcessRestoreEnabled = true
      return d
    }
    var address = AudioObjectPropertyAddress(
      mSelector: kAudioHardwarePropertyProcessObjectList,
      mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var size: UInt32 = 0
    let system = AudioObjectID(kAudioObjectSystemObject)
    try check(AudioObjectGetPropertyDataSize(system, &address, 0, nil, &size), "오디오 앱 조회")
    var objects = [AudioObjectID](
      repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.stride)
    try objects.withUnsafeMutableBytes { bytes in
      if let base = bytes.baseAddress {
        try check(AudioObjectGetPropertyData(system, &address, 0, nil, &size, base), "오디오 앱 조회")
      }
    }
    address.mSelector = kAudioProcessPropertyBundleID
    let matches = objects.filter { id in
      var bundle: Unmanaged<CFString>?
      var length = UInt32(MemoryLayout.size(ofValue: bundle))
      guard AudioObjectGetPropertyData(id, &address, 0, nil, &length, &bundle) == noErr else {
        return false
      }
      guard let bundle else { return false }
      return bundleIDs.contains(bundle.takeRetainedValue() as String)
    }
    guard !matches.isEmpty else { throw failure("선택한 앱에서 소리를 먼저 재생한 뒤 다시 시작해 주세요.") }
    return CATapDescription(monoMixdownOfProcesses: matches)
  }

  func start(
    source: String, receive: @escaping (AVAudioPCMBuffer, Double) -> Void,
    onError: @escaping (Error) -> Void
  ) throws {
    do {
      let d = try description(for: source)
      d.name = "Mewno 시스템 소리"
      d.isPrivate = true
      d.muteBehavior = .unmuted
      try check(AudioHardwareCreateProcessTap(d, &tap), "시스템 오디오 연결")
      let spec: [String: Any] = [
        kAudioAggregateDeviceUIDKey: UUID().uuidString, kAudioAggregateDeviceNameKey: "Mewno 녹음",
        kAudioAggregateDeviceIsPrivateKey: true, kAudioAggregateDeviceTapAutoStartKey: true,
        kAudioAggregateDeviceTapListKey: [
          [
            kAudioSubTapUIDKey: d.uuid.uuidString,
            kAudioSubTapDriftCompensationKey: true,
          ]
        ],
      ]
      try check(AudioHardwareCreateAggregateDevice(spec as CFDictionary, &device), "녹음 장치 생성")
      var formatAddress = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyStreamFormat,
        mScope: kAudioObjectPropertyScopeInput, mElement: kAudioObjectPropertyElementMain)
      var asbd = AudioStreamBasicDescription()
      var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
      try check(
        AudioObjectGetPropertyData(device, &formatAddress, 0, nil, &size, &asbd), "입력 형식 조회")
      guard let input = AVAudioFormat(streamDescription: &asbd),
        input.streamDescription.pointee.mBytesPerFrame > 0,
        let output = AVAudioFormat(standardFormatWithSampleRate: Double(rate), channels: 1),
        let converter = AVAudioConverter(from: input, to: output)
      else { throw failure("시스템 오디오 형식을 변환할 수 없어요.") }
      converter.primeMethod = .none
      let slots = self.slots
      try check(
        AudioDeviceCreateIOProcIDWithBlock(&proc, device, ioQueue) { _, list, timestamp, _, _ in
          guard list.pointee.mNumberBuffers > 0 else { return }
          let buffers = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: list))
          let frames = buffers[0].mDataByteSize / input.streamDescription.pointee.mBytesPerFrame
          guard frames > 0, slots.wait(timeout: .now()) == .success else { return }
          guard let copy = AVAudioPCMBuffer(pcmFormat: input, frameCapacity: frames) else {
            slots.signal()
            return
          }
          copy.frameLength = frames
          let dest = UnsafeMutableAudioBufferListPointer(copy.mutableAudioBufferList)
          guard dest.count == buffers.count else {
            slots.signal()
            return
          }
          for i in buffers.indices {
            guard let from = buffers[i].mData, let to = dest[i].mData,
              dest[i].mDataByteSize == buffers[i].mDataByteSize
            else {
              slots.signal()
              return
            }
            memcpy(to, from, Int(buffers[i].mDataByteSize))
          }
          let pts = AVAudioTime.seconds(forHostTime: timestamp.pointee.mHostTime)
          audioQueue.async {
            defer { slots.signal() }
            let cap =
              AVAudioFrameCount(ceil(Double(frames) * output.sampleRate / input.sampleRate)) + 32
            guard let pcm = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: cap) else { return }
            var supplied = false
            var error: NSError?
            let converted = converter.convert(to: pcm, error: &error) { _, status in
              if supplied {
                status.pointee = .noDataNow
                return nil
              }
              supplied = true
              status.pointee = .haveData
              return copy
            }
            if converted == .error {
              onError(error ?? failure("시스템 소리 변환 오류"))
              return
            }
            if pcm.frameLength > 0 { receive(pcm, pts) }
          }
        }, "시스템 오디오 입력 준비")
      try check(AudioDeviceStart(device, proc), "시스템 오디오 녹음 시작")
    } catch {
      stop()
      throw error
    }
  }
  func stop() {
    if let proc {
      AudioDeviceStop(device, proc)
      AudioDeviceDestroyIOProcID(device, proc)
      self.proc = nil
    }
    if device != kAudioObjectUnknown {
      AudioHardwareDestroyAggregateDevice(device)
      device = kAudioObjectUnknown
    }
    if tap != kAudioObjectUnknown {
      AudioHardwareDestroyProcessTap(tap)
      tap = kAudioObjectUnknown
    }
  }
}
