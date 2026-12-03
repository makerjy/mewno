import AVFoundation
import Darwin
import Foundation

enum ChromeTab {
  static let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("app.mewno.desktop/tab-inputs", isDirectory: true)
  static let origin = "chrome-extension://bbjnlnpdccakndaogcmfgkjfjgdnmlbn/"
  struct Source: Codable, Equatable {
    let id: String
    let name: String
    let windowId: Int?
    let tabId: Int?
  }
  static func source(in dir: URL) -> Source? {
    guard UUID(uuidString: dir.lastPathComponent) != nil,
      let data = try? Data(contentsOf: dir.appendingPathComponent("info.json")),
      let info = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let title = info["title"] as? String, let pid = info["pid"] as? Int32, pid > 0,
      kill(pid, 0) == 0 else { return nil }
    return Source(id: dir.lastPathComponent, name: title, windowId: info["windowId"] as? Int, tabId: info["tabId"] as? Int)
  }
  static func available() -> [[String: Any]] {
    let dirs = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
    return dirs.compactMap { dir in
      guard let src = source(in: dir) else { return nil }
      var item: [String: Any] = ["id": src.id, "name": src.name]
      item["windowId"] = src.windowId
      item["tabId"] = src.tabId
      return item
    }
  }
  static func message() throws -> [String: Any]? {
    func readExact(_ count: Int) throws -> Data? {
      var result = Data()
      while result.count < count {
        guard let part = try FileHandle.standardInput.read(upToCount: count-result.count), !part.isEmpty else {
          if result.isEmpty { return nil }; throw failure("Chrome 메시지 연결 중단")
        }
        result.append(part)
      }
      return result
    }
    guard let header = try readExact(4) else { return nil }
    let length = Int(header.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) })
    guard length > 0, length <= 65536, let data = try readExact(length),
      let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw failure("Chrome 메시지 오류") }
    return object
  }
  static func reply(_ value: [String: Any]) throws {
    let data = try JSONSerialization.data(withJSONObject: value)
    var size = UInt32(data.count).littleEndian
    try FileHandle.standardOutput.write(contentsOf: withUnsafeBytes(of: &size){Data($0)} + data)
  }
  static func host() throws {
    signal(SIGPIPE,SIG_IGN)
    guard let hello = try message() else { throw failure("탭 연결 정보가 없어요.") }
    let dir = root.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    defer {try? FileManager.default.removeItem(at: dir)}
    let pipe = dir.appendingPathComponent("pcm").path
    guard mkfifo(pipe, 0o600)==0 else {throw failure("PCM 채널 생성 실패")}
    let tabId = hello["tabId"] as? Int
    func publish(_ info: [String: Any]) throws {
      guard let title = info["title"] as? String else { throw failure("탭 제목이 없어요.") }
      var record: [String: Any] = ["title": String(title.prefix(160)), "pid": getpid()]
      if let tabId {
        guard tabId >= 0, info["tabId"] as? Int == tabId,
          let window = info["windowId"] as? Int, window >= 0 else { throw failure("탭 식별 정보가 바뀌었어요.") }
        record["windowId"] = window
        record["tabId"] = tabId
      }
      try JSONSerialization.data(withJSONObject: record).write(to: dir.appendingPathComponent("info.json"), options: .atomic)
    }
    try publish(hello)
    if tabId != nil { try reply(["protocol": 2]) }
    var fd:Int32 = -1
    defer {if fd >= 0 {close(fd)}}
    while try autoreleasepool(invoking: { () throws -> Bool in
      guard let msg = try message() else {return false}
      if let source = msg["source"] as? [String: Any], tabId != nil {
        try publish(source)
        return true
      }
      guard let encoded = msg["pcm"] as? String, let pcm = Data(base64Encoded:encoded), !pcm.isEmpty, pcm.count <= 8192, pcm.count.isMultiple(of: 2) else {throw failure("PCM 프레임 오류")}
      if fd < 0 { fd = open(pipe, O_WRONLY | O_NONBLOCK) }
      if fd >= 0 {
        let success = pcm.withUnsafeBytes { ptr -> Bool in
          var offset=0
          while offset<ptr.count {
            let n=Darwin.write(fd,ptr.baseAddress!.advanced(by:offset),ptr.count-offset)
            if n < 0 && errno == EINTR {continue}
            if n < 0 && errno == EAGAIN {
              var writable = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
              if poll(&writable, 1, 1500) > 0 && writable.revents & Int16(POLLOUT) != 0 { continue }
              return false
            }
            if n <= 0 { return false }
            offset += n
          }
          return true
        }
        if !success {try reply(["stop":true]);return false}
      }
      try reply(["ack":true])
      return true
    }) {}
  }
}
