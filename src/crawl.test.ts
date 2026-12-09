import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crawl } from './crawl.js'
import { GitHubClient } from './github.js'
import { validateIndexFile } from './types.js'

const TREE_URL = 'https://api.github.com/repos/o/r/git/trees/main?recursive=1'
const SEARCH_URL = 'https://api.github.com/search/repositories?q=topic%3Adsh-plugin&per_page=100&page=1'

function setUpFetch(): { fn: typeof fetch; calls: string[] } {
  const calls: string[] = []
  const fn: typeof fetch = async (input) => {
    const url = String(input)
    calls.push(url)
    if (url === SEARCH_URL) {
      return Response.json({
        items: [{
          full_name: 'o/r', default_branch: 'main', description: 'plugin repo', stargazers_count: 120,
          license: { spdx_id: 'MIT' }, archived: false, fork: false,
          pushed_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-02T00:00:00Z', topics: ['dsh-plugin'], homepage: null,
        }],
      })
    }
    if (url === TREE_URL) {
      return Response.json({
        truncated: false,
        tree: [
          { path: 'package.json', type: 'blob' },
          { path: 'cordis.patch.yml', type: 'blob' },
          { path: 'README.md', type: 'blob' },
          { path: 'test/x.test.ts', type: 'blob' },
          { path: '.dsh/skills/foo/SKILL.md', type: 'blob' },
        ],
      })
    }
    if (url === 'https://raw.githubusercontent.com/o/r/main/package.json') {
      return new Response(JSON.stringify({ name: 'dsh-r', version: '1.0.0', dsh: { bundle: {} } }), { status: 200 })
    }
    if (url === 'https://raw.githubusercontent.com/o/r/main/.dsh/skills/foo/SKILL.md') {
      return new Response('# foo skill', { status: 200 })
    }
    return new Response('nf', { status: 404 })
  }
  return { fn, calls }
}

let outDir: string
let cacheDir: string
let npmCalls: string[]
beforeEach(async () => {
  outDir = await mkdtemp(join(tmpdir(), 'dsh-out-'))
  cacheDir = await mkdtemp(join(tmpdir(), 'dsh-cache-'))
  npmCalls = []
})
afterEach(async () => {
  await rm(outDir, { recursive: true, force: true })
  await rm(cacheDir, { recursive: true, force: true })
})

function options(fetchImpl: typeof fetch, mode: 'full' | 'incremental') {
  return {
    client: new GitHubClient({ fetchImpl, cacheDir }),
    mode,
    limit: 10,
    outDir,
    cacheDir,
    now: '2026-12-08T00:00:00Z',
    queries: ['topic:dsh-plugin'],
    npmProbe: async (name: string) => {
      npmCalls.push(name)
      return name === 'dsh-r'
    },
  }
}

describe('crawl', () => {
  it('discovers, classifies, resolves npm install target and writes both indexes', async () => {
    const { fn } = setUpFetch()
    const result = await crawl(options(fn, 'full'))
    expect(result.entries).toBe(1)
    expect(result.errors).toEqual([])
    expect(result.partial).toBe(false)

    const raw = await readFile(join(outDir, 'index.json'), 'utf8')
    const index = validateIndexFile(JSON.parse(raw) as unknown)
    const entry = index.entries[0]!
    expect(entry.repo).toBe('o/r')
    expect(entry.variants.map((v) => v.type).sort()).toEqual(['plugin', 'skill'])
    const plugin = entry.variants.find((v) => v.type === 'plugin')!
    expect(plugin.installTarget).toBe('npm:dsh-r')
    expect(plugin.registry).toBe('npm')
    expect(entry.maturity).toBeGreaterThan(0)

    const f1 = JSON.parse(await readFile(join(outDir, 'index.format1.json'), 'utf8')) as {
      plugins: Array<{ name: string }>
    }
    expect(f1.plugins.map((p) => p.name)).toEqual(['dsh-r'])
  })

  it('reuses the tree cache and the entry cache on an incremental rerun', async () => {
    const first = setUpFetch()
    await crawl(options(first.fn, 'full'))
    const treeCallsAfterFirst = first.calls.filter((u) => u === TREE_URL).length

    const second = setUpFetch()
    const result = await crawl(options(second.fn, 'incremental'))
    expect(result.entries).toBe(1)
    expect(second.calls.filter((u) => u === TREE_URL)).toHaveLength(0)
    expect(treeCallsAfterFirst).toBe(1)
    expect(second.calls.filter((u) => u.includes('raw.githubusercontent.com'))).toHaveLength(0)
  })

  it('falls back to a git install target when the npm package does not exist', async () => {    const { fn } = setUpFetch()
    const opts = options(fn, 'full')
    opts.npmProbe = async () => false
    await crawl(opts)
    const index = validateIndexFile(JSON.parse(await readFile(join(outDir, 'index.json'), 'utf8')) as unknown)
    const plugin = index.entries[0]!.variants.find((v) => v.type === 'plugin')!
    expect(plugin.installTarget).toBe('git+https://github.com/o/r')
    expect(plugin.registry).toBeNull()
  })

  it('shares the limit across every query so later queries are not starved', async () => {
    const repoItem = (fullName: string) => ({
      full_name: fullName,
      default_branch: 'main',
      description: 'plugin repo',
      stargazers_count: 10,
      license: { spdx_id: 'MIT' },
      archived: false,
      fork: false,
      pushed_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-02T00:00:00Z',
      topics: ['dsh-plugin'],
      homepage: null,
    })
    const fn: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes('/search/repositories')) {
        const q = decodeURIComponent(new URL(url).searchParams.get('q') ?? '')
        const prefix = q.includes('topic:first') ? 'first' : 'second'
        return Response.json({
          items: Array.from({ length: 10 }, (_, i) => repoItem(`${prefix}/r${i}`)),
        })
      }
      if (url.includes('/git/trees/')) {
        return Response.json({ truncated: false, tree: [{ path: 'package.json', type: 'blob' }] })
      }
      if (url.startsWith('https://raw.githubusercontent.com/')) {
        return new Response(JSON.stringify({ name: 'dsh-x', version: '1.0.0', dsh: { bundle: {} } }), {
          status: 200,
        })
      }
      return new Response('nf', { status: 404 })
    }
    const opts = { ...options(fn, 'full'), limit: 4, queries: ['topic:first', 'topic:second'] }
    await crawl(opts)
    const index = validateIndexFile(
      JSON.parse(await readFile(join(outDir, 'index.json'), 'utf8')) as unknown,
    )
    const names = index.entries.map((entry) => entry.repo ?? '')
    const owners = names.map((name) => name.split('/')[0])
    expect(owners.filter((owner) => owner === 'first')).toHaveLength(2)
    expect(owners.filter((owner) => owner === 'second')).toHaveLength(2)
  })
})
