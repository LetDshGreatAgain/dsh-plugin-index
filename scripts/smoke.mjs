#!/usr/bin/env node
/**
 * 对线上索引做契约冒烟：三个 JSON 都能取到、结构正确、条目可用。
 * 用法：node scripts/smoke.mjs [--base URL] [--index PATH]
 *   --base   默认 https://dacqedqwdwsa.github.io/dsh-plugin-index
 *   --index  本地 index.json 路径（离线自检，跳过 format1/native）
 */
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const args = process.argv.slice(2)
function flag(name) {
  const i = args.indexOf(name)
  return i === -1 ? undefined : args[i + 1]
}

const base = flag('--base') ?? 'https://dacqedqwdwsa.github.io/dsh-plugin-index'
const localIndex = flag('--index')
const failures = []

function check(cond, msg) {
  if (!cond) failures.push(msg)
}

async function loadJson(url, local) {
  if (local) return JSON.parse(await readFile(resolve(local), 'utf8'))
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`)
  return res.json()
}

const index = await loadJson(`${base}/index.json`, localIndex)

check(index.schema === 1, 'index.schema must be 1')
check(typeof index.generatedAt === 'string' && index.generatedAt.length > 0, 'index.generatedAt missing')
check(Array.isArray(index.entries), 'index.entries must be an array')
check(index.entries.length > 0, 'index.entries is empty')
check(
  index.counts?.entries === index.entries.length,
  `index.counts.entries (${index.counts?.entries}) != entries.length (${index.entries.length})`,
)

for (const entry of index.entries.slice(0, 50)) {
  const label = entry.repo ?? '(no repo)'
  check(Array.isArray(entry.variants), `${label}: variants must be an array`)
  check(typeof entry.maturity === 'number', `${label}: maturity missing`)
  for (const v of entry.variants ?? []) {
    check(['plugin', 'skill', 'mcp', 'preset'].includes(v.type), `${label}: bad variant type ${v.type}`)
    if (v.type === 'plugin') {
      check(
        typeof v.installTarget === 'string' && /^(npm:|git\+https:\/\/)/.test(v.installTarget),
        `${label}: plugin without usable installTarget`,
      )
    }
    check(typeof v.source?.repo === 'string', `${label}: variant source.repo missing`)
  }
}

if (!localIndex) {
  const format1 = await loadJson(`${base}/index.format1.json`)
  check(Array.isArray(format1.plugins), 'format1.plugins must be an array')
  for (const p of format1.plugins.slice(0, 50)) {
    const v = p.versions?.[0]?.version
    check(typeof p.name === 'string' && /^\d+\.\d+\.\d+/.test(v ?? ''), `format1: bad plugin ${p.name}@${v}`)
  }

  const native = await loadJson(`${base}/native.json`)
  check(Array.isArray(native.features) && native.features.length > 0, 'native.features must be a non-empty array')
  for (const f of native.features.slice(0, 50)) {
    check(typeof f.id === 'string' && f.id.length > 0, 'native: feature without id')
    check(['tool', 'plugin', 'skill'].includes(f.kind), `native: bad kind for ${f.id}`)
  }
}

if (failures.length > 0) {
  console.error(`✗ smoke failed (${failures.length})`)
  for (const f of failures.slice(0, 20)) console.error(`  - ${f}`)
  process.exit(1)
}
console.log(`✓ smoke passed — ${index.entries.length} entries, ${localIndex ? 'local only' : `${base} reachable`}`)
