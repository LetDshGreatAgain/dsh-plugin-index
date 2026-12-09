/**
 * 索引汇总与分片输出（规格 §5.6）。
 *
 * `index.json` 只放摘要（不含 README 等大字段），每条详情单独写
 * `entries/<owner>__<name>.json`，客户端按需拉取。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  emptyVariantCounts,
  validateIndexFile,
  type Entry,
  type IndexFile,
} from './types.js'

export function shardName(repo: string): string {
  return repo.replace('/', '__')
}

export function buildIndex(entries: Entry[], generatedAt: string): IndexFile {
  const sorted = [...entries].sort((a, b) =>
    b.maturity === a.maturity ? a.repo.localeCompare(b.repo) : b.maturity - a.maturity,
  )
  const variants = emptyVariantCounts()
  for (const e of sorted) for (const v of e.variants) variants[v.type] += 1
  return {
    schema: 1,
    generatedAt,
    counts: { entries: sorted.length, variants },
    entries: sorted,
  }
}

export async function writeIndex(index: IndexFile, outDir: string): Promise<void> {
  await mkdir(join(outDir, 'entries'), { recursive: true })
  await writeFile(join(outDir, 'index.json'), JSON.stringify(index), 'utf8')
  for (const entry of index.entries) {
    await writeFile(join(outDir, 'entries', `${shardName(entry.repo)}.json`), JSON.stringify(entry), 'utf8')
  }
}

export async function loadIndex(outDir: string): Promise<IndexFile | null> {
  try {
    const raw = await readFile(join(outDir, 'index.json'), 'utf8')
    return validateIndexFile(JSON.parse(raw) as unknown)
  } catch {
    return null
  }
}

export async function loadEntry(outDir: string, repo: string): Promise<Entry | null> {
  try {
    const raw = await readFile(join(outDir, 'entries', `${shardName(repo)}.json`), 'utf8')
    return JSON.parse(raw) as Entry
  } catch {
    return null
  }
}
