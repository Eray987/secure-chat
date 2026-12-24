import { useEffect, useState } from 'react'
import { formatBytes, isImage, loadFile, type FileMeta } from '../lib/files'
import { FileIcon } from './Icons'

/** Downloads, decrypts and shows one attachment. Images load right away; other files on click. */
export function Attachment({ meta, onLoad }: { meta: FileMeta; onLoad?: () => void }) {
  const image = isImage(meta.mime)
  const [url, setUrl] = useState<string | null>(null)
  const [state, setState] = useState<'idle' | 'loading' | 'error'>(image ? 'loading' : 'idle')

  useEffect(() => {
    if (!image) return
    let alive = true
    loadFile(meta)
      .then((u) => alive && setUrl(u))
      .catch(() => alive && setState('error'))
    return () => {
      alive = false
    }
  }, [image, meta])

  async function download() {
    setState('loading')
    try {
      const u = await loadFile(meta)
      const a = document.createElement('a')
      a.href = u
      a.download = meta.name
      a.click()
      setState('idle')
    } catch {
      setState('error')
    }
  }

  if (image) {
    const ratio = meta.w && meta.h ? `${meta.w} / ${meta.h}` : undefined
    return (
      <span className="attachment-image" style={{ aspectRatio: ratio }}>
        {url ? (
          <a href={url} target="_blank" rel="noreferrer" aria-label={`Open photo ${meta.name}`}>
            <img src={url} alt={`Photo: ${meta.name}`} onLoad={onLoad} />
          </a>
        ) : (
          <span className="attachment-note">{state === 'error' ? 'Photo couldn’t be decrypted' : 'Decrypting photo…'}</span>
        )}
      </span>
    )
  }

  return (
    <span className="attachment-file">
      <FileIcon />
      <span className="attachment-meta">
        <span className="attachment-name">{meta.name}</span>
        <span className="attachment-size">
          {state === 'error' ? 'Couldn’t decrypt the file' : formatBytes(meta.size)}
        </span>
      </span>
      <button className="small" onClick={download} disabled={state === 'loading'}>
        {state === 'loading' ? 'Decrypting…' : 'Download'}
      </button>
    </span>
  )
}
