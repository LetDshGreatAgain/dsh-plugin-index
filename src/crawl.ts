/**
 * 构建编排（规格 §5.1–§5.4）。
 *
 * discover → tree → 分类 → installTarget → 打分 → 写索引。
 * 增量模式用 `pushed_at` 判断仓库是否变化，未变化的直接复用上次的 Entry。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildIndex, writeIndex } from './build-index.js'
import { classifyRepository } from './classify.js'
import { toFormat1 } from './format1.js'
import { GitHubClient, GitHubError, RateLimitError, type TreeResult } from './github.js'
import { scoreMaturity } from './maturity.js'
import type { Entry, PkgJson, RepoMeta, TreeEntry, Variant } from './types.js'

export type NpmProbe = (name: string) => Promise<boolean>

export interface CrawlOptions {
  client: GitHubClient
  mode: 'full' | 'incremental'
  limit: number
  outDir: string
  cacheDir: string
  now: string
  queries?: string[]
  seeds?: string[]
  npmProbe?: NpmProbe
  concurrency?: number
  log?: (message: string) => void
}

export interface CrawlError {
  repo: string
  error: string
}

export interface CrawlResult {
  entries: number
  variants: number
  errors: CrawlError[]
  partial: boolean
}

export const PACKAGE_DIR_PATTERN = /(^|\/)(packages|apps|plugins)\/[^/]+\/package\.json$/
const MAX_RAW_PER_REPO = 20

interface CachedEntry {
  pushedAt: string
  entry: Entry
}

export async function defaultNpmProbe(name: string): Promise<boolean> {
  try {
    const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(5000),
    })
    return res.ok
  } catch {
    return false
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= items.length) return
      results[index] = await fn(items[index]!, index)
    }
  })
  await Promise.all(workers)
  return results
}

function entryCachePath(cacheDir: string, repo: string): string {
  return join(cacheDir, 'entries', `${repo.replace('/', '__')}.json`)
}

async function readCachedEntry(cacheDir: string, repo: string): Promise<CachedEntry | null> {
  try {
    const raw = await readFile(entryCachePath(cacheDir, repo), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || typeof parsed.pushedAt !== 'string' || !isRecord(parsed.entry)) return null
    return parsed as unknown as CachedEntry
  } catch {
    return null
  }
}

async function writeCachedEntry(cacheDir: string, repo: string, value: CachedEntry): Promise<void> {
  const file = entryCachePath(cacheDir, repo)
  await mkdir(join(cacheDir, 'entries'), { recursive: true })
  await writeFile(file, JSON.stringify(value), 'utf8')
}

function hasReadme(tree: TreeEntry[]): boolean {
  return tree.some((e) => e.type === 'blob' && /^README(\.[a-z]+)?$/i.test(e.path))
}

function hasTests(tree: TreeEntry[]): boolean {
  return tree.some((e) =>
    e.type === 'tree'
      ? /(^|\/)(test|tests|__tests__)$/.test(e.path)
      : /(\.test|\.spec)\.[cm]?[jt]sx?$/.test(e.path),
  )
}

/** 找出需要读取的 package.json 目录：根 + 常见 monorepo 布局，最多 8 个。 */
function packageDirs(tree: TreeEntry[]): string[] {
  const dirs: string[] = []
  for (const entry of tree) {
    if (entry.type !== 'blob' || !entry.path.endsWith('package.json')) continue
    if (entry.path === 'package.json') {
      dirs.push('')
      continue
    }
    if (PACKAGE_DIR_PATTERN.test(entry.path)) {
      dirs.push(entry.path.slice(0, -'/package.json'.length))
    }
  }
  return [...new Set(dirs)].slice(0, 8)
}

function skillDirs(tree: TreeEntry[]): string[] {
  return tree
    .filter((e) => e.type === 'blob' && /^(.+\/)?SKILL\.md$/i.test(e.path))
    .map((e) => e.path.replace(/\/?SKILL\.md$/i, ''))
    .slice(0, 8)
}

function keywordsOf(meta: RepoMeta, variants: Variant[]): string[] {
  const fromVariants = variants.map((v) => v.type)
  return [...new Set([...meta.topics, ...fromVariants])]
}

async function resolveInstallTarget(
  repo: string,
  variant: Variant,
  npmProbe: NpmProbe,
): Promise<Variant> {
  if (variant.type === 'skill' || variant.type === 'preset') return variant
  const name = variant.npmName
  if (name && (await npmProbe(name))) {
    return { ...variant, installTarget: `npm:${name}`, registry: 'npm' }
  }
  const suffix = variant.source.path ? `#path:${variant.source.path}` : ''
  return { ...variant, installTarget: `git+https://github.com/${repo}${suffix}`, registry: null }
}

async function fetchPackageJsons(
  client: GitHubClient,
  repo: string,
  ref: string,
  dirs: string[],
): Promise<Record<string, PkgJson>> {
  const out: Record<string, PkgJson> = {}
  for (const dir of dirs) {
    const pkg = await client.getPackageJson(repo, ref, dir)
    if (pkg) out[dir] = pkg
  }
  return out
}

async function fetchSkills(
  client: GitHubClient,
  repo: string,
  ref: string,
  dirs: string[],
): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const dir of dirs) {
    const file = dir === '' ? 'SKILL.md' : `${dir}/SKILL.md`
    const text = await client.getRawFile(repo, ref, file)
    if (text !== null) out[dir] = text
  }
  return out
}

async function buildEntry(
  client: GitHubClient,
  meta: RepoMeta,
  tree: TreeResult,
  npmProbe: NpmProbe,
  now: string,
): Promise<Entry | null> {
  const repo = meta.fullName
  const ref = meta.defaultBranch

  const pkgDirs = packageDirs(tree.entries)
  const skillDirList = skillDirs(tree.entries)
  const rawBudget = Math.min(MAX_RAW_PER_REPO, pkgDirs.length + skillDirList.length)
  const packages = await fetchPackageJsons(client, repo, ref, pkgDirs.slice(0, rawBudget))
  const skills = await fetchSkills(client, repo, ref, skillDirList.slice(0, Math.max(0, rawBudget - pkgDirs.length)))

  const classified = classifyRepository({
    repo,
    ref,
    tree: tree.entries,
    packages,
    skills,
    truncated: tree.truncated,
  })

  const variants: Variant[] = []
  for (const variant of classified.variants) {
    const version = packages[variant.source.path]?.version ?? null
    variants.push(await resolveInstallTarget(repo, { ...variant, npmVersion: version }, npmProbe))
  }

  // 技能合集类仓库可能有上百个 SKILL.md，截断以免单条记录把分片撑爆；插件/preset/mcp 不截断
  const skillVariants = variants.filter((v) => v.type === 'skill')
  const effective =
    skillVariants.length > MAX_SKILLS_PER_REPO
      ? [...variants.filter((v) => v.type !== 'skill'), ...skillVariants.slice(0, MAX_SKILLS_PER_REPO)]
      : variants

  const pkgRoot = packages['']
  const name = pkgRoot?.name ?? meta.fullName.split('/')[1] ?? meta.fullName
  const description = meta.description ?? pkgRoot?.description ?? ''

  return {
    repo,
    name,
    description,
    keywords: keywordsOf(meta, variants),
    stars: meta.stars,
    lastCommit: meta.pushedAt,
    license: meta.license,
    archived: meta.archived,
    maturity: scoreMaturity({
      stars: meta.stars,
      lastCommit: meta.pushedAt,
      now,
      license: meta.license,
      hasReadme: hasReadme(tree.entries),
      hasTests: hasTests(tree.entries),
      npmDownloads: null,
    }),
    variants: effective,
    links: {
      repo: `https://github.com/${repo}`,
      npm: pkgRoot?.name ? `https://www.npmjs.com/package/${pkgRoot.name}` : null,
      homepage: meta.homepage,
    },
  }
}

async function discover(options: CrawlOptions): Promise<{ repos: RepoMeta[]; partial: boolean }> {
  const { client, limit } = options
  const repos = new Map<string, RepoMeta>()
  const add = (meta: RepoMeta): void => {
    if (repos.size < limit && !repos.has(meta.fullName)) repos.set(meta.fullName, meta)
  }

  for (const full of options.seeds ?? []) {
    if (repos.size >= limit) break
    try {
      add(await client.getRepo(full))
    } catch {
      continue
    }
  }

  // query 池按「每 query 固定预算」取用，而不是一条 query 吃满 limit 再换下一条：
  // 否则第一条 `topic:dsh-plugin` 的一页就能占满 100 个名额，后面的开发类 query
  // 永远轮不到。把 limit 平均分给每条 query，每条 query 翻页直到用自己的预算，
  // 这样池子里每条 query 都能有贡献，单 query 时又等于原来的全量行为。
  const queries = options.queries ?? []
  const base = queries.length > 0 ? Math.floor(limit / queries.length) : 0
  const extra = queries.length > 0 ? limit % queries.length : 0
  for (let qi = 0; qi < queries.length && repos.size < limit; qi += 1) {
    const query = queries[qi]!
    const budget = base + (qi < extra ? 1 : 0)
    if (budget <= 0) continue
    const startSize = repos.size
    for (let page = 1; page <= 10 && repos.size < limit; page += 1) {
      if (repos.size - startSize >= budget) break
      try {
        const batch = await client.searchRepos(query, page)
        if (batch.length === 0) break
        for (const meta of batch) {
          if (repos.size - startSize >= budget || repos.size >= limit) break
          add(meta)
        }
        // 不足一页说明没有下一页；GitHub 对越界页返回 404/422，同样视为结束
        if (batch.length < 100) break
      } catch (error) {
        if (error instanceof RateLimitError) return { repos: [...repos.values()], partial: true }
        if (error instanceof GitHubError && (error.status === 404 || error.status === 422)) break
        throw error
      }
    }
  }

  return { repos: [...repos.values()], partial: false }
}

const MAX_SKILLS_PER_REPO = 80

export const CORE_QUERIES = [
  'topic:dsh-plugin',
  'topic:dsh-skill',
  'dsh-plugin in:name',
  'deepseek-harness plugin in:readme',
]

/**
 * 开发工具类关键词：索引对「开发」这个垂类召回一直偏弱——中文 query 在 GitHub
 * 搜索里几乎无效，必须用英文的工程词去撞；而裸 `dsh <词>` 会撞上一大堆名字里
 * 带 dsh 的无关仓库（实测 2000+ 且前排不相关），所以统一用 `dsh-plugin <词>`
 * 这个限定词，实测前排都是生态内仓库。
 */
export const DEV_QUERIES = [
  'dsh-plugin code in:name,description',
  'dsh-plugin test in:name,description',
  'dsh-plugin review in:name,description',
  'dsh-plugin mcp in:name,description',
  'dsh-plugin browser in:name,description',
  'dsh-plugin git in:name,description',
  'dsh-plugin skill in:name,description',
  'dsh-plugin lsp in:name,description',
  'dsh-skill in:name,description',
  'deepseek harness skill in:name,description',
]

export const DEFAULT_QUERIES = [...CORE_QUERIES, ...DEV_QUERIES]

export async function crawl(options: CrawlOptions): Promise<CrawlResult> {
  const { client, limit, mode, now } = options
  const npmProbe = options.npmProbe ?? defaultNpmProbe
  const log = options.log ?? (() => {})

  const discovered = await discover(options)
  const errors: CrawlError[] = []
  let partial = discovered.partial

  const entries = await mapLimit(discovered.repos.slice(0, limit), options.concurrency ?? 4, async (meta) => {
    const cached = mode === 'incremental' ? await readCachedEntry(options.cacheDir, meta.fullName) : null
    if (cached && cached.pushedAt === meta.pushedAt) {
      log(`cached ${meta.fullName}`)
      return cached.entry
    }
    try {
      const tree = await client.getTree(meta.fullName, meta.defaultBranch)
      if (tree.truncated) {
        errors.push({ repo: meta.fullName, error: 'truncated tree' })
        log(`skip ${meta.fullName}: truncated tree`)
        return null
      }
      const entry = await buildEntry(client, meta, tree, npmProbe, now)
      if (entry) await writeCachedEntry(options.cacheDir, meta.fullName, { pushedAt: meta.pushedAt, entry })
      log(`indexed ${meta.fullName} (${entry?.variants.length ?? 0} variants)`)
      return entry
    } catch (error) {
      if (error instanceof RateLimitError) {
        partial = true
        log(`rate limited at ${meta.fullName}`)
        return null
      }
      const message = error instanceof Error ? error.message : String(error)
      errors.push({ repo: meta.fullName, error: message })
      log(`error ${meta.fullName}: ${message}`)
      return null
    }
  })

  const kept = entries.filter((e): e is Entry => e !== null)
  const index = buildIndex(kept, now)
  await writeIndex(index, options.outDir)

  const format1 = toFormat1(index, `${options.outDir}/index.json`)
  await mkdir(options.outDir, { recursive: true })
  await writeFile(join(options.outDir, 'index.format1.json'), JSON.stringify(format1), 'utf8')
  await writeFile(
    join(options.outDir, 'errors.json'),
    JSON.stringify({ generatedAt: now, partial, errors }, null, 2),
    'utf8',
  )

  return {
    entries: index.counts.entries,
    variants: Object.values(index.counts.variants).reduce((a, b) => a + b, 0),
    errors,
    partial,
  }
}
