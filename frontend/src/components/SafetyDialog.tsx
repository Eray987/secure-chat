import { useEffect, useRef, useState } from 'react'
import type { Peer } from '../lib/api'
import { safetyCode } from '../lib/crypto'
import type { Session } from '../lib/session'

type Props = {
  me: Session
  peer: Peer
  verified: boolean
  onClose: () => void
  onSetVerified: (v: boolean) => void
}

export function SafetyDialog({ me, peer, verified, onClose, onSetVerified }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const [code, setCode] = useState<string[] | null>(null)

  useEffect(() => {
    ref.current?.showModal()
    safetyCode(me.user.id, me.publicKey, peer.id, peer.public_key).then(setCode)
  }, [me, peer])

  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-labelledby="safety-title">
      <h2 id="safety-title">Safety code with {peer.username}</h2>
      <p>
        Compare these numbers with {peer.username} in person or on a call. If they match on both screens, nobody,
        including the server, has swapped your encryption keys.
      </p>
      <div className="code" aria-label="Safety code">
        {code ? code.map((g, i) => <span key={i}>{g}</span>) : <span className="muted">Calculating…</span>}
      </div>
      <div className="dialog-actions">
        <button className="ghost" onClick={() => ref.current?.close()}>
          Close
        </button>
        {verified ? (
          <button onClick={() => onSetVerified(false)}>Remove verification</button>
        ) : (
          <button className="primary" onClick={() => onSetVerified(true)} disabled={!code}>
            The codes match
          </button>
        )}
      </div>
    </dialog>
  )
}
