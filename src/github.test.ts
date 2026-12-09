import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GitHubClient, RateLimitError, GitHubError } from './github.js'
import searchPage from '../test/fixtures/search-page.json' with { type: 'json' }
import treeSmall from '../test/fixtures/tree-small.json' with { type: 'json' }

type Responder = { status?: number; headers?: Record<string, string>; body?: unknown; text?: string }

function fakeFetch(responses: Record<string, Responder | ((url: string) => Responder)>) {
  const calls: string[] = []
  const fn = async (url: string) => {
    calls.push(String(url))
    const spec = responses[String(url)]
    if (!spec) return new Response('not found', { status: 404 })
    const r = typeof spec === 'function' ? spec(String(url)) : spec
    if (typeof r.text === 'string') {
      return new Response(r.text, { status: r.status ?? 200, headers: { 'content-type': 'text/plain', ...(r.headers ?? {}) } })
    }
    return new Response(JSON.stringify(r.body ?? {}), {
      status: r.status ?? 200,
      headers: { 'content-type': 'application/json', ...(r.headers ?? {}) },
    })
  }
  return { fn, calls }
}

let cacheDir: string
beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'dsh-idx-'))
})
afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true })
})

describe('searchRepos', () => {
  it('maps search items to RepoMeta', async () => {
    const { fn } = fakeFetch({
      'https://api.github.com/search/repositories?q=topic%3Adsh-plugin&per_page=100&page=1': { body: searchPage },
    })
    const c = new GitHubClient({ fetchImpl: fn, cacheDir })
    const repos = await c.searchRepos('topic:dsh-plugin', 1)
    expect(repos).toHaveLength(1)
    expect(repos[0]).toMatchObject({
      fullName: 'o/r',
      defaultBranch: 'main',
      description: 'A DSH plugin that does things',
      stars: 42,
      license: 'MIT',
      archived: false,
    })
  })

  it('returns [] when the search response has no items', async () => {
    const { fn } = fakeFetch({
      'https://api.github.com/search/repositories?q=x&per_page=100&page=1': { body: {} },
    })
    const c = new GitHubClient({ fetchImpl: fn, cacheDir })
    expect(await c.searchRepos('x', 1)).toEqual([])
  })
})

describe('getTree', () => {
  it('caches tree by repo@ref', async () => {
    const url = 'https://api.github.com/repos/o/r/git/trees/main?recursive=1'
    const { fn, calls } = fakeFetch({ [url]: { body: treeSmall } })
    const c = new GitHubClient({ fetchImpl: fn, cacheDir })
    const first = await c.getTree('o/r', 'main')
    const second = await c.getTree('o/r', 'main')
    expect(calls.filter((u) => u === url)).toHaveLength(1)
    expect(second).toEqual(first)
    expect(first.entries.map((e) => e.path)).toContain('package.json')
    expect(first.truncated).toBe(false)
  })

  it('throws GitHubError with status on 404', async () => {
    const { fn } = fakeFetch({})
    const c = new GitHubClient({ fetchImpl: fn, cacheDir })
    await expect(c.getTree('o/empty', 'main')).rejects.toBeInstanceOf(GitHubError)
  })
})

describe('rate limits', () => {
  it('throws RateLimitError with reset timestamp when quota is exhausted', async () => {
    const resetEpoch = 1767225600 // 2026-01-01T00:00:00Z
    const { fn } = fakeFetch({
      'https://api.github.com/search/repositories?q=y&per_page=100&page=1': {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetEpoch) },
        body: { message: 'API rate limit exceeded' },
      },
    })
    const c = new GitHubClient({ fetchImpl: fn, cacheDir })
    await expect(c.searchRepos('y', 1)).rejects.toThrow(/rate limit/i)
    const err = await c.searchRepos('y', 1).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RateLimitError)
    expect((err as RateLimitError).reset).toBe(new Date(resetEpoch * 1000).toISOString())
  })
})

describe('getRawFile', () => {
  it('reads raw content and returns null on 404', async () => {
    const ok = 'https://raw.githubusercontent.com/o/r/main/.dsh/skills/foo/SKILL.md'
    const { fn } = fakeFetch({
      [ok]: { text: '# Foo' },
      'https://raw.githubusercontent.com/o/r/main/missing.md': { status: 404 },
    })
    const c = new GitHubClient({ fetchImpl: fn, cacheDir })
    expect(await c.getRawFile('o/r', 'main', '.dsh/skills/foo/SKILL.md')).toBe('# Foo')
    expect(await c.getRawFile('o/r', 'main', 'missing.md')).toBeNull()
  })
})
