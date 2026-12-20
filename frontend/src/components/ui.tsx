const HUES = [212, 168, 262, 24, 338, 140, 190, 40]

function hueFor(name: string) {
  let h = 0
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return HUES[h % HUES.length]
}

export function Avatar({ name, online, size = 38 }: { name: string; online?: boolean; size?: number }) {
  const hue = hueFor(name)
  return (
    <span className="avatar" style={{ width: size, height: size, ['--h' as string]: hue }} aria-hidden="true">
      {name.slice(0, 2).toUpperCase()}
      {online && <span className="online-dot" />}
    </span>
  )
}

export function shortTime(iso: string) {
  const d = new Date(iso)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const diffDays = (now.getTime() - d.getTime()) / 86_400_000
  if (diffDays < 6) return d.toLocaleDateString([], { weekday: 'short' })
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' })
}

export function clockTime(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export function dayLabel(iso: string) {
  const d = new Date(iso)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return 'Today'
  const y = new Date(now)
  y.setDate(now.getDate() - 1)
  if (d.toDateString() === y.toDateString()) return 'Yesterday'
  return d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })
}
