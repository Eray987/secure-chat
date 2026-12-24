/**
 * "Install app" support. Chrome, Edge and Android fire `beforeinstallprompt`, which we keep
 * so a button can show the native install dialog later. iOS Safari has no such event:
 * there, installing means Share > Add to Home Screen, so we show that hint instead.
 */
import { useEffect, useState } from 'react'

type PromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }

let deferred: PromptEvent | null = null
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((fn) => fn())

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    deferred = e as PromptEvent
    notify()
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
    notify()
  })
}

export const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

export function useInstall() {
  const [, force] = useState(0)
  useEffect(() => {
    const fn = () => force((n) => n + 1)
    listeners.add(fn)
    return () => void listeners.delete(fn)
  }, [])

  if (isStandalone()) return { mode: 'installed' as const }
  if (deferred)
    return {
      mode: 'prompt' as const,
      install: async () => {
        const e = deferred
        deferred = null
        notify()
        await e?.prompt()
      },
    }
  if (isIos()) return { mode: 'ios' as const }
  return { mode: 'none' as const }
}
