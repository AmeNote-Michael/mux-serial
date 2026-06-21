const { ipcMain } = require('electron')
const presets      = require('./presets')
const settings     = require('./settings')
const { listPorts } = require('./port-lister')

function register(muxManager, getWindow) {
  ipcMain.handle('presets:load',  ()           => presets.load())
  ipcMain.handle('presets:save',  (_e, list)   => presets.save(list))
  ipcMain.handle('settings:load', ()           => settings.load())
  ipcMain.handle('settings:save', (_e, s)      => settings.save(s))
  ipcMain.handle('ports:list',    ()           => listPorts())

  ipcMain.handle('server:start', async (_e, config) => {
    try {
      // Merge saved username if caller didn't provide one
      if (!config.username) {
        const s = settings.load()
        config.username = s.username || ''
      }
      return await muxManager.start(config)
    } catch (err) {
      return { ok: false, error: err.message }
    }
  })

  ipcMain.handle('server:stop',        (_e, id)       => muxManager.stop(id))   // already async
  ipcMain.handle('status:get',         ()             => muxManager.getStatus())
  ipcMain.handle('log:getSnapshot',    (_e, id)       => muxManager.getRingBuffer(id))
  ipcMain.handle('serial:write',       (_e, id, data) => muxManager.writeToSerial(id, data))
}

module.exports = { register }
