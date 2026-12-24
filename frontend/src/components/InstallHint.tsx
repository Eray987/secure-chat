import { useState } from 'react'
import { useInstall } from '../lib/install'

const DISMISS_KEY = 'securechat:install-hint-dismissed'

function wasDismissed() {
  try {
    return localStorage.getItem(DISMISS_KEY) === '1'
  } catch {
    return false
  }
}

/** Sidebar footer that offers to install the app on this device. */
export function InstallHint() {
  const inst = useInstall()
  const [dismissed, setDismissed] = useState(wasDismissed)

  if (dismissed || inst.mode === 'installed' || inst.mode === 'none') return null

  function dismiss() {
    setDismissed(true)
    try {
      localStorage.setItem(DISMISS_KEY, '1')
    } catch {
      /* private mode: the hint just comes back next time */
    }
  }

  return (
    <div className="install-hint">
      <div>
        <div className="install-title">Install Secure Chat</div>
        {inst.mode === 'prompt' ? (
          <div className="install-text">Open it from your home screen, full screen and without the browser bar.</div>
        ) : (
          <div className="install-text">
            In Safari, tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>.
          </div>
        )}
      </div>
      <div className="install-actions">
        {inst.mode === 'prompt' && (
          <button className="primary small" onClick={() => void inst.install()}>
            Install
          </button>
        )}
        <button className="ghost small" onClick={dismiss}>
          Not now
        </button>
      </div>
    </div>
  )
}
