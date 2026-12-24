import { useEffect, useRef } from 'react'

type Props = { mine: boolean; onChoose: (mode: 'everyone' | 'me') => void; onClose: () => void }

export function DeleteDialog({ mine, onChoose, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  const choose = (mode: 'everyone' | 'me') => {
    onChoose(mode)
    ref.current?.close()
  }
  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-labelledby="delete-title">
      <h2 id="delete-title">Delete message?</h2>
      <p>
        {mine
          ? '“Delete for everyone” removes it from the server and from both chats. “Delete for me” only hides it on your devices.'
          : 'It will be hidden on your devices. The sender still has it.'}
      </p>
      <div className="dialog-actions stacked">
        {mine && (
          <button className="danger-solid" onClick={() => choose('everyone')}>
            Delete for everyone
          </button>
        )}
        <button onClick={() => choose('me')}>Delete for me</button>
        <button className="ghost" onClick={() => ref.current?.close()}>
          Cancel
        </button>
      </div>
    </dialog>
  )
}
