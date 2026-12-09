/**
 * 索引数据契约（规格 §5.3 / §5.4）。
 *
 * 这些类型同时被爬虫（生产）与插件（消费）使用；改动需要同版本发布。
 */

/** 一个仓库能被 DSH 消费的产物类型。 */
export type VariantType = 'plugin' | 'skill' | 'mcp' | 'preset'

/** 变体在仓库内的坐标；`path` 为空串表示仓库根。 */
export interface VariantSource {
  /** `owner/name` */
  repo: string
  /** 读取 tree 时使用的分支名或 commit sha */
  ref: string
  /** 仓库内相对目录，`''` 表示根 */
  path: string
}

/** 从 `@deepseek-ai/dsh-plugin-market-index` 的 market index 粘来的仓库元数据。 */
export interface RepoMeta {
  fullName: string
  defaultBranch: string
  description: string | null
  stars: number
  license: string | null
  archived: boolean
  /** push 时间（ISO），用于增量判断 */
  pushedAt: string
  updatedAt: string
  topics: string[]
  homepage: string | null
  isFork: boolean
}

export interface TreeEntry {
  path: string
  type: 'blob' | 'tree'
}

/** 只声明管线真正读取的字段，其余靠索引签名兜住。 */
export interface PkgJson {
  name?: string
  version?: string
  description?: string
  bin?: unknown
  dsh?: { bundle?: unknown }
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

/** 可安装单元的变体。 */
export interface Variant {
  type: VariantType
  /** `npm:<name>` / `git+https://github.com/<owner>/<name>` / null（未知） */
  installTarget: string | null
  /** 安装走的注册表，目前只有 `npm` 或 null */
  registry: string | null
  source: VariantSource
  /** 安装后是否需要重启 DSH 才能生效 */
  requiresRestart: boolean
  /** 分类阶段的 npm 包名候选，编排层据此决定 installTarget */
  npmName?: string | null
  /** package.json 里的版本号，format 1 投影时用于生成 versions 条目 */
  npmVersion?: string | null
}

export interface EntryLinks {
  repo: string
  npm: string | null
  homepage: string | null
}

export interface Entry {
  repo: string
  name: string
  description: string
  keywords: string[]
  stars: number
  lastCommit: string
  license: string | null
  archived: boolean
  maturity: number
  variants: Variant[]
  links: EntryLinks
}

export type VariantCounts = Record<VariantType, number>

export interface IndexFile {
  schema: 1
  generatedAt: string
  counts: {
    entries: number
    variants: VariantCounts
  }
  entries: Entry[]
}

/** 原生能力条目，来自本机已装的官方 bundle（规格 §5.5）。 */
export interface NativeFeature {
  id: string
  kind: 'tool' | 'command' | 'plugin' | 'skill'
  summary: string
  packageName?: string
  source: 'bundled' | 'override'
}

const VARIANT_TYPES: readonly VariantType[] = ['plugin', 'skill', 'mcp', 'preset']

export function isVariantType(value: unknown): value is VariantType {
  return typeof value === 'string' && (VARIANT_TYPES as readonly string[]).includes(value)
}

export function emptyVariantCounts(): VariantCounts {
  return { plugin: 0, skill: 0, mcp: 0, preset: 0 }
}

function fail(path: string, expected: string, got: unknown): never {
  const shown = got === undefined ? 'undefined' : JSON.stringify(got)
  throw new Error(`${path}: expected ${expected}, got ${shown}`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateVariant(value: unknown, path: string): Variant {
  if (!isRecord(value)) fail(path, 'object', value)
  if (!isVariantType(value.type)) fail(`${path}.type`, 'one of plugin|skill|mcp|preset', value.type)
  if (value.installTarget !== null && typeof value.installTarget !== 'string') {
    fail(`${path}.installTarget`, 'string | null', value.installTarget)
  }
  if (value.registry !== null && typeof value.registry !== 'string') {
    fail(`${path}.registry`, 'string | null', value.registry)
  }
  const source = value.source
  if (!isRecord(source)) fail(`${path}.source`, 'object', source)
  if (typeof source.repo !== 'string') fail(`${path}.source.repo`, 'string', source.repo)
  if (typeof source.ref !== 'string') fail(`${path}.source.ref`, 'string', source.ref)
  if (typeof source.path !== 'string') fail(`${path}.source.path`, 'string', source.path)
  if (typeof value.requiresRestart !== 'boolean') {
    fail(`${path}.requiresRestart`, 'boolean', value.requiresRestart)
  }
  if (value.npmName !== undefined && value.npmName !== null && typeof value.npmName !== 'string') {
    fail(`${path}.npmName`, 'string | null | undefined', value.npmName)
  }
  if (value.npmVersion !== undefined && value.npmVersion !== null && typeof value.npmVersion !== 'string') {
    fail(`${path}.npmVersion`, 'string | null | undefined', value.npmVersion)
  }
  return value as unknown as Variant
}

function validateEntry(value: unknown, path: string): Entry {
  if (!isRecord(value)) fail(path, 'object', value)
  for (const key of ['repo', 'name', 'description', 'lastCommit'] as const) {
    if (typeof value[key] !== 'string') fail(`${path}.${key}`, 'string', value[key])
  }
  for (const key of ['stars', 'maturity'] as const) {
    if (typeof value[key] !== 'number') fail(`${path}.${key}`, 'number', value[key])
  }
  if (typeof value.archived !== 'boolean') fail(`${path}.archived`, 'boolean', value.archived)
  if (value.license !== null && typeof value.license !== 'string') {
    fail(`${path}.license`, 'string | null', value.license)
  }
  if (!Array.isArray(value.keywords)) fail(`${path}.keywords`, 'string[]', value.keywords)
  if (!Array.isArray(value.variants)) fail(`${path}.variants`, 'array', value.variants)
  value.variants.forEach((v, i) => validateVariant(v, `${path}.variants.${i}`))
  const links = value.links
  if (!isRecord(links)) fail(`${path}.links`, 'object', links)
  if (typeof links.repo !== 'string') fail(`${path}.links.repo`, 'string', links.repo)
  return value as unknown as Entry
}

/**
 * 校验从磁盘或网络读到的索引。错误信息带字段路径，便于定位是哪个仓库写坏了。
 */
export function validateIndexFile(value: unknown): IndexFile {
  if (!isRecord(value)) fail('index', 'object', value)
  if (value.schema !== 1) fail('index.schema', '1', value.schema)
  if (typeof value.generatedAt !== 'string') fail('index.generatedAt', 'string', value.generatedAt)
  const counts = value.counts
  if (!isRecord(counts)) fail('index.counts', 'object', counts)
  if (typeof counts.entries !== 'number') fail('index.counts.entries', 'number', counts.entries)
  const variants = counts.variants
  if (!isRecord(variants)) fail('index.counts.variants', 'object', variants)
  for (const t of VARIANT_TYPES) {
    if (typeof variants[t] !== 'number') fail(`index.counts.variants.${t}`, 'number', variants[t])
  }
  if (!Array.isArray(value.entries)) fail('index.entries', 'array', value.entries)
  value.entries.forEach((e, i) => validateEntry(e, `index.entries.${i}`))
  return value as unknown as IndexFile
}
