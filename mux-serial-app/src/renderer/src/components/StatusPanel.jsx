import React, { useState, useEffect } from 'react'

function fmtUptime(ms) {
  if (!ms) return '—'
  const s = Math.floor(ms / 1000)
  const m = Math.floor(s / 60)
  const h = Math.floor(m / 60)
  if (h) return `${h}h ${m % 60}m`
  if (m) return `${m}m ${s % 60}s`
  return `${s}s`
}

function ClientRow({ client, activityKey }) {
  return (
    <div className="client-row">
      <span
        key={activityKey}
        className="client-dot"
        style={{ background: client.color || '#888' }}
        data-active={activityKey > 0 ? '' : undefined}
      />
      <code className="client-name" style={{ color: client.color }}>
        {client.user ? `${client.user}@${client.address}` : client.address}
      </code>
      <span className="muted client-dur">{fmtUptime(Date.now() - client.connectedAt)}</span>
    </div>
  )
}

function ServerCard({ status, onStop, activityMap }) {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setTick(n => n + 1), 1000)
    return () => clearInterval(t)
  }, [])

  const { id, running, serialState, device, baud, tcpPort, uptimeMs, clients, mdnsName, mdnsOk } = status

  const stateLabel = !running ? 'Stopped' : serialState === 'connected' ? 'Connected' : 'Waiting for device'
  const stateClass = !running ? 'state-stopped' : serialState === 'connected' ? 'state-connected' : 'state-waiting'

  const handleStop = () => {
    const n = clients?.length ?? 0
    if (n > 0 && !window.confirm(`${n} client${n > 1 ? 's' : ''} connected. Stop server "${mdnsName}"?`)) return
    onStop(id)
  }

  return (
    <div className="server-card">
      <div className="server-card-header">
        <span className="server-name" title={mdnsName}>{mdnsName || device}</span>
        <div className={`state-badge ${stateClass}`}>{stateLabel}</div>
      </div>

      <div className="status-row"><span>Device</span><code>{device}</code></div>
      <div className="status-row"><span>Baud</span><code>{baud}</code></div>
      <div className="status-row"><span>TCP</span><code>:{tcpPort}</code></div>
      {!mdnsOk && <div className="warn-badge">mDNS unavailable</div>}
      <div className="status-row"><span>Uptime</span><span>{fmtUptime((uptimeMs || 0) + tick * 0)}</span></div>

      <div className="client-section">
        <div className="client-section-header">
          <span className="field-label">Clients ({clients?.length ?? 0})</span>
        </div>
        {!clients?.length
          ? <p className="muted no-clients">No clients connected</p>
          : clients.map(c => {
              const key = c.user ? `${c.user}@${c.address}` : c.address
              return <ClientRow key={key} client={c} activityKey={activityMap?.[key] ?? 0} />
            })
        }
      </div>

      <button className="btn btn-danger btn-block btn-sm-pad" onClick={handleStop}>
        Stop Server
      </button>
    </div>
  )
}

export default function StatusPanel({ servers, onStop, activityMap }) {
  if (!servers || servers.length === 0) {
    return (
      <div className="panel status-panel">
        <h3>Running Servers</h3>
        <p className="muted">No servers running</p>
      </div>
    )
  }

  return (
    <div className="panel status-panel">
      <h3>Running Servers ({servers.length})</h3>
      {servers.map(s => (
        <ServerCard key={s.id} status={s} onStop={onStop} activityMap={activityMap} />
      ))}
    </div>
  )
}
