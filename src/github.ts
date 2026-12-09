/**
 * GitHub 访问层（规格 §11 错误处理）。
 *
 * 所有网络访问都经过这里，便于：
 * - 测试时注入 fetch，不触网；
 * - 统一限流/超时/重试/缓存；
 * - 保证 token 永远不出现在任何返回值里。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { PkgJson, RepoMeta, TreeEntry } from './types.js'

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export interface GitHubClientOptions {
  token?: string | undefined
  fetchImpl?: FetchLike | undefined
  cacheDir: string
  apiBase?: string
  rawBase?: string
  sleep?: (ms: number) => Promise<void>
  timeoutMs?: number
}

export interface TreeResult {
  entries: TreeEntry[]
  truncated: boolean
}

/** 非预期状态码（404/5xx 等）。调用方按仓库粒度跳过，不中断整次构建。 */
export class GitHubError extends Error {
  constructor(message: string, readonly status: number, readonly url: string) {
    super(message)
    this.name = 'GitHubError'
  }
}

/** 配额耗尽。构建应停止搜索并标记 partial。 */
export class RateLimitError extends Error {
  constructor(message: string, readonly reset: string | null) {
    super(message)
    this.name = 'RateLimitError'
  }
}

const UA = 'dsh-plugin-index'
const DEFAULT_TIMEOUT = 5000

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export function toRepoMeta(item: unknown): RepoMeta | null {
  if (!isRecord(item)) return null
  const fullName = asString(item.full_name)
  if (!fullName) return null
  const license = isRecord(item.license) ? asString(item.license.spdx_id) : null
  return {
    fullName,
    defaultBranch: asString(item.default_branch) ?? 'main',
    description: asString(item.description),
    stars: asNumber(item.stargazers_count),
    license,
    archived: item.archived === true,
    pushedAt: asString(item.pushed_at) ?? '',
    updatedAt: asString(item.updated_at) ?? '',
    topics: Array.isArray(item.topics) ? item.topics.filter((t): t is string => typeof t === 'string') : [],
    homepage: asString(item.homepage),
    isFork: item.fork === true,
  }
}

export class GitHubClient {
  private readonly token: string | undefined
  private readonly fetchImpl: FetchLike
  private readonly cacheDir: string
  private readonly apiBase: string
  private readonly rawBase: string
  private readonly sleep: (ms: number) => Promise<void>
  private readonly timeoutMs: number
  private readonly treeCache = new Map<string, TreeResult>()

  constructor(options: GitHubClientOptions) {
    this.token = options.token
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init))
    this.cacheDir = options.cacheDir
    this.apiBase = options.apiBase ?? 'https://api.github.com'
    this.rawBase = options.rawBase ?? 'https://raw.githubusercontent.com'
    this.sleep = options.sleep ?? defaultSleep
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      'user-agent': UA,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
    }
    if (this.token) headers.authorization = `Bearer ${this.token}`
    return headers
  }

  /** 发一次请求：处理超时、429/5xx 单次重试、403 配额、404。 */
  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    let lastError: unknown
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt > 0) await this.sleep(1000 * attempt)
      let res: Response
      try {
        res = await this.fetchImpl(url, {
          ...init,
          headers: { ...this.headers(), ...(init.headers as Record<string, string> | undefined) },
          signal: init.signal ?? AbortSignal.timeout(this.timeoutMs),
        })
      } catch (error) {
        lastError = error
        continue
      }
      if (res.ok) return res
      if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
        const resetEpoch = Number(res.headers.get('x-ratelimit-reset'))
        const reset = Number.isFinite(resetEpoch) && resetEpoch > 0 ? new Date(resetEpoch * 1000).toISOString() : null
        throw new RateLimitError(
          `github rate limit exhausted${reset ? `, reset at ${reset}` : ''}`,
          reset,
        )
      }
      const retryable = res.status === 429 || res.status >= 500
      if (retryable && attempt === 0) {
        lastError = new GitHubError(`github ${res.status} on ${url}`, res.status, url)
        continue
      }
      throw new GitHubError(`github ${res.status} on ${url}`, res.status, url)
    }
    throw lastError instanceof Error ? lastError : new GitHubError(`fetch failed on ${url}`, 0, url)
  }

  private async json(url: string): Promise<unknown> {
    const res = await this.request(url)
    return (await res.json()) as unknown
  }

  async searchRepos(query: string, page = 1): Promise<RepoMeta[]> {
    const q = encodeURIComponent(query)
    const url = `${this.apiBase}/search/repositories?q=${q}&per_page=100&page=${page}`
    const body = await this.json(url)
    const items = isRecord(body) && Array.isArray(body.items) ? body.items : []
    return items.map(toRepoMeta).filter((r): r is RepoMeta => r !== null)
  }

  async getRepo(repo: string): Promise<RepoMeta> {
    const url = `${this.apiBase}/repos/${repo}`
    const meta = toRepoMeta(await this.json(url))
    if (!meta) throw new GitHubError(`unexpected repo payload for ${repo}`, 200, url)
    return meta
  }

  private treeCachePath(repo: string, ref: string): string {
    return join(this.cacheDir, 'tree', `${repo.replace('/', '__')}__${ref}.json`)
  }

  async getTree(repo: string, ref: string): Promise<TreeResult> {
    const key = `${repo}@${ref}`
    const memoryHit = this.treeCache.get(key)
    if (memoryHit) return memoryHit

    const file = this.treeCachePath(repo, ref)
    const disk = await this.readTreeCache(file)
    if (disk) {
      this.treeCache.set(key, disk)
      return disk
    }

    const url = `${this.apiBase}/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`
    const body = await this.json(url)
    if (!isRecord(body) || !Array.isArray(body.tree)) {
      throw new GitHubError(`unexpected tree payload for ${repo}@${ref}`, 200, url)
    }
    const entries: TreeEntry[] = []
    for (const item of body.tree) {
      if (!isRecord(item)) continue
      const path = asString(item.path)
      const type = item.type === 'tree' ? 'tree' : item.type === 'blob' ? 'blob' : null
      if (!path || !type) continue
      entries.push({ path, type })
    }
    const result: TreeResult = { entries, truncated: body.truncated === true }
    this.treeCache.set(key, result)
    await this.writeTreeCache(file, result)
    return result
  }

  private async readTreeCache(file: string): Promise<TreeResult | null> {
    try {
      const raw = await readFile(file, 'utf8')
      const parsed: unknown = JSON.parse(raw)
      if (!isRecord(parsed) || !Array.isArray(parsed.entries)) return null
      const entries: TreeEntry[] = []
      for (const item of parsed.entries) {
        if (!isRecord(item)) continue
        const path = asString(item.path)
        const type = item.type === 'tree' ? 'tree' : item.type === 'blob' ? 'blob' : null
        if (path && type) entries.push({ path, type })
      }
      return { entries, truncated: parsed.truncated === true }
    } catch {
      return null
    }
  }

  private async writeTreeCache(file: string, result: TreeResult): Promise<void> {
    try {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, JSON.stringify(result), 'utf8')
    } catch {
      // 缓存写失败不影响本次构建
    }
  }

  async getRawFile(repo: string, ref: string, path: string): Promise<string | null> {
    const url = `${this.rawBase}/${repo}/${encodeURIComponent(ref)}/${path.split('/').map(encodeURIComponent).join('/')}`
    try {
      const res = await this.request(url)
      return await res.text()
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return null
      throw error
    }
  }

  async getPackageJson(repo: string, ref: string, path: string): Promise<PkgJson | null> {
    const file = path === '' ? 'package.json' : `${path}/package.json`
    const text = await this.getRawFile(repo, ref, file)
    if (text === null) return null
    try {
      const parsed = JSON.parse(text) as unknown
      return isRecord(parsed) ? (parsed as PkgJson) : null
    } catch {
      return null
    }
  }
}
