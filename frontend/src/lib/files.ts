/**
 * File messages. The message text (which is end-to-end encrypted like any other message)
 * carries a small JSON record after a control-character prefix nobody types by hand:
 * the upload id plus everything needed to decrypt and show it.
 */
import { api } from './api'
import { decryptFile } from './crypto'

export const MAX_FILE_BYTES = 8 * 1024 * 1024
const PREFIX = '\u0001file:'
const MAX_IMAGE_SIDE = 2048

export type FileMeta = {
  id: string
  name: string
  mime: string
  size: number
  key: string
  iv: string
  w?: number
  h?: number
}

export const encodeFileMessage = (meta: FileMeta) => PREFIX + JSON.stringify(meta)

export function parseFileMessage(text: string | null): FileMeta | null {
  if (!text || !text.startsWith(PREFIX)) return null
  try {
    const m = JSON.parse(text.slice(PREFIX.length))
    return typeof m?.id === 'string' && typeof m?.key === 'string' && typeof m?.iv === 'string' ? (m as FileMeta) : null
  } catch {
    return null
  }
}

export const isImage = (mime: string) => /^image\/(jpeg|png|webp|gif)$/.test(mime)

export function describe(meta: FileMeta) {
  return isImage(meta.mime) ? 'Photo' : meta.name
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/**
 * Photos are resized to at most 2048 px and re-encoded in the browser before encryption.
 * That keeps uploads small and drops EXIF metadata such as GPS location.
 * GIFs (animation) and anything we can't decode are sent unchanged.
 */
export async function prepareFile(file: File): Promise<{ data: ArrayBuffer; name: string; mime: string; w?: number; h?: number }> {
  const name = file.name || 'file'
  if (/^image\/(jpeg|png|webp)$/.test(file.type)) {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
      const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bmp.width, bmp.height))
      const w = Math.round(bmp.width * scale)
      const h = Math.round(bmp.height * scale)
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h)
      bmp.close()
      const mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg'
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, mime, 0.85))
      if (blob) {
        const base = name.replace(/\.[^.]+$/, '')
        return { data: await blob.arrayBuffer(), name: mime === 'image/png' ? `${base}.png` : `${base}.jpg`, mime, w, h }
      }
    } catch {
      /* fall through and send the original */
    }
  }
  return { data: await file.arrayBuffer(), name, mime: file.type || 'application/octet-stream' }
}

// Decrypted files, cached as object URLs for the life of the page.
const cache = new Map<string, Promise<string>>()

export function loadFile(meta: FileMeta): Promise<string> {
  let p = cache.get(meta.id)
  if (!p) {
    p = api
      .downloadAttachment(meta.id)
      .then((ct) => decryptFile(ct, meta.key, meta.iv))
      .then((plain) => URL.createObjectURL(new Blob([plain], { type: meta.mime })))
    p.catch(() => cache.delete(meta.id))
    cache.set(meta.id, p)
  }
  return p
}

export function clearFileCache() {
  for (const p of cache.values()) p.then((u) => URL.revokeObjectURL(u)).catch(() => {})
  cache.clear()
}
