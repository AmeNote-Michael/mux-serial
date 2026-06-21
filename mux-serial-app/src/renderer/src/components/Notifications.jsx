import React from 'react'

export default function Notifications({ toasts }) {
  return (
    <div className="toast-container">
      {toasts.map(t => (
        <div key={t.id} className={`toast toast-${t.level}`}>
          {t.message}
        </div>
      ))}
    </div>
  )
}
