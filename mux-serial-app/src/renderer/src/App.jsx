import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import IdentityPanel  from './components/IdentityPanel'
import StatusPanel    from './components/StatusPanel'
import ServerControls from './components/ServerControls'
import PresetList     from './components/PresetList'
import Terminal       from './components/Terminal'
import Notifications  from './components/Notifications'

const DISPLAY_MAX    = 500
const ACTIVITY_MS    = 900   // how long the activity dot stays lit

export default function App() {
  const [servers,      setServers]      = useState([])
  const [presets,      setPresets]      = useState([])
  const [logLines,     setLogLines]     = useState([])
  const [toasts,       setToasts]       = useState([])
  const [username,     setUsername]     = useState('')
  const [theme,        setTheme]        = useState('dark')
  const [fontSize,     setFontSize]     = useState(12)
  const [activityMap,  setActivityMap]  = useState({})  // clientKey → counter
  const activityTimers = useRef({})   // clientKey → timeoutId

  // Apply theme to <html>
  useEffect(() => {
    document.documentElement.className = `theme-${theme}`
  }, [theme])

  // Build colorMap for terminal from all connected clients
  const colorMap = useMemo(() => {
    const map = {}
    for (const srv of servers) {
      for (const c of (srv.clients || [])) {
        const key = c.user ? `${c.user}@${c.address}` : c.address
        map[key] = c.color
      }
    }
    return map
  }, [servers])

  // ── initial load ────────────────────────────────────────────────────────────
  useEffect(() => {
    window.muxApi.getStatus().then(setServers)
    window.muxApi.loadPresets().then(setPresets)
    window.muxApi.loadSettings().then(s => {
      setUsername(s.username || '')
      if (s.theme)    setTheme(s.theme)
      if (s.fontSize) setFontSize(s.fontSize)
    })
    window.muxApi.getLogSnapshot().then(lines => setLogLines(lines.slice(-DISPLAY_MAX)))

    const unsubs = [
      window.muxApi.onStatusUpdate(s => {
        setServers(prev => {
          const idx = prev.findIndex(x => x.id === s.id)
          if (!s.running) return prev.filter(x => x.id !== s.id)
          if (idx === -1) return [...prev, s]
          const next = [...prev]; next[idx] = s; return next
        })
      }),
      window.muxApi.onLogLines(lines => {
        setLogLines(prev => {
          const next = [...prev, ...lines]
          return next.length > DISPLAY_MAX ? next.slice(-DISPLAY_MAX) : next
        })
        // Update client activity indicators
        lines.forEach(line => {
          const keys = []
          if (line.direction === 'rx') {
            // All clients of this server receive the broadcast
            // We'll flash all client keys for this server id in the setServers callback
            // Signal via a special synthetic key
            keys.push(`__rx__${line.id}`)
          } else if (line.direction === 'tx' && line.source && line.source !== 'App') {
            keys.push(line.source)
          }
          keys.forEach(k => flashActivity(k))
        })
      }),
      window.muxApi.onToast(t => addToast(t)),
    ]
    return () => unsubs.forEach(u => u())
  }, [])

  // Flash an activity key for ACTIVITY_MS ms
  const flashActivity = useCallback(key => {
    clearTimeout(activityTimers.current[key])
    setActivityMap(prev => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }))
    activityTimers.current[key] = setTimeout(() => {
      setActivityMap(prev => {
        const next = { ...prev }; delete next[key]; return next
      })
    }, ACTIVITY_MS)
  }, [])

  const addToast = useCallback(t => {
    const id = Date.now() + Math.random()
    setToasts(prev => [...prev, { ...t, id }])
    setTimeout(() => setToasts(prev => prev.filter(x => x.id !== id)), 4000)
  }, [])

  const savePresets = useCallback(async list => {
    await window.muxApi.savePresets(list)
    setPresets(list)
  }, [])

  const startServer = useCallback(async config => {
    const res = await window.muxApi.startServer(config)
    if (!res.ok) addToast({ level: 'error', message: res.error || 'Failed to start server' })
    else window.muxApi.getStatus().then(setServers)
    return res
  }, [addToast])

  const stopServer = useCallback(async id => {
    await window.muxApi.stopServer(id)
    setServers(prev => prev.filter(s => s.id !== id))
  }, [])

  const writeToSerial = useCallback((id, data) => {
    window.muxApi.writeToSerial(id, data)
  }, [])

  const changeUsername = useCallback(async val => {
    setUsername(val)
    await window.muxApi.saveSettings({ username: val })
  }, [])

  const changeTheme = useCallback(async t => {
    setTheme(t)
    const s = await window.muxApi.loadSettings()
    await window.muxApi.saveSettings({ ...s, theme: t })
  }, [])

  const changeFontSize = useCallback(async delta => {
    setFontSize(prev => {
      const next = Math.min(24, Math.max(8, prev + delta))
      window.muxApi.loadSettings().then(s => window.muxApi.saveSettings({ ...s, fontSize: next }))
      return next
    })
  }, [])

  const anyRunning = servers.length > 0

  // Build per-server activityMap for rx: map __rx__<id> activity to all clients of that server
  const enrichedActivityMap = { ...activityMap }
  for (const srv of servers) {
    const rxKey = `__rx__${srv.id}`
    if (activityMap[rxKey]) {
      for (const c of (srv.clients || [])) {
        const ck = c.user ? `${c.user}@${c.address}` : c.address
        enrichedActivityMap[ck] = Math.max(enrichedActivityMap[ck] ?? 0, activityMap[rxKey])
      }
    }
  }

  return (
    <div className="app">
      <header className="app-header">
        <span className="app-title">Mux Serial</span>
        <span className="app-subtitle">DBML Group Inc.</span>
        <div className="header-spacer" />
        <div className="header-controls">
          <button
            className="btn-icon"
            title="Decrease font size"
            onClick={() => changeFontSize(-1)}
          >A−</button>
          <span className="font-size-label">{fontSize}px</span>
          <button
            className="btn-icon"
            title="Increase font size"
            onClick={() => changeFontSize(+1)}
          >A+</button>
          <button
            className={`btn-icon theme-toggle ${theme}`}
            title="Toggle light/dark mode"
            onClick={() => changeTheme(theme === 'dark' ? 'light' : 'dark')}
          >
            {theme === 'dark' ? '☀' : '☽'}
          </button>
        </div>
      </header>

      <div className="app-body">
        <aside className="sidebar">
          <IdentityPanel username={username} onUsernameChange={changeUsername} />

          {anyRunning
            ? <StatusPanel servers={servers} onStop={stopServer} activityMap={enrichedActivityMap} />
            : <PresetList presets={presets} onSave={savePresets} onStart={startServer} />
          }

          <ServerControls onStart={startServer} />
        </aside>

        <main className="main-content">
          <Terminal
            lines={logLines}
            servers={servers}
            onWrite={writeToSerial}
            fontSize={fontSize}
            colorMap={colorMap}
          />
        </main>
      </div>

      <Notifications toasts={toasts} />
    </div>
  )
}
