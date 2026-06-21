const { SerialPort } = require('serialport')
const os = require('os')

async function listPorts() {
  const all = await SerialPort.list()
  const platform = os.platform()

  return all.filter(p => {
    if (platform === 'darwin') return p.path.includes('/dev/cu.')
    if (platform === 'linux')  return /\/dev\/tty(ACM|USB)/.test(p.path)
    return true  // Windows: return all COM ports
  }).map(p => ({
    path:         p.path,
    manufacturer: p.manufacturer || '',
    serialNumber: p.serialNumber || '',
  }))
}

module.exports = { listPorts }
