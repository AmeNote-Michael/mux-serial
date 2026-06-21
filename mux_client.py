#! /usr/bin/env python3
# Copyright (c) 2026 DBML Group Inc. — MIT License
# Author: Michael Loh (with Claude)
"""
mux_client.py — mux_serial client with mDNS discovery.

Usage (interactive — discovers servers on the network):
    ./mux_client.py

Usage (connect by friendly name):
    ./mux_client.py -n "my-device"
    ./mux_client.py -n "my-device" -u alice -P mysecret

Usage (connect directly by host/port):
    ./mux_client.py -H hostname -p 23200

Scripting API (import into test agents):
    from mux_client import MuxClient
    c = MuxClient.from_name("my-device", user="ci-bot", password="secret")
    c.connect()
    c.term.sendline("command")
    c.term.expect("expected-response", timeout=5)
    c.close()
"""

import os
import sys
import select
import socket
import time
import getpass
import argparse

try:
    import termios
    import tty
    _HAS_TERMIOS = True
except ImportError:
    _HAS_TERMIOS = False

from pexpect import fdpexpect
from zeroconf import Zeroconf, ServiceBrowser

_SERVICE_TYPE   = "_mux-serial._tcp.local."
_DEFAULT_PORT   = 23200
_BROWSE_TIMEOUT = 5   # seconds to wait for mDNS discoveries
_AUTH_TIMEOUT   = 10  # seconds for server to respond to AUTH
_SETTINGS_FILE  = os.path.expanduser("~/.mux_serial_settings.json")

def _default_user():
    """Return saved username from settings, or fall back to system login."""
    try:
        import json
        with open(_SETTINGS_FILE) as f:
            saved = json.load(f).get("username", "").strip()
        if saved:
            return saved
    except (FileNotFoundError, Exception):
        pass
    return getpass.getuser()

# ─────────────────────────── mDNS discovery ──────────────────────────────────

class _Listener:
    def __init__(self):
        self.services = {}   # name -> ServiceInfo

    def add_service(self, zc, type_, name):
        info = zc.get_service_info(type_, name)
        if info:
            self.services[name] = info

    def remove_service(self, zc, type_, name):
        self.services.pop(name, None)

    def update_service(self, zc, type_, name):
        self.add_service(zc, type_, name)


def discover_servers(timeout=_BROWSE_TIMEOUT):
    """Browse mDNS for _mux-serial._tcp services. Returns list of ServiceInfo."""
    zc = Zeroconf()
    listener = _Listener()
    browser  = ServiceBrowser(zc, _SERVICE_TYPE, listener)
    print(f"Searching for mux servers ({timeout}s)...", file=sys.stderr)
    deadline = time.time() + timeout
    try:
        while time.time() < deadline:
            time.sleep(0.2)
    finally:
        browser.cancel()
        zc.close()
    return list(listener.services.values())


def resolve_by_name(friendly_name, timeout=_BROWSE_TIMEOUT):
    """Find the first server advertising the given friendly name."""
    for info in discover_servers(timeout):
        props = _decode_props(info)
        if props.get("name") == friendly_name:
            return info
    return None


def _info_to_addr(info):
    """Return (host_str, port) from a ServiceInfo."""
    import ipaddress
    addr_bytes = info.addresses[0] if info.addresses else None
    if addr_bytes:
        host = str(ipaddress.ip_address(addr_bytes))
    else:
        host = info.server.rstrip(".")
    return host, info.port


def _decode_props(info):
    return {k.decode(): v.decode() for k, v in info.properties.items()}


def _pick_server(servers):
    """Simple numbered picker for discovered servers."""
    print("\nAvailable mux servers:")
    for i, info in enumerate(servers):
        props = _decode_props(info)
        host, port = _info_to_addr(info)
        name   = props.get("name", info.name)
        device = props.get("device", "?")
        baud   = props.get("baud", "?")
        user   = props.get("user", "")
        auth   = " [password]" if props.get("auth") == "1" else ""
        owner  = f"  by {user}" if user else ""
        print(f"  [{i + 1}] {name}{auth}  —  {device} @ {baud}  ({host}:{port}){owner}")
    while True:
        try:
            raw = input(f"Enter number (1-{len(servers)}): ").strip()
            idx = int(raw) - 1
            if 0 <= idx < len(servers):
                return servers[idx]
        except (ValueError, KeyboardInterrupt):
            pass
        print("  Invalid choice, try again.")

# ─────────────────────────── auth handshake ───────────────────────────────────

def _auth_handshake(sock, user, password, timeout=_AUTH_TIMEOUT):
    """Send AUTH line and read server response. Raises ConnectionError on failure."""
    # user must not contain spaces
    safe_user = user.replace(' ', '_')
    msg = f"AUTH {safe_user} {password}\r\n".encode()
    sock.sendall(msg)

    # Read until '\n' with timeout
    buf = b''
    deadline = time.time() + timeout
    sock.settimeout(timeout)
    try:
        while b'\n' not in buf:
            remaining = deadline - time.time()
            if remaining <= 0:
                raise ConnectionError("Timeout waiting for auth response")
            chunk = sock.recv(64)
            if not chunk:
                raise ConnectionError("Server closed connection during auth")
            buf += chunk
    finally:
        sock.settimeout(None)

    resp = buf[:buf.index(b'\n')].rstrip(b'\r').decode('utf-8', errors='replace')
    if resp.startswith('ERR'):
        raise ConnectionError(f"Auth failed: {resp[4:].strip()}")
    if not resp.startswith('OK'):
        raise ConnectionError(f"Unexpected auth response: {resp!r}")

# ─────────────────────────── client core ─────────────────────────────────────

class MuxClient:
    def __init__(self, host, port=_DEFAULT_PORT, user=None, password=''):
        self.host     = host
        self.port     = port
        self.user     = user or getpass.getuser()
        self.password = password
        self.sock     = None
        self.term     = None

    @classmethod
    def from_name(cls, friendly_name, timeout=_BROWSE_TIMEOUT, user=None, password=''):
        """Factory: resolve a friendly mDNS name and return a MuxClient."""
        info = resolve_by_name(friendly_name, timeout)
        if not info:
            sys.exit(f"No mux server named '{friendly_name}' found on the network.")
        host, port = _info_to_addr(info)
        return cls(host, port, user=user, password=password)

    def connect(self):
        """Open TCP connection, authenticate, set up pexpect. Returns self.term."""
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.connect((self.host, self.port))
        _auth_handshake(self.sock, self.user, self.password)
        self.term = fdpexpect.fdspawn(
            self.sock.fileno(), encoding="utf-8", timeout=10
        )
        print(f"MUX > Connected as {self.user} to {self.host}:{self.port}",
              file=sys.stderr)
        return self.term

    def interact(self, escape=b"\x1d"):
        """Interactive console. ctrl+] exits."""
        print("MUX > Use ctrl+] to stop...\n", file=sys.stderr)
        stdin_fd = sys.stdin.fileno()
        old_attrs = None
        if _HAS_TERMIOS:
            try:
                old_attrs = termios.tcgetattr(stdin_fd)
                tty.setraw(stdin_fd)
                # setraw strips OPOST, breaking \n→\r\n and causing garbled output.
                # Re-enable output processing while keeping input raw.
                cooked_out = termios.tcgetattr(stdin_fd)
                cooked_out[1] |= termios.OPOST
                termios.tcsetattr(stdin_fd, termios.TCSANOW, cooked_out)
            except (termios.error, ValueError):
                old_attrs = None  # stdin is not a real terminal
        try:
            while True:
                readable, _, _ = select.select([self.sock, stdin_fd], [], [])
                if self.sock in readable:
                    data = self.sock.recv(4096)
                    if not data:
                        break
                    os.write(sys.stdout.fileno(), data)
                if stdin_fd in readable:
                    chunk = os.read(stdin_fd, 4096)
                    if not chunk:
                        break
                    if escape in chunk:
                        pre = chunk.split(escape, 1)[0]
                        if pre:
                            self.sock.sendall(pre)
                        break
                    self.sock.sendall(chunk)
        finally:
            if old_attrs is not None:
                termios.tcsetattr(stdin_fd, termios.TCSADRAIN, old_attrs)

    def close(self):
        print("\nMUX > Closing...", file=sys.stderr)
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        if self.sock:
            self.sock.close()
        print("MUX > Done! =)", file=sys.stderr)

# ─────────────────────────── CLI entry point ─────────────────────────────────

def main():
    ap = argparse.ArgumentParser(
        description="mux_serial client with mDNS discovery"
    )
    ap.add_argument("-n", "--name",     help="Friendly name of the server (mDNS lookup)")
    ap.add_argument("-H", "--host",     help="Server host/IP (skip mDNS)")
    ap.add_argument("-p", "--port",     type=int, default=_DEFAULT_PORT,
                    help=f"Server TCP port (default {_DEFAULT_PORT})")
    ap.add_argument("-t", "--timeout",  type=float, default=_BROWSE_TIMEOUT,
                    help=f"mDNS browse timeout in seconds (default {_BROWSE_TIMEOUT})")
    ap.add_argument("-u", "--user",     help="Your username (default: saved setting or system login)")
    ap.add_argument("-P", "--password", help="Server password (prompted if required and omitted)")
    opts = ap.parse_args()

    user     = opts.user or _default_user()
    password = opts.password or ''

    if opts.host:
        client = MuxClient(opts.host, opts.port, user=user, password=password)

    elif opts.name:
        info = resolve_by_name(opts.name, opts.timeout)
        if not info:
            sys.exit(f"No server named '{opts.name}' found.")
        host, port = _info_to_addr(info)
        props = _decode_props(info)
        if props.get("auth") == "1" and not password:
            password = getpass.getpass(f"Password for '{opts.name}': ")
        client = MuxClient(host, port, user=user, password=password)

    else:
        servers = discover_servers(opts.timeout)
        if not servers:
            sys.exit("No mux servers found on the network. "
                     "Is mux_server.py running?")
        if len(servers) == 1:
            info = servers[0]
            props = _decode_props(info)
            host, port = _info_to_addr(info)
            name  = props.get('name', '?')
            owner = props.get('user', '')
            owner_str = f"  by {owner}" if owner else ""
            print(f"Found one server: {name}  ({host}:{port}){owner_str}", file=sys.stderr)
            if props.get("auth") == "1" and not password:
                password = getpass.getpass(f"Password for '{name}': ")
        else:
            info = _pick_server(servers)
            props = _decode_props(info)
            host, port = _info_to_addr(info)
            if props.get("auth") == "1" and not password:
                name = props.get('name', '?')
                password = getpass.getpass(f"Password for '{name}': ")
        client = MuxClient(host, port, user=user, password=password)

    client.connect()
    try:
        client.interact()
    finally:
        client.close()


if __name__ == "__main__":
    main()
