import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronIcon } from './Icons'

export const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏']

type Props = {
  myReaction?: string
  canEdit: boolean
  onReact: (emoji: string) => void
  onReply: () => void
  onEdit: () => void
  onDelete: () => void
}

/** Small "⌄" button on a bubble: quick reactions, then Reply / Edit / Delete. */
export function MessageActions({ myReaction, canEdit, onReact, onReply, onEdit, onDelete }: Props) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [shift, setShift] = useState(0)

  // Keep the menu on screen: nudge it sideways if it would spill past either edge.
  useLayoutEffect(() => {
    if (!open || !menuRef.current) return setShift(0)
    const r = menuRef.current.getBoundingClientRect()
    const margin = 8
    if (r.left < margin) setShift(margin - r.left)
    else if (r.right > window.innerWidth - margin) setShift(window.innerWidth - margin - r.right)
  }, [open])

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

  const pick = (fn: () => void) => () => {
    setOpen(false)
    fn()
  }

  return (
    <div className={`msg-actions ${open ? 'open' : ''}`} ref={ref}>
      <button className="msg-actions-btn" aria-label="Message options" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <ChevronIcon />
      </button>
      {open && (
        <div className="msg-menu" role="menu" ref={menuRef} style={{ transform: shift ? `translateX(${shift}px)` : undefined }}>
          <div className="react-row" role="group" aria-label="React">
            {QUICK_REACTIONS.map((e) => (
              <button
                key={e}
                role="menuitem"
                className={myReaction === e ? 'picked' : ''}
                aria-label={myReaction === e ? `Remove ${e} reaction` : `React with ${e}`}
                onClick={pick(() => onReact(e))}
              >
                {e}
              </button>
            ))}
          </div>
          <button role="menuitem" onClick={pick(onReply)}>
            Reply
          </button>
          {canEdit && (
            <button role="menuitem" onClick={pick(onEdit)}>
              Edit
            </button>
          )}
          <button role="menuitem" className="danger" onClick={pick(onDelete)}>
            Delete
          </button>
        </div>
      )}
    </div>
  )
}
