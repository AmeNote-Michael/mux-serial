# mux_serial — Project Handoff

Serial-over-TCP multiplexer for Mac and Linux. Lets multiple processes (AI coding/testing agents, loggers, interactive consoles) share a single physical serial port simultaneously. Servers advertise themselves via mDNS so clients discover them by friendly name without knowing the IP/port.

---

## Current State

All code is working and tested. Python 3.14 on macOS.

### Files

| File | Purpose | Deployed |
|---|---|---|
| `mux_server.py` | Holds serial port, fans out reads, forwards writes, mDNS ad, interactive multi-server menu | `/usr/local/bin/mux_server` (symlink) |
| `mux_client.py` | mDNS discovery, interactive console, `MuxClient` scripting API | `/usr/local/bin/mux_client` (symlink) |
| `mux_logger.py` | Read-only timestamped capture to stdout or file | `/usr/local/bin/mux_logger` (symlink) |
| `mux-serial-app/` | Electron desktop app — multi-server GUI, live terminal, client indicators | Distributed as `.dmg` |

### Dependencies

```bash
pip3 install pyserial pexpect zeroconf
# pyserial 3.5 (latest), zeroconf 0.149.16 (latest), Python 3.14.6
```

### Platform support

- **macOS** — lists `/dev/cu.*` ports; Electron app packaged as `.dmg`
- **Linux** — lists `/dev/ttyACM*` and `/dev/ttyUSB*` ports
- **Windows** — not supported (`select.poll()` and Unix fd semantics throughout)

---

## Architecture

```
Physical device (/dev/cu.* or /dev/ttyACM*)
        │
        │ pyserial (exclusive open, held for lifetime of server)
        │
  mux_server  ──── mDNS (_mux-serial._tcp.local.)
        │           TXT: name, device, baud, user, auth
        │ TCP (OS-assigned port, bind 0.0.0.0)
        │ AUTH: AUTH <user> [<password>]\r\n → OK\r\n / ERR <reason>\r\n
        ├─── mux_client     (interactive console or MuxClient API)
        ├─── Mux Serial.app (Electron — multi-server GUI terminal)
        └─── mux_logger     (timestamped capture)
```

---

## Multi-server / Multiprocess (mux_server.py)

### Interactive menu
The menu maintains a list of running servers. Each server is a `multiprocessing.Process` (not a thread) — true OS-level isolation, no GIL contention between serial ports.

Key implementation:
- `_server_worker()` is a **top-level** function (required for macOS `spawn` start method — must be picklable)
- SIGTERM → `KeyboardInterrupt` inside worker so `MuxServer.run()` `finally` block always fires (closes serial, mDNS, TCP)
- `_stop()`: `proc.terminate()` → join 3s → `proc.kill()` SIGKILL as last resort
- Menu shows name/device/baud/alive status only (client/serial counts not available across process boundary)

### Headless (non-interactive)
Each invocation of `mux_server -d ... -n ...` is already a standalone OS process. Run N invocations in N terminals to serve N serial ports.

---

## Auth Protocol

Client connects → server waits for:
```
AUTH <username> <password>\r\n
```
Server responds `OK\r\n` or `ERR <reason>\r\n`. If no password set on server, any password is accepted. Auth timeout: 10 seconds.

---

## Settings & Presets

- `~/.mux_serial_settings.json` — `{username, theme, fontSize}` — shared between Python CLI (`-U` flag) and Electron app
- `~/.mux_serial_presets.json` — `{"presets": [{name, device, baud, password?}]}` — shared between Python CLI and Electron app

---

## Electron App (mux-serial-app/)

### Architecture
- Single Electron instance (`requestSingleInstanceLock`) — correct for multi-port: start multiple `ServerInstance` objects inside the same app, one per device
- `MuxServerManager` manages N `ServerInstance` objects with duplicate-device guard
- Node.js event loop handles multiple serial ports natively (no worker threads needed for I/O-bound work)
- Graceful shutdown: `before-quit` + `e.preventDefault()` → `async cleanup()` → `stopAll()` → `app.quit()`; SIGTERM/SIGINT handled

### Terminal
- Always-dark background regardless of app theme
- Stream-buffered: rx chunks accumulate, split on `\n`/`\r\n` so lines don't fragment at IPC batch boundaries
- ANSI escape sequences stripped
- tx from local user: blue `▶ command` line
- tx from another client: their assigned color, `▶ [user@host] command`
- Blinking `▌` cursor on partial (incomplete) last line
- Input: history (↑↓), Ctrl+C sends `\x03`, server selector when multiple servers running

### Client colors
`CLIENT_COLORS` array assigned round-robin per connection. Activity dots pulse via CSS `@keyframes` reset through React key change (key=activityCounter forces span remount → animation restart).

### IPC channels (renderer ↔ main)
Push (main → renderer): `status:update`, `log:lines`, `client:connected`, `client:disconnected`, `serial:connected`, `serial:disconnected`, `notify:toast`  
Invoke (renderer → main): `server:start`, `server:stop`, `status:get`, `log:getSnapshot`, `serial:write`, `presets:load`, `presets:save`, `settings:load`, `settings:save`, `ports:list`

---

## Hardware

- **Disco-Slave**: `/dev/cu.usbmodem21121103` @ **115200** baud (STM32 STLink VCP)
- **Disco-Master**: `/dev/cu.usbmodem21121203` @ **921600** baud (STM32 STLink VCP)
- Different firmware builds, different baud rates — don't assume they match.

---

## Key Implementation Notes (DO NOT change without understanding)

- `select.poll()` in server event loop — intentional, macOS/Linux only. Don't swap for `select.select()` or asyncio.
- `tty.setraw()` strips `OPOST`, breaking `\n`→`\r\n`. After `setraw()`, re-enable OPOST via `termios.tcsetattr()`. Already done in `mux_client.py`.
- `self.port` updated from `server.getsockname()[1]` after bind — this is what goes to mDNS. Never read before bind.
- `pexpect.fdpexpect.fdspawn` wraps raw socket fd. `.interact()` does NOT exist on `fdspawn` — interactive console is manual `select` loop.
- `MuxClient.close()` calls `socket.shutdown()` before `socket.close()`. Do not revert.
- mDNS instance names: replace dots with `-` before registering (dots are separators in DNS labels).
- Server binds `0.0.0.0` — LAN-reachable by design.
- `_server_worker()` must be a top-level function (not nested) for multiprocessing `spawn` pickling on macOS.

---

## Known Limitations / Planned Work

### 1. Write arbitration (most important for multi-agent use)
Server forwards all client writes directly with no locking. Simultaneous writes interleave.

**Planned:** in-band token/lock protocol — `\x00LOCK\n` / `\x00UNLOCK\n` escape prefix, invisible to the device. Client holds lock until it sends UNLOCK or disconnects; others queue.

### 2. mux_logger mDNS discovery
Logger only connects by host/port; doesn't support `-n name` mDNS discovery yet.

### 3. Client auto-reconnect
If the server process restarts, clients get TCP reset and exit. Planned: auto-reconnect with backoff.

### 4. launchd / systemd service files
Sample plist (Mac) and unit file (Linux) for running servers as background services.

### 5. Packaging
`pyproject.toml` + `pip install mux-serial` so scripts install as `mux-server`, `mux-client`, `mux-logger`.

---

## Test Approach

PTY pairs via `pty.openpty()` as virtual serial device — no hardware needed:

```python
import os, pty
master_fd, slave_fd = pty.openpty()
device = os.ttyname(slave_fd)
# pass device to MuxServer; write to master_fd to simulate device output
```

mDNS tests run on real loopback interface.
