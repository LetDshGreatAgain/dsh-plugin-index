/**
 * 成熟度打分（规格 §5.3）。0..100 的整数，用于排序与"是否值得推荐"的门槛。
 *
 * 权重：stars 30 / 新鲜度 30 / license 10 / README 10 / 测试 10 / 下载 10。
 * 没有下载量（未发 npm）时不惩罚，只把这 10 分留空——否则 skill 类仓库会被系统性压分。
 */
export interface MaturityInput {
  stars: number
  lastCommit: string
  now: string
  license: string | null
  hasReadme: boolean
  hasTests: boolean
  npmDownloads: number | null
}

const STAR_CEILING = 5000
const DOWNLOAD_CEILING = 20000
const FRESHNESS_HALF_LIFE_DAYS = 180

function logScore(value: number, ceiling: number, weight: number): number {
  if (value <= 0) return 0
  return weight * Math.min(1, Math.log10(1 + value) / Math.log10(1 + ceiling))
}

function daysBetween(from: string, to: string): number | null {
  const a = Date.parse(from)
  const b = Date.parse(to)
  if (Number.isNaN(a) || Number.isNaN(b)) return null
  return Math.max(0, (b - a) / 86_400_000)
}

export function scoreMaturity(input: MaturityInput): number {
  let score = 0

  score += logScore(input.stars, STAR_CEILING, 30)

  const days = daysBetween(input.lastCommit, input.now)
  if (days !== null) {
    score += 30 * Math.exp(-days / FRESHNESS_HALF_LIFE_DAYS)
  }

  if (input.license) score += 10
  if (input.hasReadme) score += 10
  if (input.hasTests) score += 10
  if (input.npmDownloads !== null) score += logScore(input.npmDownloads, DOWNLOAD_CEILING, 10)

  return Math.max(0, Math.min(100, Math.round(score)))
}
