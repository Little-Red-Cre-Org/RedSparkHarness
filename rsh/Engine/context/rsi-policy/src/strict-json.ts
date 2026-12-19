/**
 * Strict RFC 8259 JSON parser rejecting invalid UTF-8, lone surrogates,
 * duplicate decoded keys, prototype-pollution keys, non-ASCII metadata keys,
 * and unsafe or non-integer numbers.
 *
 * @module @redspark/rsh-rsi-policy/strict-json
 */

const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/** Options controlling strict JSON validation. */
export interface StrictJsonParseOptions {
  /** Reject keys containing characters outside printable ASCII (`0x20..0x7E`). */
  readonly asciiKeysOnly?: boolean
  /** Maximum object/array nesting depth (defaults to 64). */
  readonly maxDepth?: number
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const ASCII_KEY_PATTERN = /^[\x20-\x7e]+$/u
const INTEGER_GRAMMAR = /^-?(?:0|[1-9]\d*)$/u
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER)
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)

/** Error thrown when raw JSON bytes violate strict decoding or grammar rules. */
export class StrictJsonSyntaxError extends Error {
  /** @param message - exact syntactic or decoding failure reason. */
  constructor(message: string) {
    super(message)
    this.name = 'StrictJsonSyntaxError'
  }
}

/**
 * Report whether a string contains an unpaired UTF-16 surrogate code unit.
 * @param value - string to inspect.
 * @returns true when a lone high or low surrogate is present.
 */
export function hasLoneSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index)
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      index += 1
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return true
    }
  }
  return false
}

function isWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d
}

function parseHex4(text: string, offset: number): number {
  if (offset + 4 > text.length) throw new StrictJsonSyntaxError('Truncated \\uXXXX escape')
  let value = 0
  for (let i = 0; i < 4; i++) {
    const ch = text.charCodeAt(offset + i)
    let nibble = -1
    if (ch >= 0x30 && ch <= 0x39) nibble = ch - 0x30
    else if (ch >= 0x41 && ch <= 0x46) nibble = ch - 0x41 + 10
    else if (ch >= 0x61 && ch <= 0x66) nibble = ch - 0x61 + 10
    if (nibble < 0) throw new StrictJsonSyntaxError('Invalid hex digit in \\uXXXX escape')
    value = (value << 4) | nibble
  }
  return value
}

/**
 * Decode and parse UTF-8 bytes as a strict RFC 8259 JSON object.
 * @param bytes - raw UTF-8 file bytes.
 * @param options - strictness constraints for keys, numbers, and nesting.
 * @returns plain dictionary populated with validated entries.
 */
export function parseStrictJsonObject(
  bytes: Uint8Array,
  options: StrictJsonParseOptions = {},
): Record<string, unknown> {
  let text: string
  try {
    text = utf8Decoder.decode(bytes)
  } catch (error: unknown) {
    throw new StrictJsonSyntaxError(`Invalid UTF-8 byte sequence: ${String(error)}`)
  }
  if (text.startsWith('\ufeff')) {
    throw new StrictJsonSyntaxError('UTF-8 BOM is forbidden in strict JSON')
  }

  const asciiKeysOnly = options.asciiKeysOnly === true
  const maxDepth = options.maxDepth ?? 64
  let pos = 0

  const skipWs = (): void => {
    while (pos < text.length && isWhitespace(text.charCodeAt(pos))) pos += 1
  }

  const parseString = (): string => {
    if (text.charCodeAt(pos) !== 0x22) throw new StrictJsonSyntaxError(`Expected '"' at offset ${pos}`)
    pos += 1
    let out = ''
    while (pos < text.length) {
      const code = text.charCodeAt(pos)
      if (code === 0x22) {
        pos += 1
        return out
      }
      if (code < 0x20) {
        throw new StrictJsonSyntaxError(`Unescaped control character 0x${code.toString(16)} in JSON string`)
      }
      if (code === 0x5c) {
        pos += 1
        if (pos >= text.length) throw new StrictJsonSyntaxError('Unterminated escape sequence')
        const esc = text.charCodeAt(pos)
        pos += 1
        switch (esc) {
          case 0x22: out += '"'; break
          case 0x5c: out += '\\'; break
          case 0x2f: out += '/'; break
          case 0x62: out += '\b'; break
          case 0x66: out += '\f'; break
          case 0x6e: out += '\n'; break
          case 0x72: out += '\r'; break
          case 0x74: out += '\t'; break
          case 0x75: {
            const unit = parseHex4(text, pos)
            pos += 4
            if (unit >= 0xd800 && unit <= 0xdbff) {
              if (text.charCodeAt(pos) !== 0x5c || text.charCodeAt(pos + 1) !== 0x75) {
                throw new StrictJsonSyntaxError('Lone high surrogate in \\uXXXX escape')
              }
              pos += 2
              const low = parseHex4(text, pos)
              pos += 4
              if (low < 0xdc00 || low > 0xdfff) {
                throw new StrictJsonSyntaxError('Invalid low surrogate following high surrogate')
              }
              const cp = 0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00)
              out += String.fromCodePoint(cp)
            } else if (unit >= 0xdc00 && unit <= 0xdfff) {
              throw new StrictJsonSyntaxError('Lone low surrogate in \\uXXXX escape')
            } else {
              out += String.fromCharCode(unit)
            }
            break
          }
          default:
            throw new StrictJsonSyntaxError(`Invalid escape \\${String.fromCharCode(esc)}`)
        }
        continue
      }
      out += text.charAt(pos)
      pos += 1
    }
    throw new StrictJsonSyntaxError('Unterminated JSON string')
  }

  const parseNumber = (): number => {
    const start = pos
    while (pos < text.length) {
      const ch = text.charCodeAt(pos)
      if (
        (ch >= 0x30 && ch <= 0x39)
        || ch === 0x2d
        || ch === 0x2b
        || ch === 0x2e
        || ch === 0x65
        || ch === 0x45
      ) {
        pos += 1
      } else {
        break
      }
    }
    const raw = text.slice(start, pos)
    if (!INTEGER_GRAMMAR.test(raw)) {
      throw new StrictJsonSyntaxError(`Invalid or non-integer JSON number ${JSON.stringify(raw)}`)
    }
    if (raw === '-0') {
      throw new StrictJsonSyntaxError('Negative zero (-0) is forbidden')
    }
    const big = BigInt(raw)
    if (big < MIN_SAFE_BIGINT || big > MAX_SAFE_BIGINT) {
      throw new StrictJsonSyntaxError(`Integer ${raw} outside safe common range [${MIN_SAFE_BIGINT}, ${MAX_SAFE_BIGINT}]`)
    }
    return Number(big)
  }

  const parseLiteral = (literal: string, value: unknown): unknown => {
    if (!text.startsWith(literal, pos)) {
      throw new StrictJsonSyntaxError(`Invalid JSON token at offset ${pos}`)
    }
    pos += literal.length
    return value
  }

  const parseValue = (depth: number): unknown => {
    if (depth > maxDepth) throw new StrictJsonSyntaxError(`JSON nesting depth exceeds ${maxDepth}`)
    skipWs()
    if (pos >= text.length) throw new StrictJsonSyntaxError('Unexpected end of JSON input')
    const ch = text.charCodeAt(pos)
    if (ch === 0x7b) return parseObject(depth + 1)
    if (ch === 0x5b) return parseArray(depth + 1)
    if (ch === 0x22) return parseString()
    if (ch === 0x74) return parseLiteral('true', true)
    if (ch === 0x66) return parseLiteral('false', false)
    if (ch === 0x6e) return parseLiteral('null', null)
    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) return parseNumber()
    throw new StrictJsonSyntaxError(`Unexpected character ${JSON.stringify(text[pos])} at offset ${pos}`)
  }

  const parseArray = (depth: number): unknown[] => {
    pos += 1
    skipWs()
    const items: unknown[] = []
    if (text.charCodeAt(pos) === 0x5d) {
      pos += 1
      return items
    }
    for (;;) {
      items.push(parseValue(depth))
      skipWs()
      const sep = text.charCodeAt(pos)
      if (sep === 0x5d) {
        pos += 1
        return items
      }
      if (sep !== 0x2c) throw new StrictJsonSyntaxError(`Expected ',' or ']' in array at offset ${pos}`)
      pos += 1
    }
  }

  const parseObject = (depth: number): Record<string, unknown> => {
    pos += 1
    skipWs()
    const obj: Record<string, unknown> = {}
    const seen = new Set<string>()
    if (text.charCodeAt(pos) === 0x7d) {
      pos += 1
      return obj
    }
    for (;;) {
      skipWs()
      const key = parseString()
      if (FORBIDDEN_KEYS.has(key)) {
        throw new StrictJsonSyntaxError(`Forbidden special JSON key ${JSON.stringify(key)}`)
      }
      if (asciiKeysOnly && !ASCII_KEY_PATTERN.test(key)) {
        throw new StrictJsonSyntaxError(`Non-ASCII key ${JSON.stringify(key)} is forbidden in signed metadata`)
      }
      if (seen.has(key)) {
        throw new StrictJsonSyntaxError(`Duplicate decoded JSON key ${JSON.stringify(key)}`)
      }
      seen.add(key)
      skipWs()
      if (text.charCodeAt(pos) !== 0x3a) throw new StrictJsonSyntaxError(`Expected ':' after key at offset ${pos}`)
      pos += 1
      const value = parseValue(depth)
      Object.defineProperty(obj, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      })
      skipWs()
      const sep = text.charCodeAt(pos)
      if (sep === 0x7d) {
        pos += 1
        return obj
      }
      if (sep !== 0x2c) throw new StrictJsonSyntaxError(`Expected ',' or '}' in object at offset ${pos}`)
      pos += 1
    }
  }

  skipWs()
  if (text.charCodeAt(pos) !== 0x7b) {
    throw new StrictJsonSyntaxError('Top-level JSON value must be an object')
  }
  const root = parseObject(1)
  skipWs()
  if (pos !== text.length) {
    throw new StrictJsonSyntaxError(`Trailing content after JSON object at offset ${pos}`)
  }
  return root
}
