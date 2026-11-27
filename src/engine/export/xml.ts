/** Minimal indented XML writer. Attribute values and text are escaped; undefined attributes are skipped. */
export type Attributes = Record<string, string | number | undefined>

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function formatAttributes(attributes: Attributes): string {
  return Object.entries(attributes)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => ` ${name}="${escapeXml(String(value))}"`)
    .join('')
}

export class XmlWriter {
  private readonly lines: string[] = []
  private readonly stack: string[] = []

  constructor(prolog: string[] = []) {
    this.lines.push(...prolog)
  }

  private indent(): string {
    return '  '.repeat(this.stack.length)
  }

  open(tag: string, attributes: Attributes = {}): this {
    this.lines.push(`${this.indent()}<${tag}${formatAttributes(attributes)}>`)
    this.stack.push(tag)
    return this
  }

  close(): this {
    const tag = this.stack.pop()
    if (!tag) throw new Error('XmlWriter: nothing to close')
    this.lines.push(`${this.indent()}</${tag}>`)
    return this
  }

  /** `<tag attrs>text</tag>`, or `<tag attrs/>` without text. */
  leaf(tag: string, text?: string | number, attributes: Attributes = {}): this {
    const attrs = formatAttributes(attributes)
    this.lines.push(
      text === undefined
        ? `${this.indent()}<${tag}${attrs}/>`
        : `${this.indent()}<${tag}${attrs}>${escapeXml(String(text))}</${tag}>`,
    )
    return this
  }

  toString(): string {
    if (this.stack.length > 0) throw new Error(`XmlWriter: unclosed <${this.stack.join('> <')}>`)
    return this.lines.join('\n') + '\n'
  }
}
