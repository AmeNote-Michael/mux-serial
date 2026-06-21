// Copyright (c) 2026 DBML Group Inc. — MIT License
// Author: Michael Loh (with Claude)
const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain } = require('electron')
const path   = require('path')
const { MuxServerManager } = require('./mux-server')
const ipcHandlers          = require('./ipc-handlers')

const IS_DEV = process.env.NODE_ENV === 'development' || !app.isPackaged

// Enforce a single app instance — second launch focuses the first window
if (!IS_DEV && !app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

let mainWindow = null
let tray       = null
let quitting   = false

// ── mux server ───────────────────────────────────────────────────────────────

const muxManager = new MuxServerManager((type, payload) => {
  const win = mainWindow
  if (win && !win.isDestroyed()) win.webContents.send(type, payload)
  if (type === 'status:update') updateTrayMenu(muxManager.getStatus())
})

// ── window ────────────────────────────────────────────────────────────────────

function createWindow() {
  mainWindow = new BrowserWindow({
    width:  1100,
    height: 720,
    minWidth: 800,
    minHeight: 540,
    title: 'Mux Serial',
    webPreferences: {
      preload:          path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration:  false,
    },
  })

  if (IS_DEV) {
    mainWindow.loadURL('http://localhost:5173')
    mainWindow.webContents.openDevTools()
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/dist/index.html'))
  }

  mainWindow.on('close', e => {
    if (!quitting) {
      e.preventDefault()
      mainWindow.hide()
      if (process.platform === 'darwin') app.dock.hide()
    }
  })
}

// ── tray ──────────────────────────────────────────────────────────────────────

function createTray() {
  const iconPath = path.join(__dirname, '../../assets/tray-icon.png')
  const icon = nativeImage.createFromPath(iconPath)
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon)
  tray.setToolTip('Mux Serial')
  updateTrayMenu([])
  tray.on('click', () => showWindow())
}

function showWindow() {
  if (!mainWindow) createWindow()
  if (process.platform === 'darwin') app.dock.show()
  mainWindow.show()
  mainWindow.focus()
}

function updateTrayMenu(statusOrArray) {
  const statuses = Array.isArray(statusOrArray) ? statusOrArray : (statusOrArray ? [statusOrArray] : [])
  const running  = statuses.filter(s => s.running)

  const serverItems = running.length === 0
    ? [{ label: 'No servers running', enabled: false }]
    : running.map(s => ({ label: `${s.mdnsName || s.device} :${s.tcpPort}`, enabled: false }))

  const menu = Menu.buildFromTemplate([
    { label: 'Show Mux Serial', click: showWindow },
    { type: 'separator' },
    ...serverItems,
    {
      label: 'Stop All Servers',
      enabled: running.length > 0,
      click: () => muxManager.stopAll().then(() => mainWindow?.webContents.send('status:update', [])).catch(() => {}),
    },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ])
  tray?.setContextMenu(menu)
}

// ── graceful shutdown ─────────────────────────────────────────────────────────

let cleanupDone = false

async function cleanup() {
  if (cleanupDone) return
  cleanupDone = true
  quitting = true
  try { await muxManager.stopAll() } catch {}
  if (tray) { try { tray.destroy() } catch {}; tray = null }
}

// ── app lifecycle ─────────────────────────────────────────────────────────────

// Focus existing window when a second instance tries to launch
app.on('second-instance', () => showWindow())

app.whenReady().then(() => {
  ipcHandlers.register(muxManager, () => mainWindow)
  createWindow()
  createTray()
})

app.on('before-quit', e => {
  if (cleanupDone) return      // second call after cleanup — let quit proceed
  e.preventDefault()
  cleanup().then(() => app.quit()).catch(() => app.quit())
})

app.on('activate', () => {
  if (!mainWindow || mainWindow.isDestroyed()) createWindow()
  else showWindow()
})

app.on('window-all-closed', () => {
  // Do not quit — tray keeps the app alive
})

// Catch OS-level signals so cleanup still runs when killed
process.on('SIGTERM', () => cleanup().then(() => process.exit(0)))
process.on('SIGINT',  () => cleanup().then(() => process.exit(0)))
