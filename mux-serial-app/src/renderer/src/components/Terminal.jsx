import React, { useState, useEffect, useMemo, useRef } from 'react'

// Strip ANSI escape sequences (colors, cursor movement, etc.)
function stripAnsi(s) {
  return s
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')   // CSI sequences: ESC [ ... letter
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '')  // OSC sequences
    .replace(/\x1b./g, '')                               // any other ESC + char
}

// Convert a stream of log entries into terminal display lines.
// rx data is accumulated and split on real newlines so chunks align correctly.
function buildTermLines(logLines, colorMap) {
  const result = []
  let rxBuf = ''  // incomplete rx line (no \n yet)

  for (const log of logLines) {
    // Normalise line endings: \r\n → \n, bare \r → \n
    const raw = stripAnsi(
      log.text.replace(/\r\n/g, '\n').replace(/\r(?!\n)/g, '\n')
    )

    if (log.direction === 'rx') {
      const parts = (rxBuf + raw).split('\n')
      rxBuf = parts.pop() ?? ''   // last element: incomplete line
      for (const part of parts) {
        result.push({ type: 'rx', text: part })
      }
    } else {
      // Flush any buffered partial rx line before showing tx
      if (rxBuf) {
        result.push({ type: 'rx', text: rxBuf })
        rxBuf = ''
      }
      const { source } = log
      const color = source && source !== 'App' ? (colorMap[source] ?? null) : null
      const text = raw.replace(/\n$/, '')
      result.push({
        type: (!source || source === 'App') ? 'tx-self' : 'tx-peer',
        text,
        color,
        source,
      })
    }
  }

  // Trailing incomplete line — show with blinking cursor
  if (rxBuf) result.push({ type: 'rx', text: rxBuf, partial: true })
  return result
}

export default function Terminal({ lines, servers, onWrite, fontSize, colorMap }) {
  const [input,      setInput]      = useState('')
  const [selectedId, setSelectedId] = useState(null)
  const [history,    setHistory]    = useState([])
  const [historyIdx, setHistoryIdx] = useState(-1)
  const [pinned,     setPinned]     = useState(true)

  const bottomRef = useRef(null)
  const scrollRef = useRef(null)
  const inputRef  = useRef(null)

  // Auto-select first running server
  useEffect(() => {
    if (servers?.length > 0) {
      setSelectedId(prev =>
        prev && servers.find(s => s.id === prev) ? prev : servers[0].id
      )
    } else {
      setSelectedId(null)
    }
  }, [servers])

  // Auto-scroll to bottom when pinned
  useEffect(() => {
    if (pinned) bottomRef.current?.scrollIntoView({ behavior: 'instant' })
  }, [lines, pinned])

  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    setPinned(el.scrollHeight - el.scrollTop - el.clientHeight < 8)
  }

  const send = () => {
    if (!input || !selectedId) return
    onWrite(selectedId, input + '\r\n')
    setHistory(h => [input, ...h.slice(0, 49)])
    setHistoryIdx(-1)
    setInput('')
  }

  const onKeyDown = e => {
    if (e.key === 'Enter') {
      send()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      const next = Math.min(historyIdx + 1, history.length - 1)
      setHistoryIdx(next)
      setInput(history[next] ?? '')
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      const next = Math.max(historyIdx - 1, -1)
      setHistoryIdx(next)
      setInput(next === -1 ? '' : history[next])
    } else if (e.key === 'c' && e.ctrlKey) {
      e.preventDefault()
      if (selectedId) onWrite(selectedId, '\x03')
    }
  }

  const termLines = useMemo(
    () => buildTermLines(lines, colorMap),
    [lines, colorMap]
  )

  const canSend = !!input && !!selectedId

  return (
    <div className="terminal-panel" style={{ '--term-fs': `${fontSize}px` }}>

      {/* ── toolbar ─────────────────────────────────────────────────────── */}
      <div className="term-toolbar">
        <span className="term-label">Terminal</span>

        {servers?.length > 1 && (
          <select
            className="term-server-select"
            value={selectedId || ''}
            onChange={e => setSelectedId(e.target.value)}
          >
            {servers.map(s => (
              <option key={s.id} value={s.id}>{s.mdnsName || s.device}</option>
            ))}
          </select>
        )}

        {!pinned && (
          <button
            className="term-follow-btn"
            onClick={() => {
              setPinned(true)
              bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
            }}
          >
            ↓ Follow
          </button>
        )}
      </div>

      {/* ── output ──────────────────────────────────────────────────────── */}
      <div
        className="term-output"
        ref={scrollRef}
        onScroll={onScroll}
        onClick={() => inputRef.current?.focus()}
      >
        {termLines.length === 0 && (
          <span className="term-placeholder">
            No data yet — start a server and connect a device
          </span>
        )}

        {termLines.map((line, i) => {
          if (line.type === 'rx') {
            return (
              <div key={i} className="term-line">
                {line.text || ' '}
                {line.partial && <span className="term-cursor">▌</span>}
              </div>
            )
          }
          if (line.type === 'tx-self') {
            return (
              <div key={i} className="term-line term-tx-self">
                <span className="term-tx-arrow">▶</span>
                {line.text}
              </div>
            )
          }
          // tx-peer (from another connected client)
          return (
            <div key={i} className="term-line term-tx-peer" style={line.color ? { color: line.color } : {}}>
              <span className="term-tx-arrow">▶</span>
              <span className="term-tx-source">[{line.source}]</span>
              {line.text}
            </div>
          )
        })}

        <div ref={bottomRef} />
      </div>

      {/* ── input bar ───────────────────────────────────────────────────── */}
      <div className="term-input-bar">
        {servers?.length > 1 && (
          <select
            className="term-server-select"
            value={selectedId || ''}
            onChange={e => setSelectedId(e.target.value)}
          >
            {servers.map(s => (
              <option key={s.id} value={s.id}>{s.mdnsName || s.device}</option>
            ))}
          </select>
        )}

        <span className="term-prompt">{'>'}</span>

        <input
          ref={inputRef}
          className="term-input"
          placeholder={
            selectedId
              ? '↑↓ history · Enter to send · Ctrl+C'
              : 'Start a server first…'
          }
          value={input}
          disabled={!selectedId}
          onChange={e => { setInput(e.target.value); setHistoryIdx(-1) }}
          onKeyDown={onKeyDown}
          autoFocus
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
        />

        <button
          className="term-send-btn"
          disabled={!canSend}
          onClick={send}
        >
          Send
        </button>
      </div>
    </div>
  )
}
