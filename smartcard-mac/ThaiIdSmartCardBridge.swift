import CryptoTokenKit
import Darwin
import Foundation

// =============================================================================
// Namphong Hospital macOS Smart Card Bridge (NHSO Port 8189 Compatible)
// - Reads Thai National ID Smart Card (MOI Applet) locally via Apple CryptoTokenKit
//   with automatic PCSC.framework fallback for third-party PC/SC USB readers
// - Listens strictly on loopback (127.0.0.1:8189 & [::1]:8189)
// - Keeps RunLoop.main alive for live USB Smart Card Reader hot-plug detection
// - 100% local in-machine processing, NEVER logs or transmits PII externally
// =============================================================================

struct ThaiIdCardData {
  let pid: String
  let titleName: String
  let fname: String
  let lname: String
  let fullName: String
  let enFullName: String
  let birthDate: String  // YYYYMMDD (BE)
  let sex: String        // "1" = male, "2" = female
  let gender: String
  let readerName: String
}

enum SmartCardReadError: Error {
  case noSlotManager
  case noReader
  case noCard(readers: [String])
  case sessionFailed(String)
  case apduFailed(String)

  var httpStatus: Int {
    switch self {
    case .noReader, .noCard: return 404
    default: return 500
    }
  }

  var errorCode: String {
    switch self {
    case .noSlotManager: return "NO_SLOT_MANAGER"
    case .noReader: return "NO_READER"
    case .noCard: return "NO_CARD"
    case .sessionFailed: return "SESSION_FAILED"
    case .apduFailed: return "APDU_FAILED"
    }
  }

  var thaiMessage: String {
    switch self {
    case .noSlotManager:
      return "ไม่สามารถเริ่มระบบอ่านสมาร์ทการ์ดของ macOS (CryptoTokenKit) ได้"
    case .noReader:
      return "ยังไม่พบเครื่องอ่านบัตรประชาชน USB กรุณาเสียบเครื่องอ่านบัตรเข้าพอร์ต USB ของเครื่อง Mac แล้วลองอีกครั้ง"
    case .noCard(let readers):
      let rName = readers.first ?? "USB Smart Card Reader"
      return "พบเครื่องอ่านบัตร (\(rName)) แล้ว แต่ยังตรวจไม่พบบัตรประชาชน — กรุณาเสียบบัตรให้สุดและหันด้านชิปทองให้ถูกด้าน (ลองพลิกด้านชิป) แล้วกดอ่านอีกครั้ง"
    case .sessionFailed(let msg):
      return "เชื่อมต่อชิปบัตรไม่สำเร็จ (\(msg)) กรุณาถอดและเสียบบัตรประชาชนใหม่อีกครั้ง"
    case .apduFailed(let msg):
      return "อ่านข้อมูลจากชิปบัตรประชาชนไม่สำเร็จ (\(msg)) กรุณาตรวจสอบว่าเสียบบัตรประชาชนไทยถูกด้านและชิปสะอาด"
    }
  }
}

// ---- Exact TIS-620 (ISO-8859-11 / Windows-874) -> UTF-8 Decoder ----
func decodeTis620(_ bytes: [UInt8]) -> String {
  var scalars = String.UnicodeScalarView()
  scalars.reserveCapacity(bytes.count)
  for b in bytes {
    if b == 0x00 { continue }
    if b < 0x80 {
      scalars.append(UnicodeScalar(UInt32(b))!)
    } else if b >= 0xA1 && b <= 0xDA {
      scalars.append(UnicodeScalar(UInt32(b) - 0xA0 + 0x0E00)!)
    } else if b >= 0xDF && b <= 0xFB {
      scalars.append(UnicodeScalar(UInt32(b) - 0xA0 + 0x0E00)!)
    } else if b == 0xA0 {
      scalars.append(UnicodeScalar(0x20)!)
    }
  }
  return String(scalars)
}

func parseHashNameField(_ raw: String) -> (prefix: String, first: String, last: String, full: String) {
  let parts = raw.split(separator: "#", omittingEmptySubsequences: false).map {
    String($0).trimmingCharacters(in: .whitespacesAndNewlines)
  }
  let prefix = parts.count > 0 ? parts[0] : ""
  let first = parts.count > 1 ? parts[1] : ""
  // Standard Thai ID card layout: Prefix#FirstName#MiddleName#LastName
  let last = parts.count > 3 ? parts[3] : (parts.count > 2 ? parts[2] : "")
  let full = "\(prefix)\(first) \(last)".trimmingCharacters(in: .whitespaces)
  return (prefix, first, last, full)
}

func parseThaiIdRawFields(
  cidBytes: [UInt8],
  thNameBytes: [UInt8],
  enNameBytes: [UInt8],
  dobSexBytes: [UInt8],
  readerName: String
) -> ThaiIdCardData {
  let pid = decodeTis620(cidBytes).filter { $0.isNumber }
  let th = parseHashNameField(decodeTis620(thNameBytes))
  let en = parseHashNameField(decodeTis620(enNameBytes))
  let dobSex = decodeTis620(dobSexBytes).trimmingCharacters(in: .whitespacesAndNewlines)
  let birthDate = String(dobSex.prefix(8)).filter { $0.isNumber }
  let sex = dobSex.count >= 9 ? String(dobSex[dobSex.index(dobSex.startIndex, offsetBy: 8)]) : ""
  let gender = sex == "1" ? "ชาย" : (sex == "2" ? "หญิง" : "")
  return ThaiIdCardData(
    pid: pid,
    titleName: th.prefix,
    fname: th.first,
    lname: th.last,
    fullName: th.full,
    enFullName: en.full,
    birthDate: birthDate,
    sex: sex,
    gender: gender,
    readerName: readerName
  )
}

// ---- Dynamic PCSC.framework Fallback (handles third-party PC/SC drivers too) ----
final class PcscFallback {
  private struct SCardIoRequest {
    var dwProtocol: UInt32
    var cbPciLength: UInt32
  }

  private typealias FnEstablish = @convention(c) (UInt32, UnsafeRawPointer?, UnsafeRawPointer?, UnsafeMutablePointer<Int32>?) -> Int32
  private typealias FnRelease = @convention(c) (Int32) -> Int32
  private typealias FnListReaders = @convention(c) (Int32, UnsafePointer<CChar>?, UnsafeMutablePointer<CChar>?, UnsafeMutablePointer<UInt32>?) -> Int32
  private typealias FnConnect = @convention(c) (Int32, UnsafePointer<CChar>?, UInt32, UInt32, UnsafeMutablePointer<Int32>?, UnsafeMutablePointer<UInt32>?) -> Int32
  private typealias FnDisconnect = @convention(c) (Int32, UInt32) -> Int32
  private typealias FnTransmit = @convention(c) (Int32, UnsafeRawPointer?, UnsafePointer<UInt8>?, UInt32, UnsafeMutableRawPointer?, UnsafeMutablePointer<UInt8>?, UnsafeMutablePointer<UInt32>?) -> Int32

  private let handle: UnsafeMutableRawPointer?
  private let fnEstablish: FnEstablish?
  private let fnRelease: FnRelease?
  private let fnListReaders: FnListReaders?
  private let fnConnect: FnConnect?
  private let fnDisconnect: FnDisconnect?
  private let fnTransmit: FnTransmit?

  init() {
    let h = dlopen("/System/Library/Frameworks/PCSC.framework/PCSC", RTLD_LAZY)
    self.handle = h
    func sym<T>(_ name: String, as type: T.Type) -> T? {
      guard let h = h, let p = dlsym(h, name) else { return nil }
      return unsafeBitCast(p, to: T.self)
    }
    self.fnEstablish = sym("SCardEstablishContext", as: FnEstablish.self)
    self.fnRelease = sym("SCardReleaseContext", as: FnRelease.self)
    self.fnListReaders = sym("SCardListReaders", as: FnListReaders.self)
    self.fnConnect = sym("SCardConnect", as: FnConnect.self)
    self.fnDisconnect = sym("SCardDisconnect", as: FnDisconnect.self)
    self.fnTransmit = sym("SCardTransmit", as: FnTransmit.self)
  }

  func listReaders() -> [String] {
    guard let establish = fnEstablish, let release = fnRelease, let list = fnListReaders else { return [] }
    var ctx: Int32 = 0
    // SCARD_SCOPE_SYSTEM = 2
    guard establish(2, nil, nil, &ctx) == 0 else { return [] }
    defer { _ = release(ctx) }

    var len: UInt32 = 0
    guard list(ctx, nil, nil, &len) == 0, len > 1 else { return [] }
    var buf = [CChar](repeating: 0, count: Int(len))
    guard list(ctx, nil, &buf, &len) == 0 else { return [] }

    var readers: [String] = []
    var start = 0
    for i in 0..<Int(len) {
      if buf[i] == 0 {
        if i > start {
          let slice = buf[start..<i].map { UInt8(bitPattern: $0) }
          if let s = String(bytes: slice, encoding: .utf8), !s.isEmpty {
            readers.append(s)
          }
        }
        start = i + 1
      }
    }
    return readers
  }

  func diagReaders() -> [[String: Any]] {
    let readers = listReaders()
    guard let establish = fnEstablish, let release = fnRelease, let connect = fnConnect, let disconnect = fnDisconnect else {
      return readers.map { ["reader": $0, "pcscAvailable": false] }
    }
    var ctx: Int32 = 0
    guard establish(2, nil, nil, &ctx) == 0 else {
      return readers.map { ["reader": $0, "contextError": true] }
    }
    defer { _ = release(ctx) }
    return readers.map { rName in
      var card: Int32 = 0
      var proto: UInt32 = 0
      // Thai National ID cards are T=0; try T0 (1) FIRST because macOS Alcor AU9540 fails T0|T1 (3) with 0x80100066!
      var rc: Int32 = -1
      for prefProto: UInt32 in [1, 3, 2] {
        rc = rName.withCString { cName in
          connect(ctx, cName, 2, prefProto, &card, &proto)
        }
        if rc == 0 { break }
        let u = UInt32(bitPattern: rc)
        if u == 0x8010000C || u == 0x80100069 { break }
      }
      if rc == 0 {
        _ = disconnect(card, 0)
      }
      let rcHex = String(format: "0x%08X", UInt32(bitPattern: rc))
      return [
        "reader": rName,
        "connectRcHex": rcHex,
        "cardConnected": rc == 0,
        "protocol": proto == 1 ? "T0" : (proto == 2 ? "T1" : "none"),
      ]
    }
  }

  private func classifyPcscConnectError(_ rc: Int32, readers: [String]) -> SmartCardReadError {
    let u = UInt32(bitPattern: rc)
    switch u {
    case 0x8010000C, 0x80100069: // SCARD_E_NO_SMARTCARD, SCARD_W_REMOVED_CARD
      return .noCard(readers: readers)
    case 0x80100066, 0x80100067: // SCARD_W_UNRESPONSIVE_CARD, SCARD_W_UNPOWERED_CARD
      return .apduFailed("บัตรไม่ตอบสนอง (0x\(String(u, radix: 16).uppercased())) — ลองพลิกด้านชิปทองหรือเช็ดหน้าชิปแล้วเสียบใหม่")
    case 0x8010000B: // SCARD_E_SHARING_VIOLATION
      return .sessionFailed("มีโปรแกรมอื่นใช้งานเครื่องอ่านบัตรอยู่ (SCARD_E_SHARING_VIOLATION)")
    default:
      return .sessionFailed(String(format: "PCSC 0x%08X", u))
    }
  }

  func readThaiId(
    moiSelect: [UInt8],
    cmdCid: [UInt8],
    cmdThName: [UInt8],
    cmdEnName: [UInt8],
    cmdDobSex: [UInt8]
  ) throws -> ThaiIdCardData {
    guard
      let establish = fnEstablish,
      let release = fnRelease,
      let connect = fnConnect,
      let disconnect = fnDisconnect,
      let transmit = fnTransmit
    else {
      throw SmartCardReadError.noReader
    }

    let readers = listReaders()
    if readers.isEmpty { throw SmartCardReadError.noReader }

    var ctx: Int32 = 0
    guard establish(2, nil, nil, &ctx) == 0 else {
      throw SmartCardReadError.sessionFailed("PCSC context failed")
    }
    defer { _ = release(ctx) }

    var lastErr: Error = SmartCardReadError.noCard(readers: readers)
    for rName in readers {
      var card: Int32 = 0
      var activeProto: UInt32 = 0
      // Thai National ID cards use T=0; MUST try T0 (1) FIRST (macOS Alcor AU9540 fails T0|T1 with 0x80100066)
      var rc: Int32 = -1
      for prefProto: UInt32 in [1, 3, 2] {
        rc = rName.withCString { cName in
          connect(ctx, cName, 2, prefProto, &card, &activeProto)
        }
        if rc == 0 { break }
        let u = UInt32(bitPattern: rc)
        if u == 0x8010000C || u == 0x80100069 {
          break
        }
      }
      if rc != 0 {
        lastErr = classifyPcscConnectError(rc, readers: readers)
        continue
      }
      defer { _ = disconnect(card, 0) }

      func sendRaw(_ apdu: [UInt8]) throws -> (data: [UInt8], sw1: UInt8, sw2: UInt8) {
        var sendPci = SCardIoRequest(
          dwProtocol: activeProto == 2 ? 2 : 1,
          cbPciLength: UInt32(MemoryLayout<SCardIoRequest>.size)
        )
        var recvBuf = [UInt8](repeating: 0, count: 512)
        var recvLen = UInt32(recvBuf.count)
        let trc: Int32 = withUnsafeBytes(of: &sendPci) { pciPtr in
          apdu.withUnsafeBufferPointer { ptr in
            transmit(card, pciPtr.baseAddress, ptr.baseAddress, UInt32(apdu.count), nil, &recvBuf, &recvLen)
          }
        }
        guard trc == 0, recvLen >= 2 else {
          throw SmartCardReadError.apduFailed(String(format: "PCSC=0x%08X", UInt32(bitPattern: trc)))
        }
        let n = Int(recvLen)
        return (Array(recvBuf[0..<(n - 2)]), recvBuf[n - 2], recvBuf[n - 1])
      }

      func sendCmd(_ apdu: [UInt8]) throws -> [UInt8] {
        var res = try sendRaw(apdu)
        if res.sw1 == 0x61 {
          let follow = try sendRaw([0x00, 0xC0, 0x00, 0x00, res.sw2])
          res = (res.data + follow.data, follow.sw1, follow.sw2)
        } else if res.sw1 == 0x6C && !apdu.isEmpty {
          var retry = apdu
          retry[retry.count - 1] = res.sw2
          res = try sendRaw(retry)
          if res.sw1 == 0x61 {
            let follow = try sendRaw([0x00, 0xC0, 0x00, 0x00, res.sw2])
            res = (res.data + follow.data, follow.sw1, follow.sw2)
          }
        }
        guard res.sw1 == 0x90 && res.sw2 == 0x00 else {
          throw SmartCardReadError.apduFailed(String(format: "SW=%02X%02X", res.sw1, res.sw2))
        }
        return res.data
      }

      do {
        _ = try sendCmd(moiSelect)
        let cidBytes = try sendCmd(cmdCid)
        let thNameBytes = try sendCmd(cmdThName)
        let enNameBytes = try sendCmd(cmdEnName)
        let dobSexBytes = try sendCmd(cmdDobSex)
        let parsed = parseThaiIdRawFields(
          cidBytes: cidBytes,
          thNameBytes: thNameBytes,
          enNameBytes: enNameBytes,
          dobSexBytes: dobSexBytes,
          readerName: rName
        )
        if parsed.pid.count == 13 { return parsed }
        lastErr = SmartCardReadError.apduFailed("อ่านเลขบัตรประชาชนได้ไม่ครบ 13 หลัก")
      } catch {
        lastErr = error
      }
    }
    throw lastErr
  }
}

// ---- CryptoTokenKit + PCSC Hybrid Thai National ID APDU Reader ----
final class MacThaiIdReader {
  private let moiSelectApdu: [UInt8] = [
    0x00, 0xA4, 0x04, 0x00, 0x08,
    0xA0, 0x00, 0x00, 0x00, 0x54, 0x48, 0x00, 0x01,
  ]
  private let cmdCid: [UInt8] = [0x80, 0xB0, 0x00, 0x04, 0x02, 0x00, 0x0D]
  private let cmdThName: [UInt8] = [0x80, 0xB0, 0x00, 0x11, 0x02, 0x00, 0x64]
  private let cmdEnName: [UInt8] = [0x80, 0xB0, 0x00, 0x75, 0x02, 0x00, 0x64]
  private let cmdDobSex: [UInt8] = [0x80, 0xB0, 0x00, 0xD9, 0x02, 0x00, 0x09]
  private let pcsc = PcscFallback()

  private func getSlotSync(_ manager: TKSmartCardSlotManager, name: String) -> TKSmartCardSlot? {
    let sem = DispatchSemaphore(value: 0)
    var result: TKSmartCardSlot?
    manager.getSlot(withName: name) { slot in
      result = slot
      sem.signal()
    }
    _ = sem.wait(timeout: .now() + 2.0)
    return result
  }

  func statusSummary() -> (readers: [String], cardPresent: Bool, diag: [[String: Any]]) {
    var names: [String] = []
    var hasCard = false
    if let manager = TKSmartCardSlotManager.default {
      names = manager.slotNames
      for name in names {
        if let slot = getSlotSync(manager, name: name), slot.state == .validCard || slot.state == .muteCard {
          hasCard = true
          break
        }
      }
    }
    let pcscDiag = pcsc.diagReaders()
    for item in pcscDiag {
      if let n = item["reader"] as? String, !names.contains(n) {
        names.append(n)
      }
      if let ok = item["cardConnected"] as? Bool, ok {
        hasCard = true
      }
    }
    return (names, hasCard, pcscDiag)
  }

  private func transmitSync(_ card: TKSmartCard, apdu: [UInt8]) throws -> (data: [UInt8], sw1: UInt8, sw2: UInt8) {
    let sem = DispatchSemaphore(value: 0)
    var outData: Data?
    var outErr: Error?
    card.transmit(Data(apdu)) { data, err in
      outData = data
      outErr = err
      sem.signal()
    }
    if sem.wait(timeout: .now() + 4.0) == .timedOut {
      throw SmartCardReadError.apduFailed("APDU timeout")
    }
    if let err = outErr {
      throw SmartCardReadError.apduFailed(err.localizedDescription)
    }
    guard let resp = outData, resp.count >= 2 else {
      throw SmartCardReadError.apduFailed("คำตอบจากชิปสั้นผิดปกติ")
    }
    let bytes = [UInt8](resp)
    let sw1 = bytes[bytes.count - 2]
    let sw2 = bytes[bytes.count - 1]
    let body = Array(bytes.dropLast(2))
    return (body, sw1, sw2)
  }

  private func sendWithGetResponse(_ card: TKSmartCard, apdu: [UInt8]) throws -> [UInt8] {
    var res = try transmitSync(card, apdu: apdu)
    if res.sw1 == 0x61 {
      let getResp: [UInt8] = [0x00, 0xC0, 0x00, 0x00, res.sw2]
      let follow = try transmitSync(card, apdu: getResp)
      res = (res.data + follow.data, follow.sw1, follow.sw2)
    } else if res.sw1 == 0x6C && !apdu.isEmpty {
      var retry = apdu
      retry[retry.count - 1] = res.sw2
      res = try transmitSync(card, apdu: retry)
      if res.sw1 == 0x61 {
        let getResp: [UInt8] = [0x00, 0xC0, 0x00, 0x00, res.sw2]
        let follow = try transmitSync(card, apdu: getResp)
        res = (res.data + follow.data, follow.sw1, follow.sw2)
      }
    }
    guard res.sw1 == 0x90 && res.sw2 == 0x00 else {
      let hexSw = String(format: "SW=%02X%02X", res.sw1, res.sw2)
      throw SmartCardReadError.apduFailed(hexSw)
    }
    return res.data
  }

  func readCard() throws -> ThaiIdCardData {
    // 1. Try CryptoTokenKit first
    if let manager = TKSmartCardSlotManager.default {
      let slotNames = manager.slotNames
      if !slotNames.isEmpty {
        var lastErr: Error = SmartCardReadError.noCard(readers: slotNames)
        for name in slotNames {
          guard let slot = getSlotSync(manager, name: name) else { continue }
          var state = slot.state
          if state == .probing {
            for _ in 0..<10 {
              Thread.sleep(forTimeInterval: 0.15)
              state = slot.state
              if state != .probing { break }
            }
          }
          guard state == .validCard || state == .muteCard else { continue }
          guard let card = slot.makeSmartCard() else { continue }
          card.allowedProtocols = [.t0, .t1]

          let sem = DispatchSemaphore(value: 0)
          var began = false
          var beginErr: Error?
          card.beginSession { ok, err in
            began = ok
            beginErr = err
            sem.signal()
          }
          if sem.wait(timeout: .now() + 4.0) == .timedOut || !began {
            lastErr = SmartCardReadError.sessionFailed(beginErr?.localizedDescription ?? "เริ่มเซสชันไม่สำเร็จ")
            continue
          }
          defer { card.endSession() }

          do {
            _ = try sendWithGetResponse(card, apdu: moiSelectApdu)
            let cidBytes = try sendWithGetResponse(card, apdu: cmdCid)
            let thNameBytes = try sendWithGetResponse(card, apdu: cmdThName)
            let enNameBytes = try sendWithGetResponse(card, apdu: cmdEnName)
            let dobSexBytes = try sendWithGetResponse(card, apdu: cmdDobSex)

            let parsed = parseThaiIdRawFields(
              cidBytes: cidBytes,
              thNameBytes: thNameBytes,
              enNameBytes: enNameBytes,
              dobSexBytes: dobSexBytes,
              readerName: name
            )
            if parsed.pid.count == 13 { return parsed }
            lastErr = SmartCardReadError.apduFailed("อ่านเลขบัตรประชาชนได้ไม่ครบ 13 หลัก")
          } catch {
            lastErr = error
          }
        }
        // If CryptoTokenKit found readers but couldn't read, still try PCSC fallback before throwing
        if let pcscCard = try? pcsc.readThaiId(
          moiSelect: moiSelectApdu,
          cmdCid: cmdCid,
          cmdThName: cmdThName,
          cmdEnName: cmdEnName,
          cmdDobSex: cmdDobSex
        ) {
          return pcscCard
        }
        throw lastErr
      }
    }

    // 2. Direct PCSC.framework fallback (queries PC/SC live even on hot-plug)
    return try pcsc.readThaiId(
      moiSelect: moiSelectApdu,
      cmdCid: cmdCid,
      cmdThName: cmdThName,
      cmdEnName: cmdEnName,
      cmdDobSex: cmdDobSex
    )
  }
}

// ---- Lightweight Loopback-Only HTTP Server (127.0.0.1:8189 & [::1]:8189) ----
func jsonData(_ obj: [String: Any]) -> Data {
  (try? JSONSerialization.data(withJSONObject: obj, options: [])) ?? Data("{}".utf8)
}

func sendHttpResponse(fd: Int32, status: Int, statusText: String, body: Data) {
  let header =
    "HTTP/1.1 \(status) \(statusText)\r\n" +
    "Content-Type: application/json; charset=utf-8\r\n" +
    "Content-Length: \(body.count)\r\n" +
    "Access-Control-Allow-Origin: *\r\n" +
    "Access-Control-Allow-Methods: GET, OPTIONS\r\n" +
    "Access-Control-Allow-Headers: Content-Type, Accept\r\n" +
    "Cache-Control: no-store\r\n" +
    "Connection: close\r\n\r\n"
  var packet = Data(header.utf8)
  packet.append(body)
  packet.withUnsafeBytes { rawBuf in
    guard let base = rawBuf.baseAddress else { return }
    var sent = 0
    while sent < packet.count {
      let n = Darwin.send(fd, base.advanced(by: sent), packet.count - sent, 0)
      if n <= 0 { break }
      sent += n
    }
  }
}

func handleClient(fd: Int32, port: UInt16, reader: MacThaiIdReader) {
  defer { Darwin.close(fd) }
  var tv = timeval(tv_sec: 4, tv_usec: 0)
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

  var buf = [UInt8](repeating: 0, count: 4096)
  let n = Darwin.recv(fd, &buf, buf.count, 0)
  if n <= 0 { return }
  let reqStr = String(decoding: buf.prefix(n), as: UTF8.self)
  let firstLine = reqStr.split(separator: "\r\n", maxSplits: 1).first.map(String.init) ?? ""
  let parts = firstLine.split(separator: " ")
  let method = parts.count > 0 ? String(parts[0]).uppercased() : "GET"
  let rawTarget = parts.count > 1 ? String(parts[1]) : "/"
  let pathOnly = rawTarget.split(separator: "?", maxSplits: 1).first.map(String.init) ?? "/"

  if method == "OPTIONS" {
    sendHttpResponse(fd: fd, status: 204, statusText: "No Content", body: Data())
    return
  }

  if pathOnly == "/" || pathOnly == "/api/health" || pathOnly == "/health" {
    let st = reader.statusSummary()
    let payload: [String: Any] = [
      "ok": true,
      "service": "nph-smartcard-bridge-mac",
      "version": "1.3.0",
      "port": Int(port),
      "readers": st.readers,
      "readerCount": st.readers.count,
      "cardPresent": st.cardPresent,
      "pcsc": st.diag,
    ]
    sendHttpResponse(fd: fd, status: 200, statusText: "OK", body: jsonData(payload))
    return
  }

  if pathOnly == "/api/smartcard/read" || pathOnly == "/read" {
    do {
      let card = try reader.readCard()
      print("[NPH-SmartCard] Read OK via slot: \(card.readerName)")
      fflush(stdout)
      let payload: [String: Any] = [
        "ok": true,
        "pid": card.pid,
        "cid": card.pid,
        "titleName": card.titleName,
        "fname": card.fname,
        "lname": card.lname,
        "fullName": card.fullName,
        "enFullName": card.enFullName,
        "birthDate": card.birthDate,
        "sex": card.sex,
        "gender": card.gender,
        "readerName": card.readerName,
        "source": "nph-mac-smartcard",
      ]
      sendHttpResponse(fd: fd, status: 200, statusText: "OK", body: jsonData(payload))
    } catch let err as SmartCardReadError {
      print("[NPH-SmartCard] Read status=\(err.httpStatus) code=\(err.errorCode)")
      fflush(stdout)
      let payload: [String: Any] = [
        "ok": false,
        "code": err.errorCode,
        "error": err.thaiMessage,
      ]
      sendHttpResponse(
        fd: fd,
        status: err.httpStatus,
        statusText: err.httpStatus == 404 ? "Not Found" : "Internal Server Error",
        body: jsonData(payload)
      )
    } catch {
      let payload: [String: Any] = [
        "ok": false,
        "code": "READ_ERROR",
        "error": "อ่านบัตรประชาชนไม่สำเร็จ กรุณาตรวจสอบเครื่องอ่านบัตรและเสียบบัตรใหม่อีกครั้ง",
      ]
      sendHttpResponse(fd: fd, status: 500, statusText: "Internal Server Error", body: jsonData(payload))
    }
    return
  }

  sendHttpResponse(
    fd: fd,
    status: 404,
    statusText: "Not Found",
    body: jsonData(["ok": false, "error": "Not found"])
  )
}

func startIpv4LoopbackListener(port: UInt16) -> Int32 {
  let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
  guard fd >= 0 else { return -1 }
  var reuse: Int32 = 1
  setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))
  var addr = sockaddr_in()
  addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
  addr.sin_family = sa_family_t(AF_INET)
  addr.sin_port = port.bigEndian
  addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
  let rc = withUnsafePointer(to: &addr) { ptr in
    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
      Darwin.bind(fd, saPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
    }
  }
  guard rc == 0, Darwin.listen(fd, 16) == 0 else {
    Darwin.close(fd)
    return -1
  }
  return fd
}

func startIpv6LoopbackListener(port: UInt16) -> Int32 {
  let fd = Darwin.socket(AF_INET6, SOCK_STREAM, 0)
  guard fd >= 0 else { return -1 }
  var reuse: Int32 = 1
  var v6only: Int32 = 1
  setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))
  setsockopt(fd, IPPROTO_IPV6, IPV6_V6ONLY, &v6only, socklen_t(MemoryLayout<Int32>.size))
  var addr = sockaddr_in6()
  addr.sin6_len = UInt8(MemoryLayout<sockaddr_in6>.size)
  addr.sin6_family = sa_family_t(AF_INET6)
  addr.sin6_port = port.bigEndian
  addr.sin6_addr = in6addr_loopback
  let rc = withUnsafePointer(to: &addr) { ptr in
    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
      Darwin.bind(fd, saPtr, socklen_t(MemoryLayout<sockaddr_in6>.size))
    }
  }
  guard rc == 0, Darwin.listen(fd, 16) == 0 else {
    Darwin.close(fd)
    return -1
  }
  return fd
}

func runSelfTest() -> Int32 {
  let thBytes: [UInt8] = [
    0xB9, 0xD2, 0xC2, 0x23,
    0xB5, 0xD1, 0xC7, 0xCD, 0xC2, 0xE8, 0xD2, 0xA7, 0x23, 0x23,
    0xB9, 0xE9, 0xD3, 0xBE, 0xCD, 0xA7, 0x20, 0x20,
  ]
  let cidBytes = Array("1100700000001".utf8)
  let enBytes = Array("Mr.#Sample##Namphong".utf8)
  let dobBytes = Array("252505151".utf8)

  let card = parseThaiIdRawFields(
    cidBytes: cidBytes,
    thNameBytes: thBytes,
    enNameBytes: enBytes,
    dobSexBytes: dobBytes,
    readerName: "Mock USB CCID Reader"
  )
  assert(card.pid == "1100700000001", "PID mismatch: \(card.pid)")
  assert(card.titleName == "นาย", "Prefix mismatch: \(card.titleName)")
  assert(card.fname == "ตัวอย่าง", "First name mismatch: \(card.fname)")
  assert(card.lname == "น้ำพอง", "Last name mismatch: \(card.lname)")
  assert(card.fullName == "นายตัวอย่าง น้ำพอง", "Full name mismatch: \(card.fullName)")
  assert(card.birthDate == "25250515", "BirthDate mismatch: \(card.birthDate)")
  assert(card.sex == "1" && card.gender == "ชาย", "Gender mismatch: \(card.gender)")
  print("NPH SMARTCARD BRIDGE v1.1 SELF-TEST PASSED OK")
  return 0
}

// ---- Main Entrypoint ----
let args = CommandLine.arguments
if args.contains("--self-test") {
  exit(runSelfTest())
}

var port: UInt16 = 8189
if let idx = args.firstIndex(of: "--port"), idx + 1 < args.count, let p = UInt16(args[idx + 1]) {
  port = p
}

signal(SIGPIPE, SIG_IGN)

let v4Fd = startIpv4LoopbackListener(port: port)
guard v4Fd >= 0 else {
  let errMsg = String(cString: strerror(errno))
  fputs("[NPH-SmartCard] Cannot bind 127.0.0.1:\(port) (\(errMsg))\n", stderr)
  exit(2)
}
let v6Fd = startIpv6LoopbackListener(port: port)

let reader = MacThaiIdReader()
// Give CryptoTokenKit a brief beat to populate initial slots before printing startup banner
RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.25))
let st = reader.statusSummary()
print("==========================================================")
print("  เครื่องอ่านบัตรประชาชน รพ.น้ำพอง (macOS Smart Card Bridge v1.3)")
print("  URL: http://127.0.0.1:\(port)/api/smartcard/read (และ http://localhost:\(port))")
print("  เครื่องอ่านที่พบตอนนี้: \(st.readers.isEmpty ? "ยังไม่พบ (เสียบเครื่องอ่าน USB เข้าเครื่องได้เลย)" : st.readers.joined(separator: ", "))")
print("  รองรับ Hot-Plug (CryptoTokenKit + PCSC) • ทำงานในเครื่อง 100%")
print("==========================================================")
fflush(stdout)

let workerQueue = DispatchQueue(label: "th.go.moph.nph.smartcard", attributes: .concurrent)

func runAcceptLoop(serverFd: Int32) {
  DispatchQueue.global(qos: .userInitiated).async {
    while true {
      var clientStorage = sockaddr_storage()
      var clientLen = socklen_t(MemoryLayout<sockaddr_storage>.size)
      let clientFd = withUnsafeMutablePointer(to: &clientStorage) { ptr in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
          Darwin.accept(serverFd, saPtr, &clientLen)
        }
      }
      if clientFd < 0 { continue }
      workerQueue.async {
        handleClient(fd: clientFd, port: port, reader: reader)
      }
    }
  }
}

runAcceptLoop(serverFd: v4Fd)
if v6Fd >= 0 {
  runAcceptLoop(serverFd: v6Fd)
}

// Keep RunLoop.main alive so CryptoTokenKit receives live USB Smart Card hot-plug events
RunLoop.main.run()
