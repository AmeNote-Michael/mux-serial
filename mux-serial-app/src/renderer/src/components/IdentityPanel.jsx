import React, { useState, useEffect } from 'react'

export default function IdentityPanel({ username, onUsernameChange }) {
  const [editing, setEditing] = useState(false)
  const [draft,   setDraft]   = useState(username)

  useEffect(() => { setDraft(username) }, [username])

  const commit = async () => {
    const val = draft.trim()
    if (val !== username) await onUsernameChange(val)
    setEditing(false)
  }

  const onKey = e => {
    if (e.key === 'Enter')  commit()
    if (e.key === 'Escape') { setDraft(username); setEditing(false) }
  }

  return (
    <div className="panel identity-panel">
      <h3>Identity</h3>
      <div className="status-row">
        <span>Username</span>
        {editing
          ? <input
              className="input input-sm"
              autoFocus
              value={draft}
              onChange={e => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={onKey}
              placeholder="your name"
            />
          : <span className="identity-name" onClick={() => setEditing(true)} title="Click to edit">
              {username || <em className="muted">system default</em>}
              <span className="edit-hint"> ✎</span>
            </span>
        }
      </div>
      <p className="muted hint">Shown in mDNS advertisement so others can see who owns this server.</p>
    </div>
  )
}
