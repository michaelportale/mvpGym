// Tests only: finds JSX opening tags in source text for static accessibility scans.

export interface JsxTag {
  /** `src/features/train/Keypad.tsx:46` */
  at: string
  name: string
  /** The opening tag's attribute text, from after the name to before `>` or `/>`. */
  attrs: string
  /** Offset of `<` in the source. */
  index: number
  /** `<Name ... />`: it wraps nothing. */
  selfClosing: boolean
}

/**
 * Every opening tag `<Name ...>` for the given component names. Braces, quotes and template
 * literals are skipped, so `>` inside an expression (`a => b`, `x > 1`) never ends the tag.
 */
export function jsxTags(path: string, text: string, names: readonly string[]): JsxTag[] {
  const tags: JsxTag[] = []
  const opener = new RegExp(`<(${names.join('|')})(?=[\\s/>])`, 'g')
  for (const match of text.matchAll(opener)) {
    const start = match.index + match[0].length
    const end = tagEnd(text, start)
    if (end === -1) continue
    const line = text.slice(0, match.index).split('\n').length
    tags.push({
      at: `${path}:${line}`,
      name: match[1] ?? '',
      attrs: text.slice(start, end),
      index: match.index,
      selfClosing: text[end] === '/',
    })
  }
  return tags
}

function tagEnd(text: string, from: number): number {
  let depth = 0
  // A stack of open template literals: inside one, `${` opens an expression.
  const templates: number[] = []
  for (let i = from; i < text.length; i += 1) {
    const c = text[i]
    const inTemplate = templates.length > 0 && templates.at(-1) === depth
    if (inTemplate) {
      if (c === '\\') i += 1
      else if (c === '`') templates.pop()
      else if (c === '$' && text[i + 1] === '{') {
        depth += 1
        i += 1
      }
      continue
    }
    if (c === '`') templates.push(depth)
    else if ((c === '"' || c === "'") && depth > 0) i = text.indexOf(c, i + 1)
    else if (c === '"' && depth === 0) i = text.indexOf('"', i + 1)
    else if (c === '{') depth += 1
    else if (c === '}') depth -= 1
    else if (c === '>' && depth === 0) return text[i - 1] === '/' ? i - 1 : i
    if (i === -1) return -1
  }
  return -1
}

/** The value text of one attribute (`name="..."` or `name={...}`), or null when absent. */
export function attr(tag: JsxTag, name: string): string | null {
  const match = new RegExp(`(?:^|\\s)${name}(?=[=\\s/]|$)`).exec(tag.attrs)
  if (match === null) return null
  const rest = tag.attrs.slice(match.index + match[0].length)
  if (!rest.startsWith('=')) return 'true'
  const value = rest.slice(1)
  if (value.startsWith('"')) return value.slice(1, value.indexOf('"', 1))
  if (!value.startsWith('{')) return value.split(/\s/)[0] ?? ''
  let depth = 0
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === '{') depth += 1
    else if (value[i] === '}') {
      depth -= 1
      if (depth === 0) return value.slice(1, i)
    }
  }
  return value
}
