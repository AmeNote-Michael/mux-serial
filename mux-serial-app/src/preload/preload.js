const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('muxApi', {
  // Settings
  loadSettings:    ()       => ipcRenderer.invoke('settings:load'),
  saveSettings:    (s)      => ipcRenderer.invoke('settings:save', s),

  // Presets
  loadPresets:     ()       => ipcRenderer.invoke('presets:load'),
  savePresets:     (list)   => ipcRenderer.invoke('presets:save', list),

  // Ports
  listPorts:       ()       => ipcRenderer.invoke('ports:list'),

  // Server — status:get returns ServerStatus[]
  startServer:     (config)      => ipcRenderer.invoke('server:start', config),
  stopServer:      (id)          => ipcRenderer.invoke('server:stop', id),
  getStatus:       ()            => ipcRenderer.invoke('status:get'),
  getLogSnapshot:  (id)          => ipcRenderer.invoke('log:getSnapshot', id),
  writeToSerial:   (id, data)    => ipcRenderer.invoke('serial:write', id, data),

  // Push subscriptions — return an unsubscribe function
  onStatusUpdate:       (fn) => sub('status:update', fn),
  onLogLines:           (fn) => sub('log:lines', fn),
  onClientConnected:    (fn) => sub('client:connected', fn),
  onClientDisconnected: (fn) => sub('client:disconnected', fn),
  onSerialConnected:    (fn) => sub('serial:connected', fn),
  onSerialDisconnected: (fn) => sub('serial:disconnected', fn),
  onToast:              (fn) => sub('notify:toast', fn),
})

function sub(channel, fn) {
  const handler = (_e, payload) => fn(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}
