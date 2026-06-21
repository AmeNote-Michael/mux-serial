#! /usr/bin/env python3
# Copyright (c) 2026 DBML Group Inc. — MIT License
# Author: Michael Loh (with Claude)
# Serial port multiplexer over TCP -- timestamping logger.

import sys
import socket
import time
import argparse
import logging
import logging.handlers

parser = argparse.ArgumentParser(description='Timestamping logger for mux server')
parser.add_argument('-p', '--port', dest='port', type=int, default=23200,
                    help='Host (TCP) port')
parser.add_argument('-H', '--host', dest='host', default='localhost',
                    help='Server host')
parser.add_argument('-f', '--file', dest='file', help='Output file')
parser.add_argument('-s', '--syslog', dest='syslog', action='store_true',
                    help='Log to syslog (info)')
parser.add_argument('-l', '--line-based', dest='line_based', action='store_true',
                    help='Log lines (instead of characters)')
opts = parser.parse_args()


log_file = None
mux_logger = None

if opts.file:
    log_file = open(opts.file, 'w')
    print('MUX > Logging output to', opts.file, file=sys.stderr)

    def write(x):
        sys.stdout.write(x)
        log_file.write(x)

elif opts.syslog:
    mux_logger = logging.getLogger('MuxLogger')
    mux_logger.setLevel(logging.INFO)
    # /dev/log doesn't exist on macOS; use the local UDP syslog socket.
    try:
        handler = logging.handlers.SysLogHandler(address='/var/run/syslog')
    except OSError:
        handler = logging.handlers.SysLogHandler(address=('localhost', 514))
    mux_logger.addHandler(handler)

    def write(x):
        mux_logger.info(x)

else:
    def write(x):
        sys.stdout.write(x)


server_address = (opts.host, opts.port)
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.connect(server_address)

print('MUX > Connected to %s:%d' % server_address, file=sys.stderr)
print('MUX > format: [date time elapsed delta] line', file=sys.stderr)
print('MUX > Use ctrl+c to stop...\n', file=sys.stderr)

base_t = 0
prev_t = 0
newline = True
current_line = ''

while True:
    try:
        raw = s.recv(1)
        if not raw:
            break  # server closed
        x = raw.decode('utf-8', errors='replace')

        if x == '\r':
            continue

        if not base_t:
            base_t = time.time()

        if newline:
            line_t = time.time()
            date = time.localtime(line_t)
            elapsed = line_t - base_t
            delta = elapsed - prev_t
            if not opts.syslog:
                write('[%04d-%02d-%02d %02d:%02d:%02d %4.3f %4.3f] '
                      % (date.tm_year, date.tm_mon, date.tm_mday,
                         date.tm_hour, date.tm_min, date.tm_sec,
                         elapsed, delta))
            prev_t = elapsed
            newline = False

        if not opts.line_based:
            write(x)

        current_line += x

        if x == '\n':
            if opts.line_based:
                write(current_line)
            newline = True
            current_line = ''

        sys.stdout.flush()

    except KeyboardInterrupt:
        break
    except Exception:
        break

print('\nMUX > Closing...', file=sys.stderr)
s.close()
if log_file:
    log_file.close()
print('MUX > Done! =)', file=sys.stderr)
