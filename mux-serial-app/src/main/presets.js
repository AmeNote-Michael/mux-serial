const fs = require('fs')
const path = require('path')
const os = require('os')

const PRESETS_FILE = path.join(os.homedir(), '.mux_serial_presets.json')
const PRESETS_TMP  = PRESETS_FILE + '.tmp'

function load() {
  try {
    const raw = fs.readFileSync(PRESETS_FILE, 'utf8')
    const data = JSON.parse(raw)
    const presets = (data.presets || []).map(p => ({
      name:   String(p.name),
      device: String(p.device),
      baud:   Number(p.baud),
    }))
    return presets
  } catch {
    return []
  }
}

function save(presets) {
  const data = JSON.stringify({ presets }, null, 2)
  fs.writeFileSync(PRESETS_TMP, data, 'utf8')
  fs.renameSync(PRESETS_TMP, PRESETS_FILE)
}

module.exports = { load, save }
