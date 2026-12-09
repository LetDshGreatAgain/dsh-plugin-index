import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildIndex, writeIndex, loadEntry, shardName } from './build-index.js'
import { validateIndexFile, type Entry } from './types.js'

function entry(repo: string, maturity: number): Entry {
  return {
    repo,
    name: repo.split('/')[1]!,
    description: `desc of ${repo}`,
    keywords: [],
    stars: 1,
    lastCommit: '2026-12-01T00:00:00Z',
    license: 'MIT',
    archived: false,
    maturity,
    variants: [
      { type: 'plugin', installTarget: `npm:${repo.split('/')[1]}`, registry: 'npm', source: { repo, ref: 'main', path: '' }, requiresRestart: true },
    ],
    links: { repo: `https://github.com/${repo}`, npm: null, homepage: null },
  }
}

let outDir: string
beforeEach(async () => { outDir = await mkdtemp(join(tmpdir(), 'dsh-out-')) })
afterEach(async () => { await rm(outDir, { recursive: true, force: true }) })

describe('buildIndex', () => {
  it('counts entries and variants', () => {
    const idx = buildIndex([entry('a/one', 50), entry('b/two', 70)], '2026-12-08T00:00:00Z')
    expect(idx.counts.entries).toBe(2)
    expect(idx.counts.variants).toEqual({ plugin: 2, skill: 0, mcp: 0, preset: 0 })
  })

  it('sorts by maturity desc then repo asc', () => {
    const idx = buildIndex([entry('b/low', 10), entry('a/high', 90), entry('c/high', 90)], '2026-12-08T00:00:00Z')
    expect(idx.entries.map((e) => e.repo)).toEqual(['a/high', 'c/high', 'b/low'])
  })
})

describe('writeIndex', () => {
  it('writes a valid index.json plus one shard per entry', async () => {
    const idx = buildIndex([entry('o/r', 42)], '2026-12-08T00:00:00Z')
    await writeIndex(idx, outDir)

    const raw = await readFile(join(outDir, 'index.json'), 'utf8')
    const parsed = validateIndexFile(JSON.parse(raw) as unknown)
    expect(parsed.counts.entries).toBe(1)

    const shard = join(outDir, 'entries', 'o__r.json')
    await expect(stat(shard)).resolves.toBeTruthy()
    const loaded = await loadEntry(outDir, 'o/r')
    expect(loaded).toEqual(idx.entries[0])
  })

  it('handles names with dots and dashes in shard names', () => {
    expect(shardName('owner-x/repo.js')).toBe('owner-x__repo.js')
  })
})

describe('loadEntry', () => {
  it('returns null for a missing shard', async () => {
    expect(await loadEntry(outDir, 'nope/none')).toBeNull()
  })
})
