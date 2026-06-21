const Bonjour = require('bonjour-service')
const os      = require('os')

class MdnsAdvertiser {
  constructor() {
    this._bonjour = null
    this._service = null
    this._available = false
  }

  start(friendlyName, tcpPort, device, baud, hasPassword = false, username = '') {
    try {
      this._bonjour = new Bonjour.Bonjour()
      const safeName = friendlyName.replace(/\./g, '-')
      const txt = {
        name:   friendlyName,
        device,
        baud:   String(baud),
        user:   username || os.userInfo().username,
      }
      if (hasPassword) txt.auth = '1'
      this._service = this._bonjour.publish({
        name: safeName,
        type: 'mux-serial',
        port: tcpPort,
        txt,
      })
      this._available = true
      console.log(`mDNS: advertising '${safeName}' on port ${tcpPort}`)
    } catch (err) {
      console.warn('mDNS advertisement failed:', err.message)
      this._available = false
    }
  }

  stop() {
    try {
      if (this._service) this._service.stop()
      if (this._bonjour) this._bonjour.destroy()
    } catch {}
    this._service  = null
    this._bonjour  = null
    this._available = false
  }

  get available() { return this._available }
}

module.exports = { MdnsAdvertiser }
