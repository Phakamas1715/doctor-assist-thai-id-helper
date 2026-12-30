# Security & PDPA Policy

## Privacy-First Design (100% Local Processing)
This open-source toolkit is designed for Thai public health personnel under Thailand's Personal Data Protection Act (PDPA):

1. **Zero External Transmission:** All Excel/CSV parsing, Thai National ID Smart Card reading, and `.xlsx` export happen **100% locally inside the user's browser and loopback (`127.0.0.1:8189`)**. No citizen data, 13-digit CID, phone number, or token is ever sent to any third-party server.
2. **Loopback-Only Smart Card Bridges:** Both the macOS bridge (`smartcard-mac/ThaiIdSmartCardBridge.swift`) and Windows bridge (`smartcard-windows/ThaiIdSmartCardBridge.cs`) bind exclusively to `127.0.0.1` and `[::1]` on port `8189`, require no elevated admin privileges, and never log personal data (CID, name, or birth date) to stdout/stderr.
3. **Human-in-the-Loop Final Confirmation:** The extension intentionally pauses on the final Doctor Assist confirmation step so the authorized officer always reviews citizen details before submitting.
4. **No Auth Bypass:** The extension uses only the officer's own active same-origin session on `https://doctor-assist.moph.go.th` and never bypasses authentication or role checks.

## Never Commit Personal Data
Contributors must **never** commit real citizen/staff spreadsheets, 13-digit national IDs, phone numbers, API tokens, or session cookies. Run `python3 scripts/test_and_package.py` before opening a Pull Request — it includes an automated PII & secret scanner.

## Reporting Security Issues
If you discover a security or privacy issue, please open a private security advisory on GitHub rather than posting sensitive details publicly.
