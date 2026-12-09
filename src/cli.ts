#!/usr/bin/env node
/**
 * 命令行入口：`crawl` 构建索引，`native` 生成本机原生能力清单。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { crawl, DEFAULT_QUERIES } from './crawl.js'
import { GitHubClient } from './github.js'
import { collectNativeFeatures } from './native.js'
import type { NativeFeature } from './types.js'

interface Flags {
  full: boolean
  incremental: boolean
  limit: number
  out: string
  cache: string
  dshDir: string | undefined
  seeds: string | undefined
  overrides: string
}

function readFlags(values: Record<string, unknown>): Flags {
  const num = (v: unknown, fallback: number): number => {
    const n = Number(v)
    return Number.isFinite(n) && n > 0 ? n : fallback
  }
  return {
    full: values.full === true,
    incremental: values.incremental === true,
    limit: num(values.limit, 100),
    out: typeof values.out === 'string' ? values.out : 'public',
    cache: typeof values.cache === 'string' ? values.cache : '.cache',
    dshDir: typeof values['dsh-dir'] === 'string' ? values['dsh-dir'] : undefined,
    seeds: typeof values.seeds === 'string' ? values.seeds : undefined,
    overrides: typeof values.overrides === 'string' ? values.overrides : 'data/native-overrides.json',
  }
}

async function readSeeds(path: string | undefined): Promise<string[]> {
  if (!path) return []
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as { repos?: unknown }
    return Array.isArray(parsed.repos) ? parsed.repos.filter((r): r is string => typeof r === 'string') : []
  } catch {
    return []
  }
}

async function runCrawl(flags: Flags): Promise<number> {
  const mode = flags.full ? 'full' : 'incremental'
  const client = new GitHubClient({
    token: process.env.IDX_TOKEN,
    cacheDir: flags.cache,
  })
  const seeds = await readSeeds(flags.seeds)

  const result = await crawl({
    client,
    mode,
    limit: flags.limit,
    outDir: flags.out,
    cacheDir: flags.cache,
    now: new Date().toISOString(),
    queries: DEFAULT_QUERIES,
    seeds,
    log: (m) => process.stdout.write(`${m}\n`),
  })

  process.stdout.write(
    `\ncrawl done: ${result.entries} entries, ${result.variants} variants, ` +
      `${result.errors.length} errors${result.partial ? ', PARTIAL (rate limited)' : ''}\n`,
  )
  return 0
}

async function runNative(flags: Flags): Promise<number> {
  if (!flags.dshDir) {
    process.stderr.write('native: --dsh-dir is required (path to a directory containing node_modules/@deepseek-ai)\n')
    return 2
  }
  const features = await collectNativeFeatures({ dshDir: flags.dshDir, overridesPath: flags.overrides })
  await mkdir(flags.out, { recursive: true })
  const payload: { schema: 1; generatedAt: string; features: NativeFeature[] } = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    features,
  }
  await writeFile(join(flags.out, 'native.json'), JSON.stringify(payload, null, 2), 'utf8')
  process.stdout.write(`native: wrote ${features.length} features to ${join(flags.out, 'native.json')}\n`)
  return 0
}

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      full: { type: 'boolean' },
      incremental: { type: 'boolean' },
      limit: { type: 'string' },
      out: { type: 'string' },
      cache: { type: 'string' },
      'dsh-dir': { type: 'string' },
      seeds: { type: 'string' },
      overrides: { type: 'string' },
    },
  })
  const command = positionals[0]
  const flags = readFlags(values)
  if (command === 'crawl') return runCrawl(flags)
  if (command === 'native') return runNative(flags)
  process.stderr.write('usage: cli.ts <crawl|native> [--full|--incremental] [--limit N] [--out DIR] [--dsh-dir DIR]\n')
  return 2
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((error: unknown) => {
    process.stderr.write(`fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
    process.exitCode = 1
  })
