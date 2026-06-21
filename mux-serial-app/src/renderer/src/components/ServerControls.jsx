import React, { useState, useEffect } from 'react'

const BAUDS = [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600, 1000000, 2000000]

export default function ServerControls({ onStart }) {
  const [ports,    setPorts]    = useState([])
  const [device,   setDevice]   = useState('')
  const [baud,     setBaud]     = useState(115200)
  const [name,     setName]     = useState('')
  const [port,     setPort]     = useState('')
  const [password, setPassword] = useState('')
  const [busy,     setBusy]     = useState(false)

  useEffect(() => {
    window.muxApi.listPorts().then(list => {
      setPorts(list)
      if (list.length > 0 && !device) setDevice(list[0].path)
    })
  }, [])

  const handleStart = async () => {
    setBusy(true)
    await onStart({ device, baud: Number(baud), name: name || device, port: port ? Number(port) : 0, password })
    setBusy(false)
    setName('')
    setPassword('')
  }

  return (
    <div className="panel controls-panel">
      <h3>Start Server</h3>

      <label className="field-label">Serial port
        <div className="input-row">
          <select className="input flex-1" value={device} onChange={e => setDevice(e.target.value)}>
            {ports.length === 0 && <option value="">No ports found</option>}
            {ports.map(p => <option key={p.path} value={p.path}>{p.path}{p.manufacturer ? ` — ${p.manufacturer}` : ''}</option>)}
          </select>
          <button className="btn-sm" onClick={() => window.muxApi.listPorts().then(list => { setPorts(list); if (list.length && !device) setDevice(list[0].path) })} title="Refresh">⟳</button>
        </div>
      </label>

      <label className="field-label">Baud rate
        <select className="input" value={baud} onChange={e => setBaud(e.target.value)}>
          {BAUDS.map(b => <option key={b} value={b}>{b}</option>)}
        </select>
      </label>

      <label className="field-label">Friendly name (mDNS)
        <input className="input" placeholder={device || 'my-device'} value={name} onChange={e => setName(e.target.value)} />
      </label>

      <label className="field-label">TCP port (blank = auto)
        <input className="input" placeholder="auto" value={port} onChange={e => setPort(e.target.value)} type="number" min="1" max="65535" />
      </label>

      <label className="field-label">Password (blank = no auth)
        <input className="input" type="password" placeholder="leave blank for open access" value={password} onChange={e => setPassword(e.target.value)} />
      </label>

      <button className="btn btn-primary btn-block" disabled={!device || busy} onClick={handleStart}>
        {busy ? 'Starting…' : 'Start Server'}
      </button>
    </div>
  )
}
