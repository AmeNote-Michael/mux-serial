const fs   = require('fs')
const path = require('path')
const os   = require('os')

const SETTINGS_FILE = path.join(os.homedir(), '.mux_serial_settings.json')
const DEFAULTS = { username: '', theme: 'dark', fontSize: 12 }

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'))
    return { ...DEFAULTS, ...raw }
  } catch {
    return { ...DEFAULTS }
  }
}

function save(settings) {
  const tmp = SETTINGS_FILE + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify({ ...DEFAULTS, ...settings }, null, 2))
  fs.renameSync(tmp, SETTINGS_FILE)
}

module.exports = { load, save }
