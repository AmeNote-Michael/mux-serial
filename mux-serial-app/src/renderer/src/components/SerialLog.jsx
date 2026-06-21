import React, { useEffect, useRef, useState } from 'react'

function fmtTime(ts) {
  return new Date(ts).toISOString().slice(11, 23)
}

const SERVER_COLORS = ['#4e9af1', '#f1a14e', '#4ef17a', '#f14e7a', '#c04ef1', '#f1e14e']

export default function SerialLog({ lines, servers }) {
  const bottomRef  = useRef(null)
  const scrollRef  = useRef(null)
  const [pinned,  setPinned]  = useState(true)
  const [showHex, setShowHex] = useState(false)

  const multiServer = servers && servers.length > 1

  const colorMap = {}
  if (servers) servers.forEach((s, i) => { colorMap[s.id] = SERVER_COLORS[i % SERVER_COLORS.length] })

  const nameMap = {}
  if (servers) servers.forEach(s => { nameMap[s.id] = s.mdnsName || s.device })

  useEffect(() => {
    if (pinned && bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'instant' })
    }
  }, [lines, pinned])

  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 8
    setPinned(atBottom)
  }

  const scrollToBottom = () => {
    setPinned(true)
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }

  return (
    <div className="log-panel">
      <div className="log-toolbar">
        <span className="log-title">Serial Log</span>
        <label className="toggle-label">
          <input type="checkbox" checked={showHex} onChange={e => setShowHex(e.target.checked)} /> Hex
        </label>
        {!pinned && (
          <button className="btn-sm" onClick={scrollToBottom}>↓ Follow</button>
        )}
      </div>

      <div className="log-scroll" ref={scrollRef} onScroll={onScroll}>
        {lines.length === 0 && <div className="log-empty muted">No data yet…</div>}
        {lines.map((line, i) => (
          <div key={i} className={`log-line ${line.direction}`}>
            <span className="log-ts">{fmtTime(line.ts)}</span>
            {multiServer && line.id && (
              <span className="log-server-tag" style={{ color: colorMap[line.id] || '#888' }}>
                {nameMap[line.id] || line.id}
              </span>
            )}
            <span className={`log-dir ${line.direction}`}>{line.direction === 'rx' ? '◀' : '▶'}</span>
            <span className="log-text">{showHex ? line.hex : line.text}</span>
            {line.source && <span className="log-src muted">[{line.source}]</span>}
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
    </div>
  )
}
