/**
 * What local models write into the text of an answer instead of the proper fields: thinking between
 * <think> and </think>, tool calls as JSON between <tool_call> and </tool_call>. `Unwrap` takes both
 * out of a stream that arrives in arbitrary pieces. Same rules as the Python version.
 */
import type { ToolCall } from './types.ts'

const BLOCKS: Record<string, string> = { '<think>': '</think>', '<tool_call>': '</tool_call>' }

export class Unwrap {
  private held = '' // may be the start of a tag
  private inside: string | null = null
  private block = ''
  /** Thinking comes first. Once real text was shown, "<think>" is just text. */
  private answering = false
  readonly calls: ToolCall[] = []
  /** Calls found inside the thinking: used only when there is no other call. */
  readonly thoughtCalls: ToolCall[] = []

  feed(piece: string): { text: string; thought: string } {
    this.held += piece
    let text = ''
    let thought = ''
    while (this.held) {
      if (this.inside) {
        const closing = BLOCKS[this.inside]!
        const end = this.held.indexOf(closing)
        const cut = end >= 0 ? end : this.held.length - partial(this.held, closing)
        const part = this.held.slice(0, cut)
        this.held = this.held.slice(cut)
        this.block += part
        if (this.inside === '<think>') thought += part
        if (end < 0) break
        this.held = this.held.slice(closing.length)
        this.close()
        continue
      }
      const tags = Object.keys(BLOCKS).filter(tag => tag !== '<think>' || !this.answering)
      const found = tags.map(tag => ({ tag, at: this.held.indexOf(tag) })).filter(f => f.at >= 0).sort((a, b) => a.at - b.at)[0]
      if (found?.tag === '<think>' && this.held.slice(0, found.at).trim()) {
        this.answering = true // text before it: not thinking
        continue
      }
      if (found) {
        text += this.held.slice(0, found.at)
        this.held = this.held.slice(found.at + found.tag.length)
        this.inside = found.tag
        this.block = ''
        continue
      }
      const keep = Math.max(...tags.map(tag => partial(this.held, tag)))
      text += this.held.slice(0, this.held.length - keep)
      this.held = this.held.slice(this.held.length - keep)
      break
    }
    if (text.trim()) this.answering = true
    return { text, thought }
  }

  /** The stream is over: an unfinished tool call is still read, a held-back piece of text is text. */
  finish(): string {
    const rest = this.held
    this.held = ''
    if (!this.inside) return rest
    this.block += rest
    this.close()
    return ''
  }

  private close(): void {
    if (this.inside === '<tool_call>') add(this.calls, this.block)
    else for (const m of this.block.matchAll(/<tool_call>([\s\S]*?)<\/tool_call>/g)) add(this.thoughtCalls, m[1]!)
    this.inside = null
    this.block = ''
  }
}

/** How many characters at the end of `text` are the beginning of `tag`. */
function partial(text: string, tag: string): number {
  for (let n = Math.min(tag.length - 1, text.length); n > 0; n--) if (text.endsWith(tag.slice(0, n))) return n
  return 0
}

export function parseArguments(raw: unknown): Record<string, unknown> {
  let value = raw
  if (typeof raw !== 'object' || raw === null) {
    try {
      value = JSON.parse(String(raw ?? '') || '{}')
    } catch {
      value = null
    }
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : { _invalid_json: String(raw).slice(0, 500) }
}

function add(calls: ToolCall[], block: string): void {
  const match = /\{[\s\S]*\}/.exec(block)
  let data: { name?: unknown; arguments?: unknown; parameters?: unknown } | null = null
  try {
    data = match ? JSON.parse(match[0]) : null
  } catch {
    return
  }
  if (typeof data?.name === 'string') calls.push({ id: `text_call_${calls.length}`, name: data.name, arguments: parseArguments(data.arguments ?? data.parameters ?? {}) })
}
