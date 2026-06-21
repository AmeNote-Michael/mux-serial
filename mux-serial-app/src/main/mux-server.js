const net            = require('net')
const { SerialPort } = require('serialport')
const { MdnsAdvertiser } = require('./mdns-advertiser')

const RECONNECT_MS = 2000
const RING_MAX     = 2000
const BATCH_MS     = 16

const CLIENT_COLORS = [
  '#f87171', '#fb923c', '#fbbf24', '#4ade80',
  '#34d399', '#22d3ee', '#818cf8', '#c084fc', '#f472b6',
]

// ── single server instance ────────────────────────────────────────────────────

class ServerInstance {
  constructor(id, onEvent) {
    this._id        = id
    this._onEvent   = onEvent
    this._serial    = null
    this._server    = null
    this._mdns      = new MdnsAdvertiser()
    this._clients   = new Map()
    this._authSocks = new Map()   // sock → authTimeoutId  (pre-auth connections)
    this._reconnectTimer = null
    this._startedAt = null
    this._config    = null
    this._tcpPort   = null
    this._ringBuffer  = []
    this._pendingBatch = []
    this._batchTimer  = null
    this._colorIdx  = 0
  }

  writeToSerial(data) {
    if (!this._serial) return false
    try {
      const buf = Buffer.from(data, 'utf8')
      this._serial.write(buf)
      this._logLine('tx', buf, 'App')
      return true
    } catch { return false }
  }

  async start({ device, baud, name, port = 0, password = '', username = '' }) {
    if (this._server) throw new Error('Already running')
    this._config = { device, baud, name, password, username }
    this._startedAt = Date.now()

    await new Promise((resolve, reject) => {
      this._server = net.createServer(sock => this._onClientConnect(sock))
      this._server.on('error', reject)
      this._server.listen(port, '0.0.0.0', () => {
        this._tcpPort = this._server.address().port
        resolve()
      })
    })

    this._mdns.start(name, this._tcpPort, device, baud, !!password, username)
    this._tryOpenSerial()
    this._emit('status:update', this.getStatus())
    return { ok: true, port: this._tcpPort }
  }

  async stop() {
    // Stop reconnect loop immediately
    clearInterval(this._reconnectTimer)
    this._reconnectTimer = null

    // Cancel any pending log batch
    if (this._batchTimer) { clearTimeout(this._batchTimer); this._batchTimer = null }

    // Unregister mDNS
    this._mdns.stop()

    // Kill auth-pending sockets and their timeouts
    for (const [sock, tid] of this._authSocks) {
      clearTimeout(tid)
      try { sock.destroy() } catch {}
    }
    this._authSocks.clear()

    // Kill authenticated client sockets
    for (const [sock] of this._clients) { try { sock.destroy() } catch {} }
    this._clients.clear()

    // Close serial port (async — wait for fd to release)
    await this._closeSerialAsync()

    // Close TCP server (async — resolves once all connections drained)
    await new Promise(resolve => {
      if (!this._server) { resolve(); return }
      const srv = this._server
      this._server = null
      try { srv.close(resolve) } catch { resolve() }
    })

    this._startedAt = null
    this._tcpPort   = null
    this._config    = null
    this._emit('status:update', this.getStatus())
  }

  getStatus() {
    const running = !!this._server
    return {
      id:          this._id,
      running,
      serialState: !running ? 'stopped' : this._serial ? 'connected' : 'waiting',
      device:      this._config?.device  ?? null,
      baud:        this._config?.baud    ?? null,
      name:        this._config?.name    ?? null,
      tcpPort:     this._tcpPort,
      uptimeMs:    this._startedAt ? Date.now() - this._startedAt : null,
      clients:     [...this._clients.values()],
      mdnsName:    this._config?.name    ?? null,
      mdnsOk:      this._mdns.available,
    }
  }

  getRingBuffer() { return [...this._ringBuffer] }

  // ── serial ──────────────────────────────────────────────────────────────────

  _tryOpenSerial() {
    if (!this._config || this._serial) return   // already open
    const { device, baud } = this._config
    try {
      const sp = new SerialPort({ path: device, baudRate: baud, autoOpen: false })
      sp.open(err => {
        if (err) { this._armReconnect(); return }
        this._serial = sp
        clearInterval(this._reconnectTimer)
        this._reconnectTimer = null
        sp.on('data',  data => this._onSerialData(data))
        sp.on('error', err  => { this._closeSerial(err.message); this._armReconnect() })
        sp.on('close', ()   => { this._closeSerial('closed');    this._armReconnect() })
        this._emit('serial:connected', { id: this._id, device, baud })
        this._emit('status:update', this.getStatus())
        this._emit('notify:toast', { level: 'success', message: `${this._config.name}: serial connected` })
      })
    } catch { this._armReconnect() }
  }

  _closeSerial(reason) {
    if (!this._serial) return
    const sp = this._serial
    this._serial = null
    try { sp.removeAllListeners(); sp.close() } catch {}
    if (reason !== 'stopped') {
      this._emit('serial:disconnected', { id: this._id, device: this._config?.device, reason })
      this._emit('status:update', this.getStatus())
      this._emit('notify:toast', { level: 'warning', message: `${this._config?.name}: serial disconnected` })
    }
  }

  _closeSerialAsync() {
    return new Promise(resolve => {
      if (!this._serial) { resolve(); return }
      const sp = this._serial
      this._serial = null
      try {
        sp.removeAllListeners()
        sp.close(resolve)
      } catch { resolve() }
    })
  }

  _armReconnect() {
    if (this._reconnectTimer || !this._server) return
    this._reconnectTimer = setInterval(() => this._tryOpenSerial(), RECONNECT_MS)
  }

  // ── TCP / auth ───────────────────────────────────────────────────────────────

  _onClientConnect(sock) {
    let buf = ''
    const authTimeout = setTimeout(() => {
      this._authSocks.delete(sock)
      try { sock.write('ERR timeout\r\n'); sock.destroy() } catch {}
    }, 10000)
    this._authSocks.set(sock, authTimeout)

    const finishAuth = () => {
      clearTimeout(authTimeout)
      this._authSocks.delete(sock)
    }

    const onAuthData = (chunk) => {
      buf += chunk.toString('binary')
      const nl = buf.indexOf('\n')
      if (nl === -1) return
      sock.off('data', onAuthData)
      finishAuth()
      const line = buf.slice(0, nl).replace(/\r$/, '')
      const parts = line.split(' ')
      if (parts[0] !== 'AUTH' || parts.length < 2) {
        try { sock.write('ERR protocol error\r\n'); sock.destroy() } catch {}
        return
      }
      const user     = parts[1] || 'unknown'
      const password = parts[2] || ''
      const required = this._config?.password || ''
      if (required && password !== required) {
        this._emit('notify:toast', { level: 'warning', message: `Auth rejected: ${user}@${sock.remoteAddress} on ${this._config?.name}` })
        try { sock.write('ERR unauthorized\r\n'); sock.destroy() } catch {}
        return
      }
      try { sock.write('OK\r\n') } catch { sock.destroy(); return }
      this._addClient(sock, user)
    }

    sock.on('data', onAuthData)
    sock.on('error', () => { finishAuth(); try { sock.destroy() } catch {} })
    sock.on('close', () => finishAuth())
  }

  _addClient(sock, user) {
    const color = CLIENT_COLORS[this._colorIdx % CLIENT_COLORS.length]
    this._colorIdx++
    const info = { address: sock.remoteAddress, port: sock.remotePort, user, connectedAt: Date.now(), color }
    this._clients.set(sock, info)
    this._emit('client:connected', { id: this._id, ...info })
    this._emit('status:update', this.getStatus())
    sock.on('data', data => {
      this._logLine('tx', data, `${user}@${sock.remoteAddress}`)
      if (this._serial) { try { this._serial.write(data) } catch {} }
    })
    sock.on('close', () => {
      const dur = Date.now() - (this._clients.get(sock)?.connectedAt ?? Date.now())
      this._clients.delete(sock)
      this._emit('client:disconnected', { id: this._id, ...info, durationMs: dur })
      this._emit('status:update', this.getStatus())
    })
    sock.on('error', () => { try { sock.destroy() } catch {} })
  }

  _broadcast(data) {
    for (const [sock] of this._clients) {
      try { sock.write(data) } catch { this._clients.delete(sock) }
    }
  }

  // ── logging ──────────────────────────────────────────────────────────────────

  _onSerialData(data) {
    this._broadcast(data)
    this._logLine('rx', data, null)
  }

  _logLine(direction, data, source) {
    const line = {
      id:        this._id,
      ts:        Date.now(),
      direction,
      hex:       data.toString('hex'),
      text:      data.toString('utf8').replace(/[^\x20-\x7e\t\r\n]/g, '.'),
      source:    source || null,
    }
    this._ringBuffer.push(line)
    if (this._ringBuffer.length > RING_MAX) this._ringBuffer.shift()
    this._pendingBatch.push(line)
    if (!this._batchTimer) {
      this._batchTimer = setTimeout(() => {
        this._emit('log:lines', this._pendingBatch.splice(0))
        this._batchTimer = null
      }, BATCH_MS)
    }
  }

  _emit(type, payload) { this._onEvent(type, payload) }
}

// ── multi-server manager ──────────────────────────────────────────────────────

class MuxServerManager {
  constructor(onEvent) {
    this._onEvent  = onEvent
    this._servers  = new Map()   // id → ServerInstance
    this._nextId   = 1
  }

  async start(config) {
    // Reject if this device is already served by a running instance
    for (const srv of this._servers.values()) {
      if (srv._config?.device === config.device) {
        return { ok: false, error: `"${config.device}" is already in use by server "${srv._config.name}". Connect as a client instead.` }
      }
    }
    const id = String(this._nextId++)
    const inst = new ServerInstance(id, (type, payload) => this._onEvent(type, payload))
    this._servers.set(id, inst)
    try {
      const result = await inst.start(config)
      return { ...result, id }
    } catch (err) {
      this._servers.delete(id)
      throw err
    }
  }

  async stop(id) {
    const inst = this._servers.get(id)
    if (!inst) return
    this._servers.delete(id)
    await inst.stop()
  }

  async stopAll() {
    await Promise.all([...this._servers.keys()].map(id => this.stop(id)))
  }

  getStatus() {
    return [...this._servers.values()].map(s => s.getStatus())
  }

  getRingBuffer(id) {
    if (id) return this._servers.get(id)?.getRingBuffer() ?? []
    const all = []
    for (const s of this._servers.values()) all.push(...s.getRingBuffer())
    return all.sort((a, b) => a.ts - b.ts)
  }

  writeToSerial(id, data) {
    return this._servers.get(id)?.writeToSerial(data) ?? false
  }
}

module.exports = { MuxServerManager }
