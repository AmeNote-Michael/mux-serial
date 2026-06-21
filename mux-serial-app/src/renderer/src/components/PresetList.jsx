import React, { useState } from 'react'

export default function PresetList({ presets, onSave, onStart }) {
  const [editing, setEditing] = useState(null)  // index or 'new'
  const [form, setForm]       = useState({})

  const startEdit = (idx) => {
    setEditing(idx)
    setForm(idx === 'new' ? { name: '', device: '', baud: 115200, password: '' } : { ...presets[idx], password: presets[idx].password || '' })
  }

  const cancelEdit = () => { setEditing(null); setForm({}) }

  const saveEdit = () => {
    const updated = [...presets]
    const entry = { name: form.name.trim(), device: form.device.trim(), baud: Number(form.baud) }
    if (form.password?.trim()) entry.password = form.password.trim()
    if (!entry.name || !entry.device || !entry.baud) return
    if (editing === 'new') updated.push(entry)
    else updated[editing] = entry
    onSave(updated)
    cancelEdit()
  }

  const deletePreset = (idx) => {
    const updated = [...presets]
    updated.splice(idx, 1)
    onSave(updated)
  }

  const BAUDS = [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600, 1000000, 2000000]

  return (
    <div className="panel preset-panel">
      <h3>Presets</h3>

      {presets.length === 0 && <p className="muted">No presets saved.</p>}

      {presets.map((p, i) => (
        editing === i
          ? <PresetForm key={i} form={form} setForm={setForm} bauds={BAUDS} onSave={saveEdit} onCancel={cancelEdit} />
          : (
            <div key={i} className="preset-row">
              <div className="preset-info">
                <strong>{p.name}{p.password ? ' 🔒' : ''}</strong>
                <span className="muted">{p.device} @ {p.baud}</span>
              </div>
              <div className="preset-actions">
                <button className="btn-sm btn-primary" onClick={() => onStart({ device: p.device, baud: p.baud, name: p.name, password: p.password || '' })}>Start</button>
                <button className="btn-sm" onClick={() => startEdit(i)}>Edit</button>
                <button className="btn-sm btn-danger" onClick={() => deletePreset(i)}>Del</button>
              </div>
            </div>
          )
      ))}

      {editing === 'new'
        ? <PresetForm form={form} setForm={setForm} bauds={BAUDS} onSave={saveEdit} onCancel={cancelEdit} />
        : <button className="btn btn-block" onClick={() => startEdit('new')}>+ New Preset</button>
      }
    </div>
  )
}

function PresetForm({ form, setForm, bauds, onSave, onCancel }) {
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))
  return (
    <div className="preset-form">
      <input className="input" placeholder="Name" value={form.name} onChange={e => set('name', e.target.value)} />
      <input className="input" placeholder="Device path" value={form.device} onChange={e => set('device', e.target.value)} />
      <select className="input" value={form.baud} onChange={e => set('baud', e.target.value)}>
        {bauds.map(b => <option key={b} value={b}>{b}</option>)}
      </select>
      <input className="input" type="password" placeholder="Password (blank = no auth)" value={form.password || ''} onChange={e => set('password', e.target.value)} />
      <div className="form-row">
        <button className="btn btn-primary" onClick={onSave}>Save</button>
        <button className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  )
}
