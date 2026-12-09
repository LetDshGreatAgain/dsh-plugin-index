import { describe, it, expect } from 'vitest'
import {
  isVariantType,
  emptyVariantCounts,
  validateIndexFile,
  type Entry,
  type Variant,
  type IndexFile,
} from './types.js'

describe('type contracts', () => {
  it('accepts a skill variant with source and null installTarget', () => {
    const v: Variant = {
      type: 'skill', installTarget: null, registry: null,
      source: { repo: 'o/r', ref: 'main', path: '.dsh/skills/foo' },
      requiresRestart: false,
    }
    const e: Entry = {
      repo: 'o/r', name: 'foo', description: 'd', keywords: [], stars: 1,
      lastCommit: '2026-12-01T00:00:00Z', license: null, archived: false,
      maturity: 10, variants: [v],
      links: { repo: 'https://github.com/o/r', npm: null, homepage: null },
    }
    const idx: IndexFile = { schema: 1, generatedAt: '2026-12-08T00:00:00Z',
      counts: { entries: 1, variants: { plugin: 0, skill: 1, mcp: 0, preset: 0 } }, entries: [e] }
    expect(idx.entries[0]!.variants[0]!.type).toBe('skill')
  })

  it('recognises exactly the four variant types', () => {
    for (const t of ['plugin', 'skill', 'mcp', 'preset']) expect(isVariantType(t)).toBe(true)
    for (const t of ['bundle', 'extension', '', 1, null, undefined]) expect(isVariantType(t)).toBe(false)
  })

  it('zeroes every variant counter', () => {
    expect(emptyVariantCounts()).toEqual({ plugin: 0, skill: 0, mcp: 0, preset: 0 })
  })

  it('accepts a well-formed index file', () => {
    const parsed = validateIndexFile({
      schema: 1,
      generatedAt: '2026-12-08T00:00:00Z',
      counts: { entries: 0, variants: { plugin: 0, skill: 0, mcp: 0, preset: 0 } },
      entries: [],
    })
    expect(parsed.schema).toBe(1)
  })

  it('rejects a malformed index file with a path in the message', () => {
    expect(() => validateIndexFile({ schema: 2, generatedAt: 'x', counts: {}, entries: [] }))
      .toThrow(/entries\.0|schema|counts/)
  })
})
