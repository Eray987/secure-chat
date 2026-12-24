import { useEffect, useRef, useState } from 'react'
import { ChevronIcon } from './Icons'

/** Small "⌄" button on a bubble that opens Reply / Delete. */
export function MessageActions({ onReply, onDelete }: { onReply: () => void; onDelete: () => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  return (
    <div className={`msg-actions ${open ? 'open' : ''}`} ref={ref}>
      <button className="msg-actions-btn" aria-label="Message options" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <ChevronIcon />
      </button>
      {open && (
        <div className="msg-menu" role="menu">
          <button role="menuitem" onClick={() => (setOpen(false), onReply())}>
            Reply
          </button>
          <button role="menuitem" className="danger" onClick={() => (setOpen(false), onDelete())}>
            Delete
          </button>
        </div>
      )}
    </div>
  )
}
