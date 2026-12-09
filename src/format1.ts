/**
 * format 1 投影（规格 §5.6 兼容层）。
 *
 * 只投影"装了就能用"的 npm 插件：有包名 + 有合法 SemVer 版本。
 * skill / mcp / preset 在 format 1 里没有对应语义，故意不投影——
 * 我们自己的索引（schema 1）才是完整数据源，format 1 只是给官方市场客户端的兼容视图。
 */
import type { MarketIndex, MarketPlugin } from '@deepseek-ai/dsh-plugin-market-index'
import type { Entry, IndexFile, Variant } from './types.js'

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?(?:\+[0-9A-Za-z-.]+)?$/

export interface Format1Options {
  title?: string
  description?: string
}

function toPlugin(entry: Entry, variant: Variant): MarketPlugin | null {
  const name = variant.npmName
  const version = variant.npmVersion
  if (!name || !version || !SEMVER.test(version)) return null

  const published = Math.floor(Date.parse(entry.lastCommit) / 1000)
  const description = entry.description.trim()
  const homepage = entry.links.homepage?.trim()
  return {
    name,
    title: name,
    ...(description ? { description } : {}),
    ...(homepage ? { homepage } : {}),
    repository: {
      url: entry.links.repo,
      ...(variant.source.path ? { directory: variant.source.path } : {}),
    },
    metadata: {
      keywords: entry.keywords,
      labels: [],
      sortKeys: {},
    },
    versions: [{
      version,
      publishTimestamp: Number.isFinite(published) ? published : 0,
      source: { type: 'npm' },
      engines: {},
    }],
  }
}

export function toFormat1(index: IndexFile, _indexUrl: string, options: Format1Options = {}): MarketIndex {
  const plugins: MarketPlugin[] = []
  const seen = new Set<string>()

  for (const entry of index.entries) {
    for (const variant of entry.variants) {
      if (variant.type !== 'plugin') continue
      const plugin = toPlugin(entry, variant)
      if (!plugin || seen.has(plugin.name)) continue
      seen.add(plugin.name)
      plugins.push(plugin)
    }
  }

  return {
    format: 1,
    title: options.title ?? 'DSH Plugin Index',
    ...(options.description ? { description: options.description } : {}),
    metadata: { categories: {}, labels: {}, sortKeys: {} },
    plugins,
  }
}
