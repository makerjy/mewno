import Foundation

struct LectureOptions: Codable {
  var title: String
  var duration: Double?
  var deadline: Double?
  var silence: Double?
  var channel: String
  var warn: Bool
  var saved: Bool
  var transcribed: Bool
  var errors: Bool
  var reason: String?
}

final class Lecture {
  let start = ContinuousClock.now
  let folder: URL
  var options: LectureOptions
  var heard = false, quiet = 0.0
  var previous: ContinuousClock.Instant?
  var elapsed: Double {
    let value = start.duration(to: .now).components
    return Double(value.seconds) + Double(value.attoseconds) / 1e18
  }
  var remaining: Double? {
    if let duration = options.duration { return duration - elapsed }
    return options.deadline.map { $0 - Date().timeIntervalSince1970 }
  }
  init(_ folder: URL, _ options: LectureOptions) {
    self.folder = folder
    self.options = options
  }
  func persist() throws {
    try JSONEncoder().encode(options).write(to: folder.appendingPathComponent("session.json"), options: .atomic)
  }
  func resetSilence() { heard = false; quiet = 0; previous = nil }
  func sample(connected: Bool, audible: Bool) {
    let now = ContinuousClock.now
    guard connected else { quiet = 0; previous = nil; return }
    defer { previous = now }
    if audible { heard = true; quiet = 0; return }
    guard heard, let previous else { return }
    let step = previous.duration(to: now).components
    if step.seconds == 0 { quiet += Double(step.attoseconds) / 1e18 }
    else { quiet = 0 }
  }
  func stopReason() -> String? {
    if let remaining, remaining <= 0 { return options.duration == nil ? "예약 시각 종료" : "타이머 종료" }
    if let silence = options.silence, heard, quiet >= silence { return "무음 종료" }
    return nil
  }
}
