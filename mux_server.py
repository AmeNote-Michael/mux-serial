#! /usr/bin/env python3
# Copyright (c) 2026 DBML Group Inc. — MIT License
# Author: Michael Loh (with Claude)
"""
mux_server.py — Serial-over-TCP mux server with mDNS advertisement.

Usage (interactive — prompts for any missing info):
    ./mux_server.py

Usage (fully automated — no prompts):
    ./mux_server.py -d /dev/cu.usbserial-1420 -b 115200 -n "my-device"
    ./mux_server.py -n "my-device" -P "mysecret"

Clients connect with:
    ./mux_client.py                        # discovers via mDNS
    ./mux_client.py -n "my-device"         # connect by friendly name
    ./mux_client.py -H hostname -p 23200   # connect by host/port directly
"""

import sys
import os
import json
import getpass
import select
import socket
import time
import platform
import argparse
import multiprocessing
import signal

import serial
import serial.tools.list_ports
from zeroconf import Zeroconf, ServiceInfo


_SERVICE_TYPE  = "_mux-serial._tcp.local."
_DEFAULT_BAUD  = 115200
_PRESETS_FILE  = os.path.expanduser("~/.mux_serial_presets.json")
_SETTINGS_FILE = os.path.expanduser("~/.mux_serial_settings.json")

# ─────────────────────────── settings ────────────────────────────────────────

def load_settings():
    try:
        with open(_SETTINGS_FILE) as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}

def effective_username(override=None):
    """Return override → saved setting → system login, in that order."""
    if override:
        return override
    saved = load_settings().get("username", "").strip()
    return saved if saved else getpass.getuser()

# ─────────────────────────── serial port discovery ───────────────────────────

def find_serial_ports():
    system = platform.system()
    ports = []
    for p in serial.tools.list_ports.comports():
        dev = p.device
        if system == "Darwin" and "/dev/cu." in dev:
            ports.append((dev, p.description))
        elif system == "Linux" and (
            "/dev/ttyACM" in dev or "/dev/ttyUSB" in dev
        ):
            ports.append((dev, p.description))
    return sorted(ports)

def pick_from_list(prompt, items, label_fn):
    print(f"\n{prompt}")
    for i, item in enumerate(items):
        print(f"  [{i + 1}] {label_fn(item)}")
    while True:
        try:
            raw = input(f"Enter number (1-{len(items)}): ").strip()
            idx = int(raw) - 1
            if 0 <= idx < len(items):
                return items[idx]
        except (ValueError, KeyboardInterrupt):
            pass
        print("  Invalid choice, try again.")

def prompt_device():
    ports = find_serial_ports()
    if not ports:
        sys.exit(
            "No serial ports found. "
            "Check the device is plugged in and drivers are installed."
        )
    if len(ports) == 1:
        dev, desc = ports[0]
        print(f"Found one port: {dev}  ({desc})")
        return dev
    chosen = pick_from_list(
        "Available serial ports:",
        ports,
        lambda p: f"{p[0]}  —  {p[1]}",
    )
    return chosen[0]

def prompt_baud():
    common = [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600]
    chosen = pick_from_list("Baud rate:", common, lambda b: str(b))
    return chosen

def prompt_name(device):
    hostname = socket.gethostname().split(".")[0]
    port_short = os.path.basename(device)
    default = f"{hostname}-{port_short}"
    raw = input(f"\nFriendly name for mDNS [{default}]: ").strip()
    return raw if raw else default

def prompt_password():
    """Prompt for an optional server password. Empty = no auth required."""
    raw = getpass.getpass(
        "Server password (leave empty for no authentication): "
    )
    if raw:
        confirm = getpass.getpass("Confirm password: ")
        if raw != confirm:
            print("  Passwords do not match — no password set.")
            return None
    return raw or None

# ─────────────────────────── mDNS advertisement ──────────────────────────────

def _local_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"

class MdnsAdvertiser:
    def __init__(self, friendly_name, tcp_port, device, baudrate,
                 has_password=False, username=None):
        safe_name = friendly_name.replace(".", "-")
        self._service_name = f"{safe_name}.{_SERVICE_TYPE}"
        self._zc = Zeroconf()
        props = {
            "name":   friendly_name,
            "device": device,
            "baud":   str(baudrate),
            "user":   username or getpass.getuser(),
        }
        if has_password:
            props["auth"] = "1"
        self._info = ServiceInfo(
            _SERVICE_TYPE,
            self._service_name,
            addresses=[socket.inet_aton(_local_ip())],
            port=tcp_port,
            properties=props,
            server=f"{socket.gethostname().split('.')[0]}.local.",
        )

    def start(self):
        self._zc.register_service(self._info, allow_name_change=True)
        instance = self._info.name[: -len(_SERVICE_TYPE) - 1]
        print(f"MUX > mDNS: advertising as '{instance}'", file=sys.stderr)

    def stop(self):
        self._zc.unregister_service(self._info)
        self._zc.close()

# ─────────────────────────── mux server core ─────────────────────────────────

_READ_ONLY = select.POLLIN | select.POLLPRI

class MuxServer:
    def __init__(self, device, baudrate, host, port, friendly_name,
                 password=None, username=None):
        self.device        = device
        self.baudrate      = baudrate
        self.host          = host
        self.port          = port
        self.friendly_name = friendly_name
        self.password      = password  # None = no auth required
        self.username      = username  # advertised in mDNS

        self.server       = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.server.setblocking(False)
        self.server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)

        self.poller       = select.poll()
        self.fd_to_socket = {}
        self.clients      = {}   # sock -> {user, addr, connected_at}
        self.pending      = {}   # fd   -> (sock, buf)  — awaiting AUTH line
        self.tty          = None
        self._mdns        = None
        self._running     = False

    def stop(self):
        self._running = False

    def _close(self):
        print("\nMUX > Closing...", file=sys.stderr)
        if self._mdns:
            self._mdns.stop()
        for sock in list(self.clients):
            sock.close()
        for fd, (sock, _) in list(self.pending.items()):
            sock.close()
        self._close_serial()
        self.server.close()
        print("MUX > Done! =)", file=sys.stderr)

    def _try_open_serial(self):
        try:
            tty = serial.Serial(
                self.device, self.baudrate,
                serial.EIGHTBITS, serial.PARITY_NONE, serial.STOPBITS_ONE,
                timeout=0,
            )
            tty.reset_input_buffer()
            tty.reset_output_buffer()
            self.tty = tty
            self.poller.register(self.tty, _READ_ONLY)
            self.fd_to_socket[self.tty.fileno()] = self.tty
            print(f"MUX > Serial: connected {self.device} @ {self.baudrate}",
                  file=sys.stderr)
        except (serial.SerialException, OSError):
            pass

    def _close_serial(self, reason=None):
        if self.tty is None:
            return
        if reason:
            print(f"MUX > Serial: {reason} — waiting for reconnect...", file=sys.stderr)
        try:
            self.poller.unregister(self.tty)
        except Exception:
            pass
        self.fd_to_socket.pop(self.tty.fileno(), None)
        try:
            self.tty.close()
        except Exception:
            pass
        self.tty = None

    def _add_client(self, sock, user):
        addr_str = "{}:{}".format(*sock.getpeername())
        print(f"MUX > {user}@{addr_str} connected", file=sys.stderr)
        sock.setblocking(False)
        self.fd_to_socket[sock.fileno()] = sock
        self.clients[sock] = {"user": user, "addr": addr_str, "connected_at": time.time()}
        self.poller.register(sock, _READ_ONLY)

    def _remove_client(self, sock, why="?"):
        info = self.clients.get(sock, {})
        tag  = f"{info.get('user','?')}@{info.get('addr','?')}"
        print(f"MUX > {tag}: {why}", file=sys.stderr)
        try:
            self.poller.unregister(sock)
        except Exception:
            pass
        self.clients.pop(sock, None)
        self.fd_to_socket.pop(sock.fileno(), None)
        sock.close()

    def _handle_auth(self, fd):
        """Process incoming bytes for a socket awaiting the AUTH line."""
        sock, buf = self.pending[fd]
        try:
            chunk = sock.recv(256)
        except (BlockingIOError, InterruptedError):
            return
        if not chunk:
            # Disconnected before auth completed
            self.poller.unregister(sock)
            self.fd_to_socket.pop(fd, None)
            del self.pending[fd]
            sock.close()
            return

        buf += chunk
        if b'\n' not in buf:
            self.pending[fd] = (sock, buf)
            return

        # We have a complete line — consume it
        nl  = buf.index(b'\n')
        line = buf[:nl].rstrip(b'\r').decode('utf-8', errors='replace')
        self.poller.unregister(sock)
        self.fd_to_socket.pop(fd, None)
        del self.pending[fd]

        parts = line.split(' ', 2)
        if parts[0] != 'AUTH' or len(parts) < 2:
            try: sock.send(b'ERR protocol error\r\n')
            except: pass
            sock.close()
            return

        user = parts[1].strip()
        pwd  = parts[2].strip() if len(parts) > 2 else ''

        if self.password and pwd != self.password:
            addr = "{}:{}".format(*sock.getpeername())
            print(f"MUX > Auth REJECTED for {user}@{addr}", file=sys.stderr)
            try: sock.send(b'ERR unauthorized\r\n')
            except: pass
            sock.close()
            return

        try:
            sock.send(b'OK\r\n')
        except OSError:
            sock.close()
            return
        self._add_client(sock, user)

    def run(self):
        self._running = True
        try:
            self.server.bind((self.host, self.port))
            self.server.listen(10)
            self.poller.register(self.server, _READ_ONLY)
            self.fd_to_socket[self.server.fileno()] = self.server
            _, self.port = self.server.getsockname()
            print(f"MUX [{self.friendly_name}] TCP: {_local_ip()}:{self.port}", file=sys.stderr)

            self._mdns = MdnsAdvertiser(
                self.friendly_name, self.port, self.device, self.baudrate,
                has_password=bool(self.password), username=self.username
            )
            self._mdns.start()
            if self.password:
                print(f"MUX [{self.friendly_name}] Password authentication enabled.", file=sys.stderr)

            self._try_open_serial()
            if self.tty is None:
                print(f"MUX [{self.friendly_name}] {self.device} not ready, will retry...", file=sys.stderr)

            _reconnect_at = 0.0

            while self._running:
                if self.tty is None:
                    now = time.monotonic()
                    if now >= _reconnect_at:
                        self._try_open_serial()
                        if self.tty is None:
                            _reconnect_at = now + 2.0

                for fd, flag in self.poller.poll(500):
                    s = self.fd_to_socket.get(fd)
                    if s is None:
                        continue

                    if flag & (select.POLLHUP | select.POLLERR):
                        if s is self.tty:
                            self._close_serial("HUP/ERR")
                            _reconnect_at = time.monotonic() + 2.0
                        elif fd in self.pending:
                            self.poller.unregister(s)
                            self.fd_to_socket.pop(fd, None)
                            del self.pending[fd]
                            s.close()
                        elif s is not self.server:
                            self._remove_client(s, "HUP/ERR")

                    elif flag & _READ_ONLY:
                        if s is self.server:
                            conn, _ = s.accept()
                            conn.setblocking(False)
                            self.fd_to_socket[conn.fileno()] = conn
                            self.poller.register(conn, _READ_ONLY)
                            self.pending[conn.fileno()] = (conn, b'')

                        elif s is self.tty:
                            try:
                                data = s.read(256)
                            except serial.SerialException as e:
                                self._close_serial(str(e))
                                _reconnect_at = time.monotonic() + 2.0
                                continue
                            if data:
                                for c in list(self.clients):
                                    try:
                                        c.sendall(data)
                                    except (OSError, BrokenPipeError):
                                        self._remove_client(c, "send error")

                        elif fd in self.pending:
                            self._handle_auth(fd)

                        else:  # authenticated client → serial
                            data = s.recv(256)
                            if data:
                                if self.tty is not None:
                                    try:
                                        self.tty.write(data)
                                    except serial.SerialException as e:
                                        self._close_serial(str(e))
                                        _reconnect_at = time.monotonic() + 2.0
                            else:
                                self._remove_client(s, "disconnected")

        except OSError as e:
            print(f"\nMUX > OS error: {e}", file=sys.stderr)
        except (KeyboardInterrupt, SystemExit):
            pass
        finally:
            self._close()

# ─────────────────────────── presets ─────────────────────────────────────────

def load_presets():
    try:
        with open(_PRESETS_FILE) as f:
            return json.load(f).get("presets", [])
    except (FileNotFoundError, json.JSONDecodeError):
        return []

def save_presets(presets):
    with open(_PRESETS_FILE, "w") as f:
        json.dump({"presets": presets}, f, indent=2)
    print(f"  Saved to {_PRESETS_FILE}")

def find_preset(name, presets):
    name_l = name.lower()
    return next((p for p in presets if p["name"].lower() == name_l), None)

def _preset_label(p):
    lock = " [password]" if p.get("password") else ""
    return f"{p['name']}{lock}  —  {p['device']} @ {p['baud']}"

# ─────────────────────────── multiprocess worker ─────────────────────────────

def _server_worker(device, baudrate, host, port, friendly_name, password, username):
    """Entry point for each multiprocessing.Process — runs one MuxServer.

    SIGTERM is mapped to KeyboardInterrupt so MuxServer.run()'s finally block
    always runs and cleanly closes serial, mDNS, and TCP sockets.
    """
    def _on_term(sig, frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, _on_term)
    MuxServer(device=device, baudrate=baudrate, host=host, port=port,
              friendly_name=friendly_name, password=password,
              username=username).run()


# ─────────────────────────── CLI entry point ─────────────────────────────────

def main():
    ap = argparse.ArgumentParser(
        description="Serial-over-TCP mux server with mDNS discovery"
    )
    ap.add_argument("-d", "--device",   help="Serial port device path")
    ap.add_argument("-b", "--baud",     type=int, help="Baud rate")
    ap.add_argument("-n", "--name",     help="Preset / friendly name (advertised via mDNS)")
    ap.add_argument("-P", "--password", help="Require this password from clients (omit = no auth)")
    ap.add_argument("-U", "--username", help="Your display name in mDNS (default: saved setting or system login)")
    ap.add_argument("-p", "--port",     type=int, default=0,
                    help="TCP port (default: OS-assigned free port)")
    ap.add_argument("-H", "--host",     default="0.0.0.0",
                    help="Bind address (default 0.0.0.0)")
    opts = ap.parse_args()
    username = effective_username(opts.username)

    presets = load_presets()
    preset  = find_preset(opts.name, presets) if opts.name else None

    # ── non-interactive: start one server and block (original behaviour) ──────
    if opts.device or opts.name or opts.baud:
        if preset and not opts.device and not opts.baud:
            device   = preset["device"]
            baudrate = preset["baud"]
            name     = preset["name"]
            password = opts.password if opts.password is not None else preset.get("password")
            print(f"Using preset '{name}': {device} @ {baudrate}")
        else:
            device   = opts.device or (preset["device"] if preset else prompt_device())
            baudrate = opts.baud   or (preset["baud"]   if preset else prompt_baud())
            name     = opts.name   or prompt_name(device)
            password = opts.password
            if opts.name:
                entry = {"name": name, "device": device, "baud": baudrate}
                if password:
                    entry["password"] = password
                if preset:
                    if entry != {k: preset.get(k) for k in entry}:
                        if input(f"\nUpdate preset '{name}'? [Y/n]: ").strip().lower() != "n":
                            presets[presets.index(preset)] = entry
                            save_presets(presets)
                else:
                    if input(f"\nSave '{name}' as new preset? [Y/n]: ").strip().lower() != "n":
                        presets.append(entry)
                        save_presets(presets)
        print(f"MUX > Advertising as user: {username}", file=sys.stderr)
        print("MUX > Use ctrl+c to stop.\n", file=sys.stderr)
        MuxServer(device=device, baudrate=baudrate, host=opts.host, port=opts.port,
                  friendly_name=name, password=password, username=username).run()
        return

    # ── interactive multi-server menu ─────────────────────────────────────────
    running  = []   # [{'id', 'proc', 'name', 'device', 'baud', 'password'}]
    next_id  = [1]

    def _spawn(device, baudrate, name, password):
        p = multiprocessing.Process(
            target=_server_worker,
            args=(device, baudrate, opts.host, opts.port, name, password, username),
            daemon=True,
            name=f"mux-{name}",
        )
        p.start()
        entry = {'id': next_id[0], 'proc': p,
                 'name': name, 'device': device, 'baud': baudrate, 'password': password}
        next_id[0] += 1
        running.append(entry)
        return entry

    def _stop(entry):
        p = entry['proc']
        p.terminate()
        p.join(timeout=3)
        if p.is_alive():
            p.kill()   # SIGKILL as last resort
            p.join(timeout=2)
        running.remove(entry)

    def _stop_all():
        for e in list(running):
            _stop(e)

    def _show_running():
        # prune dead processes
        for e in [e for e in running if not e['proc'].is_alive()]:
            running.remove(e)
        if not running:
            return
        print(f"\nRunning servers ({len(running)}):")
        for e in running:
            lock = " [pw]" if e['password'] else ""
            print(f"  [#{e['id']}] {e['name']}{lock}  —  {e['device']} @ {e['baud']}")

    print(f"\nMux Serial  (user: {username})")
    print("─" * 40)

    try:
        while True:
            _show_running()
            print()
            if presets:
                print("Saved presets:")
                for i, p in enumerate(presets):
                    print(f"  [{i + 1}] {_preset_label(p)}")
            else:
                print("  (no saved presets)")
            print()
            print("  [n] New server")
            if presets:
                print("  [m] Modify preset")
                print("  [d] Delete preset")
            if running:
                print("  [x] Stop a server")
            print("  [q] Quit")
            print()

            try:
                raw = input("Select: ").strip().lower()
            except (KeyboardInterrupt, EOFError):
                print()
                break

            if raw == "q":
                break

            elif raw == "n":
                try:
                    device   = prompt_device()
                    baudrate = prompt_baud()
                    name     = prompt_name(device)
                    password = prompt_password()
                    if input(f"\nSave '{name}' as preset? [Y/n]: ").strip().lower() != "n":
                        entry = {"name": name, "device": device, "baud": baudrate}
                        if password:
                            entry["password"] = password
                        presets.append(entry)
                        save_presets(presets)
                    _spawn(device, baudrate, name, password)
                except (KeyboardInterrupt, EOFError):
                    print()

            elif raw == "m" and presets:
                try:
                    idx = int(input("Modify preset number: ").strip()) - 1
                    if not (0 <= idx < len(presets)):
                        raise ValueError
                except ValueError:
                    print("  Invalid."); continue
                p = presets[idx]
                print(f"\n  Modifying '{p['name']}' — press Enter to keep current value.")
                name     = input(f"  Name [{p['name']}]: ").strip() or p["name"]
                print(f"  Current device: {p['device']}")
                device   = prompt_device() if input("  Change device? [y/N]: ").strip().lower() == "y" else p["device"]
                print(f"  Current baud: {p['baud']}")
                baudrate = prompt_baud() if input("  Change baud? [y/N]: ").strip().lower() == "y" else p["baud"]
                if p.get("password"):
                    print("  Current password: (set)")
                if input("  Change password? [y/N]: ").strip().lower() == "y":
                    password = prompt_password()
                else:
                    password = p.get("password")
                entry = {"name": name, "device": device, "baud": baudrate}
                if password:
                    entry["password"] = password
                presets[idx] = entry
                save_presets(presets)

            elif raw == "d" and presets:
                try:
                    idx = int(input("Delete preset number: ").strip()) - 1
                    if not (0 <= idx < len(presets)):
                        raise ValueError
                except ValueError:
                    print("  Invalid."); continue
                removed = presets.pop(idx)
                save_presets(presets)
                print(f"  Deleted '{removed['name']}'.")

            elif raw == "x" and running:
                alive = [e for e in running if e['proc'].is_alive()]
                if not alive:
                    print("  No running servers."); continue
                print("Stop which server?")
                for e in alive:
                    print(f"  [#{e['id']}] {e['name']}")
                print("  [a] All")
                try:
                    sel = input("Enter #: ").strip().lower()
                    if sel == "a":
                        for e in list(alive):
                            _stop(e)
                        print("  All stopped.")
                    else:
                        sid = int(sel.lstrip('#'))
                        match = next((e for e in alive if e['id'] == sid), None)
                        if match:
                            _stop(match)
                            print(f"  Stopped #{sid}.")
                        else:
                            print("  Not found.")
                except (ValueError, KeyboardInterrupt, EOFError):
                    print()

            else:
                try:
                    idx = int(raw) - 1
                    if 0 <= idx < len(presets):
                        p = presets[idx]
                        _spawn(p["device"], p["baud"], p["name"], p.get("password"))
                    else:
                        print("  Invalid choice.")
                except ValueError:
                    print("  Invalid choice.")

    finally:
        if running:
            print("\nMUX > Stopping all servers...", file=sys.stderr)
            _stop_all()
            print("MUX > Done. =)", file=sys.stderr)

if __name__ == "__main__":
    multiprocessing.freeze_support()   # needed for frozen executables
    main()
