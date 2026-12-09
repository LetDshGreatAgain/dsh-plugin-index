/**
 * 原生能力清单（规格 §5.5）：回答"这东西 DSH 本来就内置吗"。
 *
 * 两个来源：
 * 1. `data/native-overrides.json` —— 人工维护的工具级条目（web_search、subagent…）；
 * 2. 扫描 `dshDir/node_modules/@deepseek-ai/dsh-*` 的 package.json —— 内置模块。
 * 同名时 overrides 胜出。
 */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { NativeFeature } from './types.js'

export interface NativeOverrides {
  [id: string]: {
    kind?: NativeFeature['kind']
    summary?: string
    packageName?: string
  }
}

export interface CollectOptions {
  dshDir: string
  overridesPath?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function loadOverrides(path: string | undefined): Promise<NativeOverrides> {
  if (!path) return {}
  try {
    const raw = await readFile(path, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return {}
    const out: NativeOverrides = {}
    for (const [id, value] of Object.entries(parsed)) {
      if (!isRecord(value)) continue
      const entry: NativeOverrides[string] = {}
      if (typeof value.kind === 'string') entry.kind = value.kind as NativeFeature['kind']
      if (typeof value.summary === 'string') entry.summary = value.summary
      if (typeof value.packageName === 'string') entry.packageName = value.packageName
      out[id] = entry
    }
    return out
  } catch {
    return {}
  }
}

function inferKind(name: string): NativeFeature['kind'] {
  if (name.includes('skill')) return 'skill'
  if (name.includes('command')) return 'command'
  return 'plugin'
}

async function scanPackages(dshDir: string): Promise<NativeFeature[]> {
  const scopeDir = join(dshDir, 'node_modules', '@deepseek-ai')
  let names: string[]
  try {
    names = await readdir(scopeDir)
  } catch {
    return []
  }

  const features: NativeFeature[] = []
  for (const dirName of names) {
    if (!dirName.startsWith('dsh')) continue
    try {
      const raw = await readFile(join(scopeDir, dirName, 'package.json'), 'utf8')
      const pkg: unknown = JSON.parse(raw)
      if (!isRecord(pkg)) continue
      const summary = typeof pkg.description === 'string' ? pkg.description : ''
      if (!summary) continue
      features.push({
        id: typeof pkg.name === 'string' ? pkg.name.replace(/^@deepseek-ai\//, '') : dirName,
        kind: inferKind(dirName),
        summary,
        packageName: typeof pkg.name === 'string' ? pkg.name : undefined,
        source: 'bundled',
      })
    } catch {
      continue
    }
  }
  return features
}

export async function collectNativeFeatures(options: CollectOptions): Promise<NativeFeature[]> {
  const overrides = await loadOverrides(options.overridesPath)
  const scanned = await scanPackages(options.dshDir)

  const byId = new Map<string, NativeFeature>()
  for (const feature of scanned) byId.set(feature.id, feature)

  for (const [id, override] of Object.entries(overrides)) {
    const existing = byId.get(id)
    const summary = override.summary ?? existing?.summary ?? ''
    if (!summary) continue
    byId.set(id, {
      id,
      kind: override.kind ?? existing?.kind ?? 'tool',
      summary,
      ...(override.packageName ?? existing?.packageName
        ? { packageName: override.packageName ?? existing?.packageName }
        : {}),
      source: 'override',
    })
  }

  return [...byId.values()].sort((a, b) =>
    a.kind === b.kind ? a.id.localeCompare(b.id) : a.kind.localeCompare(b.kind),
  )
}
