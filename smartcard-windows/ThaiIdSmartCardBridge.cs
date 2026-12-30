// =============================================================================
// Thai National ID Smart Card Bridge for Windows (NHSO Port 8189 Compatible)
// - Pure C# 5.0 compatible with built-in Windows .NET Framework 4.x (csc.exe)
//   and .NET 6/8 — ZERO external libraries, ZERO installer, ZERO admin rights!
// - Calls Windows native winscard.dll (PC/SC) directly with T=0 priority
//   (supports Alcor Micro AU9540, Generic EMV, ACS ACR38/ACR39, Identiv, etc.)
// - Listens strictly on loopback (127.0.0.1:8189 & [::1]:8189)
// - 100% local in-machine processing, NEVER logs or transmits PII externally
// =============================================================================

using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace ThaiIdSmartCardBridge
{
    [StructLayout(LayoutKind.Sequential)]
    internal struct SCARD_IO_REQUEST
    {
        public uint dwProtocol;
        public uint cbPciLength;
    }

    internal static class WinSCard
    {
        public const uint SCARD_SCOPE_USER = 0;
        public const uint SCARD_SCOPE_SYSTEM = 2;

        public const uint SCARD_SHARE_EXCLUSIVE = 1;
        public const uint SCARD_SHARE_SHARED = 2;

        public const uint SCARD_PROTOCOL_T0 = 1;
        public const uint SCARD_PROTOCOL_T1 = 2;
        public const uint SCARD_PROTOCOL_ANY = 3;

        public const uint SCARD_LEAVE_CARD = 0;

        public const uint SCARD_E_NO_SMARTCARD = 0x8010000C;
        public const uint SCARD_W_REMOVED_CARD = 0x80100069;
        public const uint SCARD_W_UNRESPONSIVE_CARD = 0x80100066;
        public const uint SCARD_W_UNPOWERED_CARD = 0x80100067;
        public const uint SCARD_E_SHARING_VIOLATION = 0x8010000B;

        [DllImport("winscard.dll")]
        public static extern int SCardEstablishContext(
            uint dwScope,
            IntPtr pvReserved1,
            IntPtr pvReserved2,
            out IntPtr phContext);

        [DllImport("winscard.dll")]
        public static extern int SCardReleaseContext(IntPtr hContext);

        [DllImport("winscard.dll", CharSet = CharSet.Unicode)]
        public static extern int SCardListReaders(
            IntPtr hContext,
            string mszGroups,
            char[] mszReaders,
            ref uint pcchReaders);

        [DllImport("winscard.dll", CharSet = CharSet.Unicode)]
        public static extern int SCardConnect(
            IntPtr hContext,
            string szReader,
            uint dwShareMode,
            uint dwPreferredProtocols,
            out IntPtr phCard,
            out uint pdwActiveProtocol);

        [DllImport("winscard.dll")]
        public static extern int SCardDisconnect(IntPtr hCard, uint dwDisposition);

        [DllImport("winscard.dll")]
        public static extern int SCardTransmit(
            IntPtr hCard,
            ref SCARD_IO_REQUEST pioSendPci,
            byte[] pbSendBuffer,
            uint cbSendLength,
            IntPtr pioRecvPci,
            byte[] pbRecvBuffer,
            ref uint pcbRecvLength);
    }

    internal sealed class ThaiIdCardData
    {
        public string Pid;
        public string TitleName;
        public string Fname;
        public string Lname;
        public string FullName;
        public string EnFullName;
        public string BirthDate;
        public string Sex;
        public string Gender;
        public string ReaderName;
    }

    internal sealed class ReaderDiagInfo
    {
        public string Reader;
        public string ConnectRcHex;
        public bool CardConnected;
        public string Protocol;
    }

    internal sealed class StatusSummary
    {
        public List<string> Readers;
        public bool CardPresent;
        public List<ReaderDiagInfo> Diag;
    }

    internal sealed class SmartCardException : Exception
    {
        public int HttpStatus;
        public string ErrorCode;

        public SmartCardException(int httpStatus, string errorCode, string thaiMessage)
            : base(thaiMessage)
        {
            HttpStatus = httpStatus;
            ErrorCode = errorCode;
        }
    }

    internal sealed class NameParts
    {
        public string Prefix;
        public string First;
        public string Last;
        public string Full;
    }

    internal sealed class ApduResult
    {
        public byte[] Data;
        public byte Sw1;
        public byte Sw2;
    }

    internal static class ThaiIdCodec
    {
        // Exact ISO/IEC 8859-11 (TIS-620 / Windows-874) -> UTF-16/UTF-8 decoder
        public static string DecodeTis620(byte[] bytes)
        {
            if (bytes == null || bytes.Length == 0) return "";
            StringBuilder sb = new StringBuilder(bytes.Length);
            for (int i = 0; i < bytes.Length; i++)
            {
                byte b = bytes[i];
                if (b == 0x00) continue;
                if (b < 0x80)
                {
                    sb.Append((char)b);
                }
                else if ((b >= 0xA1 && b <= 0xDA) || (b >= 0xDF && b <= 0xFB))
                {
                    sb.Append((char)(b - 0xA0 + 0x0E00));
                }
                else if (b == 0xA0)
                {
                    sb.Append(' ');
                }
            }
            return sb.ToString();
        }

        public static string DigitsOnly(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            StringBuilder sb = new StringBuilder(s.Length);
            for (int i = 0; i < s.Length; i++)
            {
                if (s[i] >= '0' && s[i] <= '9') sb.Append(s[i]);
            }
            return sb.ToString();
        }

        public static NameParts ParseHashName(string raw)
        {
            string safe = raw ?? "";
            string[] parts = safe.Split('#');
            string prefix = parts.Length > 0 ? parts[0].Trim() : "";
            string first = parts.Length > 1 ? parts[1].Trim() : "";
            // Standard Thai ID card layout: Prefix#FirstName#MiddleName#LastName
            string last = parts.Length > 3 ? parts[3].Trim() : (parts.Length > 2 ? parts[2].Trim() : "");
            string full = (prefix + first + " " + last).Trim();
            NameParts res = new NameParts();
            res.Prefix = prefix;
            res.First = first;
            res.Last = last;
            res.Full = full;
            return res;
        }

        public static ThaiIdCardData ParseRawFields(
            byte[] cidBytes,
            byte[] thNameBytes,
            byte[] enNameBytes,
            byte[] dobSexBytes,
            string readerName)
        {
            string pid = DigitsOnly(DecodeTis620(cidBytes));
            NameParts th = ParseHashName(DecodeTis620(thNameBytes));
            NameParts en = ParseHashName(DecodeTis620(enNameBytes));
            string dobSex = DecodeTis620(dobSexBytes).Trim();
            string birthDate = dobSex.Length >= 8 ? DigitsOnly(dobSex.Substring(0, 8)) : DigitsOnly(dobSex);
            string sex = dobSex.Length >= 9 ? dobSex.Substring(8, 1) : "";
            string gender = sex == "1" ? "ชาย" : (sex == "2" ? "หญิง" : "");

            ThaiIdCardData card = new ThaiIdCardData();
            card.Pid = pid;
            card.TitleName = th.Prefix;
            card.Fname = th.First;
            card.Lname = th.Last;
            card.FullName = th.Full;
            card.EnFullName = en.Full;
            card.BirthDate = birthDate;
            card.Sex = sex;
            card.Gender = gender;
            card.ReaderName = readerName ?? "";
            return card;
        }
    }

    internal static class JsonHelper
    {
        public static string Escape(string s)
        {
            if (s == null) return "null";
            StringBuilder sb = new StringBuilder(s.Length + 8);
            sb.Append('"');
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20)
                        {
                            sb.AppendFormat("\\u{0:x4}", (int)c);
                        }
                        else
                        {
                            sb.Append(c);
                        }
                        break;
                }
            }
            sb.Append('"');
            return sb.ToString();
        }

        public static string StringArray(List<string> items)
        {
            StringBuilder sb = new StringBuilder();
            sb.Append('[');
            for (int i = 0; i < items.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append(Escape(items[i]));
            }
            sb.Append(']');
            return sb.ToString();
        }
    }

    internal sealed class WindowsThaiIdReader
    {
        private static readonly byte[] MOI_SELECT = new byte[] {
            0x00, 0xA4, 0x04, 0x00, 0x08,
            0xA0, 0x00, 0x00, 0x00, 0x54, 0x48, 0x00, 0x01
        };
        private static readonly byte[] CMD_CID = new byte[] { 0x80, 0xB0, 0x00, 0x04, 0x02, 0x00, 0x0D };
        private static readonly byte[] CMD_TH_NAME = new byte[] { 0x80, 0xB0, 0x00, 0x11, 0x02, 0x00, 0x64 };
        private static readonly byte[] CMD_EN_NAME = new byte[] { 0x80, 0xB0, 0x00, 0x75, 0x02, 0x00, 0x64 };
        private static readonly byte[] CMD_DOB_SEX = new byte[] { 0x80, 0xB0, 0x00, 0xD9, 0x02, 0x00, 0x09 };

        private static readonly uint[] PROTOCOL_ORDER = new uint[] {
            WinSCard.SCARD_PROTOCOL_T0,
            WinSCard.SCARD_PROTOCOL_ANY,
            WinSCard.SCARD_PROTOCOL_T1
        };

        private static List<string> ListReaders(IntPtr ctx)
        {
            List<string> readers = new List<string>();
            uint len = 0;
            int rc = WinSCard.SCardListReaders(ctx, null, null, ref len);
            if (rc != 0 || len <= 1) return readers;

            char[] buf = new char[len];
            rc = WinSCard.SCardListReaders(ctx, null, buf, ref len);
            if (rc != 0) return readers;

            int start = 0;
            for (int i = 0; i < (int)len; i++)
            {
                if (buf[i] == '\0')
                {
                    if (i > start)
                    {
                        string name = new string(buf, start, i - start).Trim();
                        if (name.Length > 0) readers.Add(name);
                    }
                    start = i + 1;
                }
            }
            return readers;
        }

        private static int ConnectWithFallback(IntPtr ctx, string readerName, out IntPtr card, out uint activeProto)
        {
            card = IntPtr.Zero;
            activeProto = 0;
            int rc = -1;
            for (int i = 0; i < PROTOCOL_ORDER.Length; i++)
            {
                rc = WinSCard.SCardConnect(ctx, readerName, WinSCard.SCARD_SHARE_SHARED, PROTOCOL_ORDER[i], out card, out activeProto);
                if (rc == 0) return 0;
                uint u = unchecked((uint)rc);
                if (u == WinSCard.SCARD_E_NO_SMARTCARD || u == WinSCard.SCARD_W_REMOVED_CARD)
                {
                    break;
                }
            }
            return rc;
        }

        private static SmartCardException ClassifyConnectError(int rc, List<string> readers)
        {
            uint u = unchecked((uint)rc);
            string firstReader = readers.Count > 0 ? readers[0] : "USB Smart Card Reader";
            if (u == WinSCard.SCARD_E_NO_SMARTCARD || u == WinSCard.SCARD_W_REMOVED_CARD)
            {
                return new SmartCardException(
                    404,
                    "NO_CARD",
                    "พบเครื่องอ่านบัตร (" + firstReader + ") แล้ว แต่ยังตรวจไม่พบบัตรประชาชน — กรุณาเสียบบัตรให้สุดและหันด้านชิปทองให้ถูกด้านแล้วกดอ่านอีกครั้ง");
            }
            if (u == WinSCard.SCARD_W_UNRESPONSIVE_CARD || u == WinSCard.SCARD_W_UNPOWERED_CARD)
            {
                return new SmartCardException(
                    500,
                    "APDU_FAILED",
                    string.Format("บัตรไม่ตอบสนอง (0x{0:X8}) — ลองพลิกด้านชิปทองหรือเช็ดหน้าชิปแล้วเสียบใหม่", u));
            }
            if (u == WinSCard.SCARD_E_SHARING_VIOLATION)
            {
                return new SmartCardException(
                    500,
                    "SESSION_FAILED",
                    "มีโปรแกรมอื่นกำลังใช้งานเครื่องอ่านบัตรอยู่ (SCARD_E_SHARING_VIOLATION)");
            }
            return new SmartCardException(
                500,
                "SESSION_FAILED",
                string.Format("เชื่อมต่อชิปบัตรไม่สำเร็จ (PCSC 0x{0:X8})", u));
        }

        private static ApduResult TransmitRaw(IntPtr card, uint activeProto, byte[] apdu)
        {
            SCARD_IO_REQUEST pci = new SCARD_IO_REQUEST();
            pci.dwProtocol = activeProto == WinSCard.SCARD_PROTOCOL_T1
                ? WinSCard.SCARD_PROTOCOL_T1
                : WinSCard.SCARD_PROTOCOL_T0;
            pci.cbPciLength = (uint)Marshal.SizeOf(typeof(SCARD_IO_REQUEST));

            byte[] recv = new byte[512];
            uint recvLen = (uint)recv.Length;
            int rc = WinSCard.SCardTransmit(card, ref pci, apdu, (uint)apdu.Length, IntPtr.Zero, recv, ref recvLen);
            if (rc != 0 || recvLen < 2)
            {
                throw new SmartCardException(
                    500,
                    "APDU_FAILED",
                    string.Format("ส่งคำสั่งอ่านชิปบัตรไม่สำเร็จ (PCSC 0x{0:X8})", unchecked((uint)rc)));
            }

            int bodyLen = (int)recvLen - 2;
            byte[] data = new byte[bodyLen];
            if (bodyLen > 0) Array.Copy(recv, 0, data, 0, bodyLen);

            ApduResult res = new ApduResult();
            res.Data = data;
            res.Sw1 = recv[recvLen - 2];
            res.Sw2 = recv[recvLen - 1];
            return res;
        }

        private static byte[] SendCommand(IntPtr card, uint activeProto, byte[] apdu)
        {
            ApduResult res = TransmitRaw(card, activeProto, apdu);
            if (res.Sw1 == 0x61)
            {
                byte[] getResp = new byte[] { 0x00, 0xC0, 0x00, 0x00, res.Sw2 };
                ApduResult follow = TransmitRaw(card, activeProto, getResp);
                res = Combine(res.Data, follow);
            }
            else if (res.Sw1 == 0x6C && apdu.Length > 0)
            {
                byte[] retry = (byte[])apdu.Clone();
                retry[retry.Length - 1] = res.Sw2;
                res = TransmitRaw(card, activeProto, retry);
                if (res.Sw1 == 0x61)
                {
                    byte[] getResp = new byte[] { 0x00, 0xC0, 0x00, 0x00, res.Sw2 };
                    ApduResult follow = TransmitRaw(card, activeProto, getResp);
                    res = Combine(res.Data, follow);
                }
            }

            if (res.Sw1 != 0x90 || res.Sw2 != 0x00)
            {
                throw new SmartCardException(
                    500,
                    "APDU_FAILED",
                    string.Format("อ่านข้อมูลจากชิปบัตรไม่สำเร็จ (SW={0:X2}{1:X2}) กรุณาตรวจสอบว่าเสียบบัตรประชาชนไทยถูกด้าน", res.Sw1, res.Sw2));
            }
            return res.Data;
        }

        private static ApduResult Combine(byte[] head, ApduResult tail)
        {
            byte[] merged = new byte[head.Length + tail.Data.Length];
            Array.Copy(head, 0, merged, 0, head.Length);
            Array.Copy(tail.Data, 0, merged, head.Length, tail.Data.Length);
            ApduResult res = new ApduResult();
            res.Data = merged;
            res.Sw1 = tail.Sw1;
            res.Sw2 = tail.Sw2;
            return res;
        }

        public StatusSummary GetStatusSummary()
        {
            StatusSummary summary = new StatusSummary();
            summary.Readers = new List<string>();
            summary.Diag = new List<ReaderDiagInfo>();
            summary.CardPresent = false;

            IntPtr ctx;
            int erc = WinSCard.SCardEstablishContext(WinSCard.SCARD_SCOPE_USER, IntPtr.Zero, IntPtr.Zero, out ctx);
            if (erc != 0)
            {
                erc = WinSCard.SCardEstablishContext(WinSCard.SCARD_SCOPE_SYSTEM, IntPtr.Zero, IntPtr.Zero, out ctx);
            }
            if (erc != 0) return summary;

            try
            {
                List<string> readers = ListReaders(ctx);
                summary.Readers = readers;
                for (int i = 0; i < readers.Count; i++)
                {
                    IntPtr card;
                    uint proto;
                    int rc = ConnectWithFallback(ctx, readers[i], out card, out proto);
                    if (rc == 0)
                    {
                        WinSCard.SCardDisconnect(card, WinSCard.SCARD_LEAVE_CARD);
                        summary.CardPresent = true;
                    }
                    ReaderDiagInfo d = new ReaderDiagInfo();
                    d.Reader = readers[i];
                    d.ConnectRcHex = string.Format("0x{0:X8}", unchecked((uint)rc));
                    d.CardConnected = rc == 0;
                    d.Protocol = proto == WinSCard.SCARD_PROTOCOL_T0 ? "T0" : (proto == WinSCard.SCARD_PROTOCOL_T1 ? "T1" : "none");
                    summary.Diag.Add(d);
                }
            }
            finally
            {
                WinSCard.SCardReleaseContext(ctx);
            }
            return summary;
        }

        public ThaiIdCardData ReadCard()
        {
            IntPtr ctx;
            int erc = WinSCard.SCardEstablishContext(WinSCard.SCARD_SCOPE_USER, IntPtr.Zero, IntPtr.Zero, out ctx);
            if (erc != 0)
            {
                erc = WinSCard.SCardEstablishContext(WinSCard.SCARD_SCOPE_SYSTEM, IntPtr.Zero, IntPtr.Zero, out ctx);
            }
            if (erc != 0)
            {
                throw new SmartCardException(
                    500,
                    "NO_SERVICE",
                    string.Format("ไม่พบบริการ Smart Card ของ Windows (0x{0:X8}) กรุณาตรวจสอบบริการ 'Smart Card' (SCardSvr)", unchecked((uint)erc)));
            }

            try
            {
                List<string> readers = ListReaders(ctx);
                if (readers.Count == 0)
                {
                    throw new SmartCardException(
                        404,
                        "NO_READER",
                        "ยังไม่พบเครื่องอ่านบัตรประชาชน USB กรุณาเสียบเครื่องอ่านบัตรเข้าพอร์ต USB ของเครื่อง Windows แล้วลองอีกครั้ง");
                }

                SmartCardException lastErr = new SmartCardException(
                    404,
                    "NO_CARD",
                    "พบเครื่องอ่านบัตร (" + readers[0] + ") แล้ว แต่ยังตรวจไม่พบบัตรประชาชน");

                for (int i = 0; i < readers.Count; i++)
                {
                    IntPtr card;
                    uint proto;
                    int rc = ConnectWithFallback(ctx, readers[i], out card, out proto);
                    if (rc != 0)
                    {
                        lastErr = ClassifyConnectError(rc, readers);
                        continue;
                    }

                    try
                    {
                        SendCommand(card, proto, MOI_SELECT);
                        byte[] cidBytes = SendCommand(card, proto, CMD_CID);
                        byte[] thNameBytes = SendCommand(card, proto, CMD_TH_NAME);
                        byte[] enNameBytes = SendCommand(card, proto, CMD_EN_NAME);
                        byte[] dobSexBytes = SendCommand(card, proto, CMD_DOB_SEX);

                        ThaiIdCardData parsed = ThaiIdCodec.ParseRawFields(
                            cidBytes, thNameBytes, enNameBytes, dobSexBytes, readers[i]);
                        if (parsed.Pid.Length == 13)
                        {
                            return parsed;
                        }
                        lastErr = new SmartCardException(500, "APDU_FAILED", "อ่านเลขบัตรประชาชนได้ไม่ครบ 13 หลัก");
                    }
                    catch (SmartCardException ex)
                    {
                        lastErr = ex;
                    }
                    finally
                    {
                        WinSCard.SCardDisconnect(card, WinSCard.SCARD_LEAVE_CARD);
                    }
                }
                throw lastErr;
            }
            finally
            {
                WinSCard.SCardReleaseContext(ctx);
            }
        }
    }

    internal static class Program
    {
        private static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);

        private static int RunSelfTest()
        {
            // TIS-620 bytes for "นาย#ตัวอย่าง##น้ำพอง" (100% synthetic test record)
            byte[] thBytes = new byte[] {
                0xB9, 0xD2, 0xC2, 0x23,
                0xB5, 0xD1, 0xC7, 0xCD, 0xC2, 0xE8, 0xD2, 0xA7, 0x23, 0x23,
                0xB9, 0xE9, 0xD3, 0xBE, 0xCD, 0xA7, 0x20, 0x20
            };
            byte[] cidBytes = Encoding.ASCII.GetBytes("1100700000001");
            byte[] enBytes = Encoding.ASCII.GetBytes("Mr.#Sample##Namphong");
            byte[] dobBytes = Encoding.ASCII.GetBytes("252505151");

            ThaiIdCardData card = ThaiIdCodec.ParseRawFields(
                cidBytes, thBytes, enBytes, dobBytes, "Mock USB CCID Reader");

            if (card.Pid != "1100700000001") throw new Exception("PID mismatch");
            if (card.TitleName != "นาย") throw new Exception("Prefix mismatch");
            if (card.Fname != "ตัวอย่าง") throw new Exception("First name mismatch");
            if (card.Lname != "น้ำพอง") throw new Exception("Last name mismatch");
            if (card.FullName != "นายตัวอย่าง น้ำพอง") throw new Exception("Full name mismatch");
            if (card.BirthDate != "25250515") throw new Exception("BirthDate mismatch");
            if (card.Sex != "1" || card.Gender != "ชาย") throw new Exception("Gender mismatch");

            string escaped = JsonHelper.Escape("A\"B\\C");
            if (escaped != "\"A\\\"B\\\\C\"") throw new Exception("JSON escape mismatch");

            Console.WriteLine("WINDOWS SMARTCARD BRIDGE v1.3 SELF-TEST PASSED OK");
            return 0;
        }

        private static void WriteHttpResponse(NetworkStream stream, int status, string statusText, string jsonBody)
        {
            byte[] bodyBytes = string.IsNullOrEmpty(jsonBody) ? new byte[0] : Utf8NoBom.GetBytes(jsonBody);
            string header =
                "HTTP/1.1 " + status + " " + statusText + "\r\n" +
                "Content-Type: application/json; charset=utf-8\r\n" +
                "Content-Length: " + bodyBytes.Length + "\r\n" +
                "Access-Control-Allow-Origin: *\r\n" +
                "Access-Control-Allow-Methods: GET, OPTIONS\r\n" +
                "Access-Control-Allow-Headers: Content-Type, Accept\r\n" +
                "Cache-Control: no-store\r\n" +
                "Connection: close\r\n\r\n";
            byte[] hdrBytes = Encoding.ASCII.GetBytes(header);
            stream.Write(hdrBytes, 0, hdrBytes.Length);
            if (bodyBytes.Length > 0) stream.Write(bodyBytes, 0, bodyBytes.Length);
            stream.Flush();
        }

        private static void HandleClient(TcpClient client, int port, WindowsThaiIdReader reader)
        {
            using (client)
            {
                try
                {
                    client.ReceiveTimeout = 4000;
                    client.SendTimeout = 4000;
                    NetworkStream stream = client.GetStream();
                    byte[] buf = new byte[4096];
                    int n = stream.Read(buf, 0, buf.Length);
                    if (n <= 0) return;

                    string req = Encoding.ASCII.GetString(buf, 0, n);
                    int eol = req.IndexOf("\r\n", StringComparison.Ordinal);
                    string firstLine = eol > 0 ? req.Substring(0, eol) : req;
                    string[] parts = firstLine.Split(' ');
                    string method = parts.Length > 0 ? parts[0].ToUpperInvariant() : "GET";
                    string rawTarget = parts.Length > 1 ? parts[1] : "/";
                    int qIdx = rawTarget.IndexOf('?');
                    string pathOnly = qIdx >= 0 ? rawTarget.Substring(0, qIdx) : rawTarget;

                    if (method == "OPTIONS")
                    {
                        WriteHttpResponse(stream, 204, "No Content", "");
                        return;
                    }

                    if (pathOnly == "/" || pathOnly == "/api/health" || pathOnly == "/health")
                    {
                        StatusSummary st = reader.GetStatusSummary();
                        StringBuilder diagJson = new StringBuilder();
                        diagJson.Append('[');
                        for (int i = 0; i < st.Diag.Count; i++)
                        {
                            if (i > 0) diagJson.Append(',');
                            ReaderDiagInfo d = st.Diag[i];
                            diagJson.Append('{')
                                .Append("\"reader\":").Append(JsonHelper.Escape(d.Reader)).Append(',')
                                .Append("\"connectRcHex\":").Append(JsonHelper.Escape(d.ConnectRcHex)).Append(',')
                                .Append("\"cardConnected\":").Append(d.CardConnected ? "true" : "false").Append(',')
                                .Append("\"protocol\":").Append(JsonHelper.Escape(d.Protocol))
                                .Append('}');
                        }
                        diagJson.Append(']');

                        string json =
                            "{\"ok\":true,\"service\":\"thai-id-smartcard-bridge-windows\",\"version\":\"1.3.0\"," +
                            "\"port\":" + port + "," +
                            "\"readers\":" + JsonHelper.StringArray(st.Readers) + "," +
                            "\"readerCount\":" + st.Readers.Count + "," +
                            "\"cardPresent\":" + (st.CardPresent ? "true" : "false") + "," +
                            "\"pcsc\":" + diagJson.ToString() + "}";
                        WriteHttpResponse(stream, 200, "OK", json);
                        return;
                    }

                    if (pathOnly == "/api/smartcard/read" || pathOnly == "/read")
                    {
                        try
                        {
                            ThaiIdCardData card = reader.ReadCard();
                            Console.WriteLine("[SmartCard] Read OK via slot: " + card.ReaderName);
                            string json =
                                "{\"ok\":true," +
                                "\"pid\":" + JsonHelper.Escape(card.Pid) + "," +
                                "\"cid\":" + JsonHelper.Escape(card.Pid) + "," +
                                "\"titleName\":" + JsonHelper.Escape(card.TitleName) + "," +
                                "\"fname\":" + JsonHelper.Escape(card.Fname) + "," +
                                "\"lname\":" + JsonHelper.Escape(card.Lname) + "," +
                                "\"fullName\":" + JsonHelper.Escape(card.FullName) + "," +
                                "\"enFullName\":" + JsonHelper.Escape(card.EnFullName) + "," +
                                "\"birthDate\":" + JsonHelper.Escape(card.BirthDate) + "," +
                                "\"sex\":" + JsonHelper.Escape(card.Sex) + "," +
                                "\"gender\":" + JsonHelper.Escape(card.Gender) + "," +
                                "\"readerName\":" + JsonHelper.Escape(card.ReaderName) + "," +
                                "\"source\":\"windows-winscard\"}";
                            WriteHttpResponse(stream, 200, "OK", json);
                        }
                        catch (SmartCardException ex)
                        {
                            Console.WriteLine("[SmartCard] Read status=" + ex.HttpStatus + " code=" + ex.ErrorCode);
                            string json =
                                "{\"ok\":false,\"code\":" + JsonHelper.Escape(ex.ErrorCode) +
                                ",\"error\":" + JsonHelper.Escape(ex.Message) + "}";
                            WriteHttpResponse(
                                stream,
                                ex.HttpStatus,
                                ex.HttpStatus == 404 ? "Not Found" : "Internal Server Error",
                                json);
                        }
                        catch (Exception)
                        {
                            string json =
                                "{\"ok\":false,\"code\":\"READ_ERROR\",\"error\":" +
                                JsonHelper.Escape("อ่านบัตรประชาชนไม่สำเร็จ กรุณาตรวจสอบเครื่องอ่านบัตรและเสียบบัตรใหม่อีกครั้ง") + "}";
                            WriteHttpResponse(stream, 500, "Internal Server Error", json);
                        }
                        return;
                    }

                    WriteHttpResponse(stream, 404, "Not Found", "{\"ok\":false,\"error\":\"Not found\"}");
                }
                catch (Exception)
                {
                    // Ignore transient client disconnect
                }
            }
        }

        private static void StartAcceptLoop(TcpListener listener, int port, WindowsThaiIdReader reader)
        {
            Thread t = new Thread(delegate()
            {
                while (true)
                {
                    try
                    {
                        TcpClient c = listener.AcceptTcpClient();
                        ThreadPool.QueueUserWorkItem(delegate(object state)
                        {
                            HandleClient((TcpClient)state, port, reader);
                        }, c);
                    }
                    catch (Exception)
                    {
                        Thread.Sleep(50);
                    }
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        public static int Main(string[] args)
        {
            try { Console.OutputEncoding = Utf8NoBom; } catch (Exception) { }

            int port = 8189;
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--self-test")
                {
                    return RunSelfTest();
                }
                if (args[i] == "--port" && i + 1 < args.Length)
                {
                    int parsed;
                    if (int.TryParse(args[i + 1], out parsed) && parsed > 0 && parsed < 65536)
                    {
                        port = parsed;
                    }
                }
            }

            TcpListener v4 = new TcpListener(IPAddress.Loopback, port);
            try
            {
                v4.Start(16);
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[SmartCard] Cannot bind 127.0.0.1:" + port + " (" + ex.Message + ")");
                return 2;
            }

            TcpListener v6 = null;
            try
            {
                v6 = new TcpListener(IPAddress.IPv6Loopback, port);
                v6.Start(16);
            }
            catch (Exception)
            {
                v6 = null;
            }

            WindowsThaiIdReader reader = new WindowsThaiIdReader();
            StatusSummary st = reader.GetStatusSummary();
            string readerText = st.Readers.Count == 0
                ? "ยังไม่พบ (เสียบเครื่องอ่าน USB เข้าเครื่องได้เลย)"
                : string.Join(", ", st.Readers.ToArray());

            Console.WriteLine("==========================================================");
            Console.WriteLine("  Thai ID Smart Card Bridge for Windows (v1.3 - Open Source)");
            Console.WriteLine("  URL: http://127.0.0.1:" + port + "/api/smartcard/read (and http://localhost:" + port + ")");
            Console.WriteLine("  Readers detected: " + readerText);
            Console.WriteLine("  Zero-Admin Loopback Only (T=0 Priority) • Press Ctrl+C to stop");
            Console.WriteLine("==========================================================");

            StartAcceptLoop(v4, port, reader);
            if (v6 != null) StartAcceptLoop(v6, port, reader);

            ManualResetEvent quit = new ManualResetEvent(false);
            Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e)
            {
                e.Cancel = true;
                quit.Set();
            };
            quit.WaitOne();
            try { v4.Stop(); } catch (Exception) { }
            if (v6 != null) { try { v6.Stop(); } catch (Exception) { } }
            return 0;
        }
    }
}
