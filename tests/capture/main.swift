// Exercise the exact track writer and mixer with public speech and two host-clock offsets.
import AVFoundation
import Foundation

let source = try AVAudioFile(forReading: URL(fileURLWithPath: CommandLine.arguments[1]))
let dir = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
let frames = AVAudioFrameCount(source.length)
let input = AVAudioPCMBuffer(pcmFormat: source.processingFormat, frameCapacity: frames)!
try source.read(into: input)
precondition(input.format.sampleRate == 16000)
let format = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 1)!
let block = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4800)!
let mic = try Track(dir.appendingPathComponent("mic.wav"))
let system = try Track(dir.appendingPathComponent("system.wav"))
for start in stride(from: 0, to: Int(frames) * 3, by: 4800) {
  let n = min(4800, Int(frames) * 3 - start)
  block.frameLength = UInt32(n)
  for i in 0..<n { block.floatChannelData![0][i] = input.floatChannelData![0][(start + i) / 3] }
  _ = try mic.append(block, at: start)
  _ = try system.append(block, at: start + 2400)
}
try mic.checkpoint()
try system.checkpoint()
precondition(system.end - mic.end == 2400)
try render([mic, system], to: dir.appendingPathComponent("mix.wav"))
try render([mic, system], to: dir.appendingPathComponent("preview.wav"), until: rate * 12)
precondition(tryLength(dir.appendingPathComponent("preview.wav")) == 192000)
func tryLength(_ path: URL) -> AVAudioFramePosition { try! AVAudioFile(forReading: path).length }
