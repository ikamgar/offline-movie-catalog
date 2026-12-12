# Manual Windows System Tray & Desktop Verification Checklist (Ali)

**Target Release:** `v6.1.1` (`MovieCatalog-Setup-x64.exe` — unsigned Windows x64 build)  
**Tester:** Ali  
**Test Machine:** Real Windows 10/11 x64 PC (interactive desktop session)  
**Test Date:** `____-__-__`  
**Windows Build / User Account Type:** `___________________________` (Standard user / Admin user)

> **Purpose:** Automated GitHub Actions CI verifies headless package staging, WinSW service lifecycle, Named Pipe IPC, ACLs, Private firewall rule, silent install/upgrade/uninstall, and HTTP/WebSocket health. However, CI **cannot** verify interactive WinForms System Tray UI, a real Windows OS reboot, or a second physical device on the shop LAN. Complete every row below on a real Windows desktop before tagging and publishing a GitHub Release.
>
> **Status Legend:** Mark exactly one of `PASS`, `FAIL`, or `NOT TESTED` for each row. All rows begin as `NOT TESTED`.

---

## Pre-Check (Before Starting)

1. Verify the downloaded installer SHA-256 against `MovieCatalog-Setup-x64.exe.sha256` in PowerShell:
   ```powershell
   Get-FileHash -LiteralPath "C:\Path\To\MovieCatalog-Setup-x64.exe" -Algorithm SHA256
   ```
2. Install `MovieCatalog-Setup-x64.exe` normally via the interactive wizard (note SmartScreen behavior if unsigned — verify SHA-256 first, then click **More info** -> **Run anyway**; never disable Windows Defender or SmartScreen).

---

## Interactive Tray & Manual-Only Verification Matrix

| ID | Category | Scenario & Exact Steps | Expected Result | Status (`PASS` / `FAIL` / `NOT TESTED`) | Notes |
|---|---|---|---|---|---|
| **M-01** | **Login Autostart** | Sign out of Windows and sign back in (as the installing desktop user). Wait 10 seconds after desktop loads. | `MovieCatalog.Tray.exe` launches automatically via `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\MovieCatalogTray` without any UAC prompt or console window flash. | `NOT TESTED` | |
| **M-02** | **Tray Icon & Tooltip** | Locate the MovieCatalog icon in the Windows notification area (system tray / overflow chevron) and hover the mouse over it. | Icon is visible, crisp at desktop DPI, shows green/running state when service is ready, and tooltip displays `MovieCatalog: Running...` (no crash or blank icon). | `NOT TESTED` | |
| **M-03** | **Context Menu Items** | Right-click the Tray icon and inspect all menu entries. | Menu displays in order: **Open MovieCatalog** (bold), **Service status: ...**, separator, **Start**, **Restart**, **Stop**, separator, **Open logs**, **Exit Tray**. While running, **Start** is disabled and **Restart** / **Stop** are enabled. | `NOT TESTED` | |
| **M-04** | **Status Window** | Double-click the Tray icon (or click **Service status: ...**). Inspect all fields, then click the window's `X` close button. | **MovieCatalog Service Status** window opens showing: Windows Service (`MovieCatalogService`), SCM State (`Running`), Application Readiness (`Ready`), Catalog Telemetry (`v6.1.1 \| Movies: ... \| Games: ... \| Orders: ... \| WS Clients: ...`), clickable Local URL (`http://localhost:3000/`), LAN URLs list, Log Directory (`C:\ProgramData\MovieCatalog\logs`), and bounded sanitized log excerpt. Clicking `X` **hides** the window to the tray without exiting the Tray app. | `NOT TESTED` | |
| **M-05** | **Open App & LAN URLs** | Click **Open MovieCatalog** from the Tray menu (and test the Local URL link in the Status window). Copy a LAN URL (`http://192.168.x.x:3000/`) from the Status window and open it on a **second device** (mobile phone / tablet on the same shop Private Wi-Fi). | Default browser on the PC opens `http://localhost:3000/` cleanly with Persian RTL UI and Vazirmatn font. The second device on the shop LAN loads the customer catalog over Private Wi-Fi, and selecting a title updates the PC manager view live over WebSocket. *(CI cannot verify second-device LAN.)* | `NOT TESTED` | |
| **M-06** | **Service Stop / Start / Restart** | From the Tray menu (or Status window buttons), click **Stop**, wait until status shows `Stopped`, verify **Start** enables and **Stop/Restart** disable. Then click **Start**, wait until `Running / Ready`. Finally click **Restart** and wait until `Running / Ready` again. | Each action transitions `MovieCatalogService` cleanly **without any UAC elevation prompt** (using narrow `BUILTIN\Users` SCM control ACL), updates the tray icon/status text accurately, and restores HTTP + WebSocket + Named Pipe readiness. | `NOT TESTED` | |
| **M-07** | **Logs Access** | Click **Open logs** from the Tray menu (or **Open Logs** button in Status window) and inspect the log preview inside the Status window. | Windows Explorer opens `C:\ProgramData\MovieCatalog\logs` showing `app-YYYYMMDD.log` and WinSW/installer logs. The Status window excerpt shows recent sanitized log lines readable by a standard user (no secrets/tokens exposed). | `NOT TESTED` | |
| **M-08** | **Exit Tray Leaves Service Running** | Right-click the Tray icon and click **Exit Tray**. Confirm the icon disappears from the notification area and `MovieCatalog.Tray.exe` is no longer in Task Manager. Then reload `http://localhost:3000/` in the browser and check `services.msc` or `status-service.ps1`. | Only the Tray companion exits. `MovieCatalogService` remains **Running** uninterrupted and continues serving both the PC browser and LAN devices. | `NOT TESTED` | |
| **M-09** | **Reconnect After Restart / Outage** | Relaunch Tray from Start Menu (**MovieCatalog System Tray**). While the Status window is open, stop and restart `MovieCatalogService` externally (e.g., via `services.msc` or `stop-service.ps1` / `start-service.ps1`). | While stopped, Tray stays open without crashing and reports `Stopped` (non-ready). Once the service starts again, Tray automatically reconnects to the Named Pipe within ~3–10 seconds and updates telemetry to `Running / Ready`. | `NOT TESTED` | |
| **M-10** | **Duplicate Instance Prevention** | While Tray is already running in the notification area, launch `"C:\Program Files\MovieCatalog\tray\MovieCatalog.Tray.exe"` a second time (via Start Menu or Explorer). Check Task Manager. | The second process exits immediately via `SingleInstanceGuard` mutex; only **one** `MovieCatalog.Tray.exe` process and **one** tray icon exist. | `NOT TESTED` | |
| **M-11** | **No Permanent Admin Privileges** | Open Task Manager -> **Details** tab (add the **Elevated** column) and inspect `MovieCatalog.Tray.exe` during normal desktop usage (including Start/Stop/Restart and Open logs). | `MovieCatalog.Tray.exe` runs under the signed-in user account with **Elevated = No** (unprivileged). Daily Tray operation never requires permanent administrator privileges. | `NOT TESTED` | |
| **M-12** | **Real Windows Reboot Auto-Start** | Fully restart (reboot) the Windows PC. Sign back in and open `http://localhost:3000/` (and check Tray status). *(CI cannot reboot runner.)* | `MovieCatalogService` starts automatically during Windows boot before/as you sign in, Tray auto-starts at user sign-in, and the app is immediately reachable locally and on the shop LAN without manual commands. | `NOT TESTED` | |
| **M-13** | **Unsigned SmartScreen & SHA-256 Flow** | Download `MovieCatalog-Setup-x64.exe` and `.sha256` from the release/artifact, verify hash with `Get-FileHash`, then run the installer. | Hash matches exactly. If SmartScreen prompts for an unsigned installer, **More info** -> **Run anyway** launches Setup cleanly without changing Windows Defender/SmartScreen settings. | `NOT TESTED` | |

---

## Sign-Off Before Git Tag & Release Publication

- [ ] All rows **M-01** through **M-13** are marked `PASS` (or any exception is explicitly reviewed and documented below).
- [ ] Latest `Windows x64 Package` CI workflow on `main` is green.
- [ ] Ready for Muse to commit workflow/docs, create tag `v6.1.1`, and let `Release Windows x64 Installer` publish the GitHub Release.

**Reviewer Notes / Observations:**
- _(None yet — all checks `NOT TESTED`)_
