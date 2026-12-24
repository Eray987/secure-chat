/**
 * What goes inside an encrypted message. Plain text stays plain text; extras are marked with
 * control characters nobody types by hand. A reply carries the quoted message's id, author and
 * a short snippet, all inside the ciphertext, so the server can't even tell who replied to what.
 */
import { describe, parseFileMessage, type FileMeta } from './files'

const REPLY = '\u0002reply:'
const SEP = '\u0002'

export type ReplyRef = { id: number; from: string; snippet: string }
export type Content = { reply?: ReplyRef; text: string | null; file: FileMeta | null }

export function encodeContent(body: string, reply?: ReplyRef) {
  // JSON.stringify escapes control characters, so SEP can't appear inside the JSON part.
  return reply ? REPLY + JSON.stringify(reply) + SEP + body : body
}

export function parseContent(raw: string | null): Content {
  if (raw === null) return { text: null, file: null }
  let reply: ReplyRef | undefined
  let body = raw
  if (raw.startsWith(REPLY)) {
    const end = raw.indexOf(SEP, REPLY.length)
    if (end > 0) {
      try {
        const r = JSON.parse(raw.slice(REPLY.length, end))
        if (typeof r?.id === 'number' && typeof r?.from === 'string') reply = { id: r.id, from: r.from, snippet: String(r.snippet ?? '') }
      } catch {
        /* malformed header: show the message without the quote */
      }
      body = raw.slice(end + 1)
    }
  }
  const file = parseFileMessage(body)
  return { reply, text: file ? null : body, file }
}

/** Short one-line preview for quotes and the conversation list. */
export function snippetOf(raw: string | null): string {
  const c = parseContent(raw)
  if (c.file) return describe(c.file)
  const t = (c.text ?? '').replace(/\s+/g, ' ').trim()
  return t.length > 120 ? `${t.slice(0, 119)}…` : t
}
