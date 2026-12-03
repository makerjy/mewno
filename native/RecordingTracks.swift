import AVFoundation
import Foundation

func failure(_ message: String) -> NSError {
  NSError(domain: "Mewno", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
}
let rate = 48000
func waveHeader(_ frames: Int, rate: Int) -> Data {
  var data = Data()
  func tag(_ s: String) { data.append(contentsOf: s.utf8) }
  func u32(_ n: Int) {
    var v = UInt32(n).littleEndian
    withUnsafeBytes(of: &v) { data.append(contentsOf: $0) }
  }
  func u16(_ n: Int) {
    var v = UInt16(n).littleEndian
    withUnsafeBytes(of: &v) { data.append(contentsOf: $0) }
  }
  tag("RIFF")
  u32(36 + frames * 2)
  tag("WAVE")
  tag("fmt ")
  u32(16)
  u16(1)
  u16(1)
  u32(rate)
  u32(rate * 2)
  u16(2)
  u16(16)
  tag("data")
  u32(frames * 2)
  return data
}
final class Track {
  let file: FileHandle
  var end = 0
  var lastBuffer = -Double.infinity, rms = 0.0
  var callbackFrames = 0
  var lastCallback: Double?
  var samples = 0
  init(_ url: URL) throws {
    try waveHeader(0, rate: rate).write(to: url, options: .withoutOverwriting)
    file = try FileHandle(forUpdating: url)
  }
  init(recovering url: URL) throws {
    file = try FileHandle(forReadingFrom: url)
    let size = try file.seekToEnd()
    guard size >= 46, size <= UInt64(UInt32.max) else {throw failure("복구할 PCM 트랙 형식을 확인해 주세요.")}
    try file.seek(toOffset:0)
    let header = try file.read(upToCount:44)
    guard let header, header.count == 44, header[0..<4] == Data("RIFF".utf8),
      header[8..<40] == waveHeader(0,rate:rate)[8..<40] else {throw failure("PCM 헤더를 확인해 주세요.")}
    end = Int((size-44)/2); samples=end
  }
  func append(_ buffer: AVAudioPCMBuffer, at start: Int) throws -> Double {
    guard let floats = buffer.floatChannelData, buffer.format.sampleRate == Double(rate) else {
      throw failure("입력 장치에서 48 kHz PCM을 받을 수 없어요.")
    }
    let skip = max(0, end - start)
    let count = Int(buffer.frameLength)
    guard skip < count else { return 0 }
    var pcm = [Int16]()
    pcm.reserveCapacity(count - skip)
    var energy = 0.0
    var peak: Float = 0
    let channels = Int(buffer.format.channelCount)
    for i in skip..<count {
      var v: Float = 0
      for c in 0..<channels {
        v += buffer.format.isInterleaved ? floats[0][i * channels + c] : floats[c][i]
      }
      v = max(-1, min(1, v / Float(channels)))
      energy += Double(v * v)
      peak = max(peak, abs(v))
      pcm.append(Int16(v * 32767))
    }
    let next = start + count
    guard next < (Int(UInt32.max) - 36) / 2 else { throw failure("WAV 파일의 최대 길이에 도달했어요.") }
    try file.seek(toOffset: UInt64(44 + (start + skip) * 2))
    try file.write(contentsOf: pcm.withUnsafeBytes { Data($0) })
    end = next
    lastBuffer = ProcessInfo.processInfo.systemUptime
    rms = sqrt(energy / Double(pcm.count))
    samples += pcm.count
    return Double(peak)
  }
  func checkpoint() throws {
    try file.seek(toOffset: 0)
    try file.write(contentsOf: waveHeader(end, rate: rate))
  }
}
// Read fixed-sized blocks so even multi-hour sessions use bounded memory.
func render(_ tracks: [Track], to url: URL, from first: Int = 0, until limit: Int? = nil) throws {
  let end = limit ?? tracks.map(\.end).max() ?? 0
  guard end > first, tracks.allSatisfy({ $0.samples > 0 }) else {
    throw failure("입력된 오디오가 없어요. 장치와 재생 중인 소리를 확인해 주세요.")
  }
  try waveHeader((end - first) / 3, rate: 16000).write(to: url, options: .withoutOverwriting)
  let output = try FileHandle(forWritingTo: url)
  defer { try? output.close() }
  try output.seekToEnd()
  for start in stride(from: first, to: end, by: rate) {
    try autoreleasepool {
    let count = min(rate, end - start)
    var sums = [Int](repeating: 0, count: count)
    for track in tracks where track.end > start {
      try track.file.seek(toOffset: UInt64(44 + start * 2))
      let data = try track.file.read(upToCount: min(count, track.end - start) * 2) ?? Data()
      guard data.count == min(count, track.end - start) * 2 else { throw failure("저장된 트랙의 일부를 읽지 못했어요.") }
      data.withUnsafeBytes { raw in
        for i in 0..<(raw.count / 2) {
          sums[i] += Int(raw.loadUnaligned(fromByteOffset: i * 2, as: Int16.self))
        }
      }
    }
    var mono = [Int16]()
    for i in 0..<(count / 3) {
      mono.append(
        Int16(clamping: (sums[i * 3] + sums[i * 3 + 1] + sums[i * 3 + 2]) / (3 * tracks.count)))
    }
    try output.write(contentsOf: mono.withUnsafeBytes { Data($0) })
    }
  }
  try output.synchronize()
}
