import { describe, it, expect } from 'vitest'
import { parseMarketIndex } from '@deepseek-ai/dsh-plugin-market-index'
import { toFormat1 } from './format1.js'
import type { Entry, IndexFile } from './types.js'

const INDEX_URL = 'https://dacqedqwdwsa.github.io/dsh-plugin-index/index.json'

function entry(over: Partial<Entry> & Pick<Entry, 'repo' | 'name'>): Entry {
  return {
    description: 'desc',
    keywords: ['dsh'],
    stars: 10,
    lastCommit: '2026-12-01T00:00:00Z',
    license: 'MIT',
    archived: false,
    maturity: 50,
    variants: [],
    links: { repo: `https://github.com/${over.repo}`, npm: null, homepage: null },
    ...over,
  }
}

const index: IndexFile = {
  schema: 1,
  generatedAt: '2026-12-08T00:00:00Z',
  counts: { entries: 3, variants: { plugin: 2, skill: 1, mcp: 0, preset: 0 } },
  entries: [
    entry({
      repo: 'o/npm-plugin', name: 'dsh-npm',
      variants: [{
        type: 'plugin', installTarget: 'npm:dsh-npm', registry: 'npm',
        source: { repo: 'o/npm-plugin', ref: 'main', path: '' }, requiresRestart: true,
        npmName: 'dsh-npm', npmVersion: '1.2.3',
      }],
    }),
    entry({
      repo: 'o/git-plugin', name: 'git-plugin',
      variants: [{
        type: 'plugin', installTarget: 'git+https://github.com/o/git-plugin', registry: null,
        source: { repo: 'o/git-plugin', ref: 'main', path: '' }, requiresRestart: true,
        npmName: null, npmVersion: null,
      }],
    }),
    entry({
      repo: 'o/skill', name: 'skill-pack',
      variants: [{
        type: 'skill', installTarget: null, registry: null,
        source: { repo: 'o/skill', ref: 'main', path: '.dsh/skills/x' }, requiresRestart: false,
      }],
    }),
  ],
}

describe('toFormat1', () => {
  it('produces an index the official parser accepts', () => {
    const out = toFormat1(index, INDEX_URL)
    expect(() => parseMarketIndex(out, INDEX_URL)).not.toThrow()
  })

  it('keeps only npm-installable plugins with a known version', () => {
    const out = toFormat1(index, INDEX_URL)
    expect(out.plugins.map((p) => p.name)).toEqual(['dsh-npm'])
    expect(out.plugins[0]!.versions[0]!.version).toBe('1.2.3')
    expect(out.plugins[0]!.versions[0]!.source).toMatchObject({ type: 'npm' })
  })

  it('rejects a plugin version that is not SemVer', () => {
    const bad: IndexFile = {
      ...index,
      entries: [{
        ...index.entries[0]!,
        variants: [{ ...index.entries[0]!.variants[0]!, npmVersion: 'not-semver' }],
      }],
    }
    expect(toFormat1(bad, INDEX_URL).plugins).toHaveLength(0)
  })
})
