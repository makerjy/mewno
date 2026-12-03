import AVFoundation
import AppKit
import CoreMedia
import Darwin
import Foundation
import ScreenCaptureKit

// Capture and transport run on one serial queue. Audio never enters stdout.
let audioQueue = DispatchQueue(label: "app.mewno.capture")
func emit(_ value: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: value) else { return }
  FileHandle.standardOutput.write(data + Data([10]))
}
func hostTime() -> Double { CMClockGetTime(CMClockGetHostTimeClock()).seconds }
final class Recorder: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate, SCStreamOutput,
  SCStreamDelegate, @unchecked Sendable
{
  let folder: URL, mode: String, uid: String, source: String, live: Bool
  var mic: Track?, system: Track?, session: AVCaptureSession?, stream: SCStream?
  var began = 0.0, pausedAt: Double?, excluded = 0.0, acceptFrom = 0.0, peak = 0.0
  var suspendOffset: Double?
  var sleptWhileRecording = false
  var inputStalled = false
  var resumedUptime = 0.0
  var activity: NSObjectProtocol?
  var ready = false, finishing = false, chunk = 0
  var stopTap: (() -> Void)?
  var systemAudible = false
  var lecture: Lecture?
  var saving = false
  var micPeak = 0.0, systemPeak = 0.0, meterTicks = 0
  var tick: DispatchSourceTimer?
  init(_ args: [String]) {
    folder = URL(fileURLWithPath: args[3], isDirectory: true)
    mode = args[1]
    uid = args[2]
    source = args.count > 5 ? args[5] : ""
    if let data = try? Data(contentsOf: folder.appendingPathComponent("session.json")),
       let options = try? JSONDecoder().decode(LectureOptions.self, from: data) {
      lecture = Lecture(folder, options)
    }
    live = args.count > 4 && args[4] == "live"
  }
  var tracks: [Track] { [mic, system].compactMap { $0 } }
  var elapsed: Double { max(0, (pausedAt ?? hostTime()) - began - excluded) }
  func setup() async throws {
    var capture: AVCaptureSession?
    var screen: SCStream?
    if mode == "mic" {
      let micStatus = AVCaptureDevice.authorizationStatus(for: .audio)
      var allowed = micStatus == .authorized
      if micStatus == .notDetermined {
        emit(["access": "microphonePending"])
        allowed = await AVCaptureDevice.requestAccess(for: .audio)
      }
      guard allowed else {
        emit(["access": "microphoneDenied"])
        throw failure("시스템 설정 → 개인정보 보호 및 보안 → 마이크에서 녹음을 허용해 주세요.")
      }
      guard
        let device = uid.isEmpty
          ? AVCaptureDevice.default(for: .audio) : AVCaptureDevice(uniqueID: uid)
      else { throw failure("선택한 마이크의 연결을 확인해 주세요.") }
      let s = AVCaptureSession()
      let input = try AVCaptureDeviceInput(device: device)
      let output = AVCaptureAudioDataOutput()
      guard s.canAddInput(input) else { throw failure("마이크를 열 수 없어요.") }
      s.addInput(input)
      output.audioSettings = [
        AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: rate, AVNumberOfChannelsKey: 1,
        AVLinearPCMBitDepthKey: 32, AVLinearPCMIsFloatKey: true,
      ]
      output.setSampleBufferDelegate(self, queue: audioQueue)
      guard s.canAddOutput(output) else { throw failure("마이크 입력을 연결할 수 없어요.") }
      s.addOutput(output)
      NotificationCenter.default.addObserver(forName: AVCaptureDevice.wasDisconnectedNotification, object: device, queue: nil) { [weak self] _ in
        self?.inputFailed("마이크 연결이 끊겼어요.")
      }
      NotificationCenter.default.addObserver(forName: AVCaptureSession.runtimeErrorNotification, object: s, queue: nil) { [weak self] note in
        self?.inputFailed((note.userInfo?[AVCaptureSessionErrorKey] as? NSError)?.localizedDescription ?? "마이크 입력이 중단됐어요.")
      }
      capture = s
    }
    var startTap: (() throws -> Void)?
    if mode == "system" {
      emit(["access": "checking"])
      if #available(macOS 14.2, *) {
        let tap = SystemAudioTap()
        startTap = {
          try tap.start(
            source: self.source,
            receive: { [weak self] buffer, pts in
              guard let self, let track = self.system else { return }
              self.write(buffer, track, pts)
            }, onError: { [weak self] error in self?.finish(error) })
          audioQueue.sync { self.stopTap = { tap.stop() } }
        }
      } else {
        let content: SCShareableContent
        do {
          content = try await SCShareableContent.excludingDesktopWindows(
            false, onScreenWindowsOnly: true)
        } catch {
          let ns = error as NSError
          if ns.domain == SCStreamErrorDomain && ns.code == SCStreamError.Code.userDeclined.rawValue
          {
            throw systemAccessDenied(true)
          }
          throw error
        }
        guard
          let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() })
            ?? content.displays.first
        else { throw failure("사용할 디스플레이가 없어요.") }
        let config = SCStreamConfiguration()
        config.capturesAudio = true
        config.excludesCurrentProcessAudio = true
        config.sampleRate = rate
        config.channelCount = 1
        config.width = 16
        config.height = 16
        config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
        let filter: SCContentFilter
        if source.isEmpty {
          filter = SCContentFilter(display: display, excludingWindows: [])
        } else {
          let apps = content.applications.filter { $0.bundleIdentifier == source }
          guard !apps.isEmpty else { throw failure("선택한 앱을 열고 다시 시작해 주세요.") }
          filter = SCContentFilter(display: display, including: apps, exceptingWindows: [])
        }
        let s = SCStream(filter: filter, configuration: config, delegate: self)
        try s.addStreamOutput(self, type: .audio, sampleHandlerQueue: audioQueue)
        screen = s
      }
    }
    try audioQueue.sync {
      session = capture
      stream = screen
      if capture != nil { mic = try Track(folder.appendingPathComponent("마이크.wav")) }
      if mode != "mic" { system = try Track(folder.appendingPathComponent("시스템 소리.wav")) }
    }
    try startTap?()
    capture?.startRunning()
    try await screen?.startCapture()
    audioQueue.async {
      guard !self.finishing else { return }
      if self.mode != "mic" { emit(["access": "waitingBuffer"]) }
      self.began = hostTime()
      self.acceptFrom = self.began
      self.ready = true
      self.activity = ProcessInfo.processInfo.beginActivity(options: [.idleSystemSleepDisabled], reason: "Mewno 녹음 진행 중")
      self.checkSleep()

      if self.mode == "tab" { self.readTab() }
      self.tick = DispatchSource.makeTimerSource(queue: audioQueue)
      self.tick?.schedule(deadline: .now(), repeating: .milliseconds(65))
      self.tick?.setEventHandler {
        self.checkSleep()
        if self.pausedAt == nil {
          emit(["levels": [self.micPeak, self.systemPeak]])
          self.micPeak = 0
          self.systemPeak = 0
        }
        if let lecture = self.lecture {
          let watched = lecture.options.channel == "mic" ? [self.mic].compactMap { $0 } :
            lecture.options.channel == "system" ? [self.system].compactMap { $0 } : self.tracks
          let connected = !watched.isEmpty && watched.allSatisfy { ProcessInfo.processInfo.systemUptime - $0.lastBuffer < 0.5 }
          lecture.sample(connected: self.pausedAt == nil && connected, audible: watched.contains { $0.rms > 0.0032 })
          // Exclude intentional pauses from the write watchdog. Silent PCM still advances lastBuffer.
          let now = ProcessInfo.processInfo.systemUptime
          let stalled = self.pausedAt == nil && self.tracks.contains {
            $0.samples > 0 && now - max($0.lastBuffer, self.resumedUptime) > 2
          }
          if stalled { self.inputStalled = true }
          if let reason = lecture.stopReason() { self.finish(nil, reason: reason); return }
          if self.meterTicks % 6 == 0 {
            let activeInputs = self.tracks
            let fresh = activeInputs.filter { ProcessInfo.processInfo.systemUptime - $0.lastBuffer < 0.5 }
            let inputState: String
            if self.pausedAt != nil { inputState = "paused" }
            else if stalled { inputState = "stalled" }
            else if fresh.isEmpty { inputState = "connecting" }
            else if fresh.contains(where: { $0.rms > 1 / 32768.0 }) { inputState = "audible" }
            else { inputState = "silent" }
            emit(["inputState": inputState, "elapsed": lecture.elapsed, "remaining": lecture.remaining ?? -1, "quiet": lecture.quiet,
              "connected": connected])
          }
        }
        if self.meterTicks % 6 == 0 { self.report() }
        self.meterTicks += 1
      }
      self.tick?.resume()
    }
  }
  var tabTimer: DispatchSourceTimer?
  private var sourceSnapshot: ChromeTab.Source?
  private func updateSource() {
    guard let current = ChromeTab.source(in: ChromeTab.root.appendingPathComponent(source)),
      current != sourceSnapshot else { return }
    var info: [String: Any] = ["captureId": current.id, "sessionId": folder.lastPathComponent, "name": current.name]
    info["tabId"] = current.tabId
    info["windowId"] = current.windowId
    do {
      try JSONSerialization.data(withJSONObject: info).write(to: folder.appendingPathComponent("source.json"), options: .atomic)
      sourceSnapshot = current
      emit(["chromeSource": info])
    } catch { finish(error) }
  }
  func readTab() {
    guard UUID(uuidString: source) != nil, let track = system else {
      finish(failure("탭 선택을 확인해 주세요."))
      return
    }
    let directory = ChromeTab.root.appendingPathComponent(source)
    guard ChromeTab.source(in: directory) != nil else {
      finish(failure("Chrome에서 탭을 다시 연결해 주세요."))
      return
    }
    updateSource()
    guard !finishing else { return }
    let path = directory.appendingPathComponent("pcm").path
    let fd = open(path, O_RDONLY | O_NONBLOCK | O_NOFOLLOW)
    var info = stat()
    guard fd >= 0, fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFIFO else {
      if fd >= 0 { close(fd) }
      finish(failure("Chrome에서 탭을 다시 연결해 주세요."))
      return
    }
    let timer = DispatchSource.makeTimerSource(queue: audioQueue)
    tabTimer = timer
    timer.setCancelHandler {close(fd)}
    var received = false
    let opened = hostTime()
    let format = AVAudioFormat(standardFormatWithSampleRate:Double(rate),channels:1)!
    var bytes = [Int16](repeating:0,count:8192)
    timer.schedule(deadline:.now(),repeating:.milliseconds(20))
    timer.setEventHandler {
      for _ in 0..<8 {
        let n = bytes.withUnsafeMutableBytes {Darwin.read(fd,$0.baseAddress!, $0.count)}
        if n < 0 && (errno==EAGAIN || errno==EINTR) {return}
        if n < 0 { self.finish(failure("탭 오디오 읽기가 중단됐어요.")); return }
        if n == 0 {
          if received || hostTime()-opened>10 {self.finish(received ? nil : failure("탭 오디오에 연결하지 못했어요."),reason:"탭 연결 종료")}
          return
        }
        received = true
        track.callbackFrames += n / 2
        track.lastCallback = ProcessInfo.processInfo.systemUptime
        if self.pausedAt != nil {continue}
        let frames = n/2
        guard let pcm = AVAudioPCMBuffer(pcmFormat:format,frameCapacity:AVAudioFrameCount(frames)) else {return}
        pcm.frameLength=AVAudioFrameCount(frames)
        for i in 0..<frames { pcm.floatChannelData![0][i]=Float(bytes[i])/32768 }
        do {
          let level = try track.append(pcm,at:track.end)
          self.systemPeak=max(self.systemPeak,level);self.peak=max(self.peak,level)
          if !self.systemAudible && level>1/32768.0 {self.systemAudible=true;emit(["access":"receiving"])}
        } catch {self.finish(error);return}
      }
    }
    timer.resume()
  }
  // ContinuousClock advances during system sleep, unlike the audio host clock.
  func checkSleep() {
    guard let lecture else { return }
    let offset = lecture.elapsed - hostTime()
    defer { suspendOffset = offset }
    guard let previous = suspendOffset, offset - previous > 2, pausedAt == nil else { return }
    sleptWhileRecording = true
    emit(["notice": "Mac이 잠든 동안 오디오 입력이 중단됐어요.", "sleepSeconds": offset - previous])
  }
  func report() {
    guard !finishing else { return }
    if mode == "tab" { updateSource() }
    guard !finishing else { return }
    do {
      for t in tracks { try t.checkpoint() }
      // NSURL may cache volume resource values from an earlier tick.
      let disk = try FileManager.default.attributesOfFileSystem(forPath: folder.path)
      if meterTicks % 150 == 0 {
        let inputs = tracks.map { track -> [String: Any] in
          var info = stat()
          let bytes = fstat(track.file.fileDescriptor, &info) == 0 ? Int64(info.st_size) : -1
          return ["source": track === mic ? "mic" : "system", "framesReceived": track.callbackFrames,
            "framesWritten": track.samples, "timelineFrames": track.end, "fileBytes": bytes,
            "lastCallbackUptime": track.lastCallback ?? -1, "rms": track.rms]
        }
        emit(["health": inputs, "uptime": ProcessInfo.processInfo.systemUptime,
          "elapsed": lecture?.elapsed ?? elapsed, "freeBytes": disk[.systemFreeSize] ?? -1,
          "paused": pausedAt != nil, "pid": getpid(), "sleepGap": sleptWhileRecording])
      }
      let mixBytes = (tracks.map(\.end).max() ?? 0) / 3 * 2
      if let free = disk[.systemFreeSize] as? NSNumber, free.int64Value < Int64(64 * 1024 * 1024 + mixBytes) {
        throw failure("저장 공간이 부족해 녹음을 종료했어요.")
      }
      if live, let end = tracks.map(\.end).min(), end >= (chunk + 1) * rate * 12 {
        let url = folder.appendingPathComponent("preview-\(chunk).wav")
        try render(
          tracks, to: url, from: max(0, chunk * rate * 12 - rate), until: (chunk + 1) * rate * 12)
        emit(["chunk": chunk])
        chunk += 1
      }
      guard tracks.contains(where: { $0.samples > 0 }) else { return }
      emit(["state": pausedAt == nil ? "recording" : "paused", "seconds": Double(tracks.map(\.end).max() ?? 0) / Double(rate), "level": peak])
      peak = 0
    } catch { finish(error) }
  }
  func receive(_ sample: CMSampleBuffer, _ track: Track?, _ stamp: CMTime) {
    guard ready, !finishing, pausedAt == nil, let track else { return }
    let pts = stamp.seconds
    guard pts.isFinite, pts >= acceptFrom, abs(pts - hostTime()) < 10 else { return }
    do {
      guard let desc = sample.formatDescription,
        let format = AVAudioFormat(cmAudioFormatDescription: desc) as AVAudioFormat?,
        let pcm = AVAudioPCMBuffer(
          pcmFormat: format, frameCapacity: AVAudioFrameCount(sample.numSamples))
      else { throw failure("오디오 형식을 읽을 수 없어요.") }
      pcm.frameLength = pcm.frameCapacity
      let status = CMSampleBufferCopyPCMDataIntoAudioBufferList(
        sample, at: 0, frameCount: Int32(pcm.frameLength), into: pcm.mutableAudioBufferList)
      guard status == noErr else { throw failure("오디오 버퍼 읽기 오류 (\(status))") }
      write(pcm, track, pts)
    } catch { finish(error) }
  }
  func write(_ pcm: AVAudioPCMBuffer, _ track: Track, _ pts: Double) {
    track.callbackFrames += Int(pcm.frameLength)
    track.lastCallback = ProcessInfo.processInfo.systemUptime
    guard ready, !finishing, pausedAt == nil, pts.isFinite, pts >= acceptFrom,
      abs(pts - hostTime()) < 10
    else { return }
    if tracks.allSatisfy({ $0.samples == 0 }) {
      began = pts
      acceptFrom = pts
    }
    if let system, track === system && system.samples == 0 {
      emit(["access": "waitingSignal"])
    }
    do {
      let level = try track.append(
        pcm, at: Int(((pts - began - excluded) * Double(rate)).rounded()))
      if track === mic {
        micPeak = max(micPeak, level)
      } else {
        systemPeak = max(systemPeak, level)
        if !systemAudible && level > 1 / 32768.0 {
          systemAudible = true
          emit(["access": "receiving"])
        }
      }
      peak = max(peak, level)
    } catch { finish(error) }
  }
  func captureOutput(
    _ output: AVCaptureOutput, didOutput sample: CMSampleBuffer,
    from connection: AVCaptureConnection
  ) {
    var pts = sample.presentationTimeStamp
    if let clock = session?.synchronizationClock {
      pts = CMSyncConvertTime(pts, from: clock, to: CMClockGetHostTimeClock())
    }
    receive(sample, mic, pts)
  }
  func stream(
    _ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType
  ) {
    if type == .audio { receive(sample, system, sample.presentationTimeStamp) }
  }
  func stream(_ stream: SCStream, didStopWithError error: Error) {
    audioQueue.async { self.finish(error) }
  }
  func control(_ command: String) {
    if let lecture, command.hasPrefix("{"), !finishing {
      do {
        let next = try JSONDecoder().decode(LectureOptions.self, from: Data(command.utf8))
        if next.channel != lecture.options.channel || next.silence != lecture.options.silence { lecture.resetSilence() }
        lecture.options = next
        try lecture.persist()
        emit(["lecture": nextDictionary(lecture)])
      } catch { emit(["notice": error.localizedDescription]) }
      return
    }
    if command == "continue" { lecture?.quiet = 0; return }
    if command == "stop" {
      finish(nil)
      return
    }
    guard ready, !finishing else { return }
    if command == "pause", pausedAt == nil { pausedAt = hostTime() }
    if command == "resume", let p = pausedAt {
      acceptFrom = hostTime()
      resumedUptime = ProcessInfo.processInfo.systemUptime
      excluded += acceptFrom - p
      pausedAt = nil
    }
    report()
  }
  func nextDictionary(_ lecture: Lecture) -> [String: Any] {
    (try? JSONSerialization.jsonObject(with: JSONEncoder().encode(lecture.options)) as? [String: Any]) ?? [:]
  }
  func finish(_ error: Error?, reason: String = "직접 종료") {
    guard !finishing else { return }
    checkSleep()
    finishing = true
    lecture?.options.reason = error == nil ? reason : "입력 오류"
    do { try lecture?.persist() } catch { emit(["notice": error.localizedDescription]) }
    tick?.cancel()
    tabTimer?.cancel()
    emit(["state": "finishing"])
    let capture = session
    let screen = stream
    let stopAudio = stopTap
    // A pending OS consent dialog can stall HAL teardown. At this point writes
    // are disabled; finalize on our serial queue even if the device does not reply.
    audioQueue.asyncAfter(deadline: .now() + 2) { self.save(error) }
    Task.detached {
      // Stop the devices before rendering a potentially multi-hour session.
      if let capture, capture.isRunning { self.stopMicrophone(capture) }
      stopAudio?()
      try? await screen?.stopCapture()
      audioQueue.async { self.save(error) }
    }
  }
  private func inputFailed(_ message: String) {
    audioQueue.async { self.finish(failure(message)) }
  }
  private func stopMicrophone(_ capture: AVCaptureSession) { capture.stopRunning() }
  private func save(_ error: Error?) {
    guard !saving else { return }
    saving = true
    do {
      let recorded = tracks.filter { $0.samples > 0 }
      guard !recorded.isEmpty else {
        throw error ?? failure("입력된 오디오가 없어요. 장치와 재생 중인 소리를 확인해 주세요.")
      }
      for t in recorded { try t.checkpoint(); try t.file.synchronize() }
      if error != nil || recorded.count < tracks.count {
        lecture?.options.reason = "부분 저장 · " + (error?.localizedDescription ?? "일부 입력 없음")
        try lecture?.persist()
      } else if sleptWhileRecording || inputStalled {
        lecture?.options.reason = "부분 저장 · " + (lecture?.options.reason ?? "종료") +
          (sleptWhileRecording ? " · Mac 잠자기 중 입력 중단" : " · 오디오 입력 중단")
        try lecture?.persist()
      } else if system != nil && !systemAudible {
        lecture?.options.reason = (lecture?.options.reason ?? "종료") + " · 시스템 소리 미검출"
        try lecture?.persist()
      }
      let formatter = DateFormatter()
      formatter.dateFormat = "yyyy-MM-dd HH.mm.ss"
      let name = lecture == nil ? "녹음 " + formatter.string(from: Date()) + ".wav" : "mix.wav"
      let partial = folder.appendingPathComponent(name + ".partial")
      try render(recorded, to: partial)
      try FileManager.default.moveItem(at: partial, to: folder.appendingPathComponent(name))
      emit(["file": name])
      exit(0)
    } catch {
      let ns = error as NSError
      if ns.domain == "Mewno.SystemAudioPermission"
        || (ns.domain == SCStreamErrorDomain && ns.code == SCStreamError.Code.userDeclined.rawValue)
      {
        emit(["access": "denied"])
      }
      emit(["error": error.localizedDescription])
      exit(1)
    }
  }
}
@main
struct RecordCLI {
  // Keep the descriptor until process exit. A relaunch may overlap an orphan helper's final flush.
  static func lockFolder(_ path: String) throws {
    let fd = open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
    guard fd >= 0 else { throw failure("녹음 폴더를 열지 못했어요.") }
    guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
      close(fd)
      throw failure("이 녹음의 저장 작업이 진행 중이에요.")
    }
  }
  static func main() {
    let args = CommandLine.arguments
    if args.count==3, args[1]=="recover" {
      do {
        try lockFolder(args[2])
        let dir=URL(fileURLWithPath:args[2],isDirectory:true)
        let tracks = ["마이크.wav","시스템 소리.wav"].compactMap { name -> Track? in
          let url=dir.appendingPathComponent(name)
          return try? Track(recovering: url)
        }
        let scratch=dir.appendingPathComponent(UUID().uuidString+".partial")
        defer {try? FileManager.default.removeItem(at:scratch)}
        try render(tracks,to:scratch)
        let mix = dir.appendingPathComponent("mix.wav")
        if FileManager.default.fileExists(atPath: mix.path) {
          // The caller validated this unregistered mix as damaged. Retain its bytes first.
          try FileManager.default.linkItem(at: mix, to: dir.appendingPathComponent("damaged-" + UUID().uuidString + ".wav"))
          guard rename(scratch.path, mix.path) == 0 else { throw failure("복구본 저장 실패") }
        } else {
          try FileManager.default.moveItem(at: scratch, to: mix)
        }
        exit(0)
      }catch{exit(1)}
    }
    if args.dropFirst().first?.hasPrefix("chrome-extension://") == true {
      guard args[1] == ChromeTab.origin else { exit(1) }
      do {try ChromeTab.host();exit(0)} catch {exit(1)}
    }
    if args.dropFirst().first == "list", args.last == "tab" {
      emit(["apps":ChromeTab.available(),"devices":[],"backend":"tab","microphoneAccess":""]);exit(0)
    }
    if args.count >= 2 && args[1] == "list" {
      let devices =
        args.last == "system"
        ? []
        : AVCaptureDevice.DiscoverySession(
          deviceTypes: [.microphone, .external], mediaType: .audio, position: .unspecified
        ).devices
      var apps = [String: String]()
      if args.last != "mic" {
        for app in NSWorkspace.shared.runningApplications where app.activationPolicy == .regular {
          if let id = app.bundleIdentifier, let name = app.localizedName { apps[id] = name }
        }
      }
      emit([
        "backend": {
          if #available(macOS 14.2, *) { return "tap" }
          return "screen"
        }(),
        "microphoneAccess": {
          switch AVCaptureDevice.authorizationStatus(for: .audio) {
          case .authorized: return "allowed"
          case .notDetermined: return "undetermined"
          default: return "denied"
          }
        }(),
        "devices": devices.map { ["id": $0.uniqueID, "name": $0.localizedName] },
        "apps": apps.sorted { $0.value < $1.value }.map { ["id": $0.key, "name": $0.value] },
      ])
      exit(0)
    }
    guard args.count >= 4, ["mic", "system", "tab"].contains(args[1]) else { exit(2) }
    do { try lockFolder(args[3]) } catch { emit(["error": error.localizedDescription]); exit(1) }
    let recorder = Recorder(args)
    DispatchQueue.global().async {
      while let line = readLine() { audioQueue.async { recorder.control(line) } }
      audioQueue.async { recorder.control("stop") }
    }
    Task {
      do { try await recorder.setup() } catch { audioQueue.async { recorder.finish(error) } }
    }
    dispatchMain()

  }
}
