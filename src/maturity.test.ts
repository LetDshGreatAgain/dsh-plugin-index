import { describe, it, expect } from 'vitest'
import { scoreMaturity } from './maturity.js'

const now = '2026-12-08T00:00:00Z'

describe('scoreMaturity', () => {
  it('scores a dead, unlicensed, undocumented repo below 20', () => {
    expect(scoreMaturity({
      stars: 0, lastCommit: '2020-01-01T00:00:00Z', now, license: null,
      hasReadme: false, hasTests: false, npmDownloads: null,
    })).toBeLessThan(20)
  })

  it('scores a fresh, licensed, tested, popular repo above 85', () => {
    expect(scoreMaturity({
      stars: 5000, lastCommit: '2026-12-01T00:00:00Z', now, license: 'MIT',
      hasReadme: true, hasTests: true, npmDownloads: 20000,
    })).toBeGreaterThan(85)
  })

  it('is monotonic in commit recency', () => {
    const fresh = scoreMaturity({
      stars: 100, lastCommit: '2026-11-08T00:00:00Z', now, license: 'MIT',
      hasReadme: true, hasTests: false, npmDownloads: null,
    })
    const stale = scoreMaturity({
      stars: 100, lastCommit: '2024-12-01T00:00:00Z', now, license: 'MIT',
      hasReadme: true, hasTests: false, npmDownloads: null,
    })
    expect(fresh).toBeGreaterThan(stale)
  })

  it('keeps the result inside 0..100', () => {
    for (const stars of [0, 1, 100, 1_000_000]) {
      const score = scoreMaturity({
        stars, lastCommit: now, now, license: 'Apache-2.0',
        hasReadme: true, hasTests: true, npmDownloads: 10_000_000,
      })
      expect(score).toBeGreaterThanOrEqual(0)
      expect(score).toBeLessThanOrEqual(100)
    }
  })

  it('treats an unparsable commit date as stale', () => {
    expect(scoreMaturity({
      stars: 0, lastCommit: 'not-a-date', now, license: null,
      hasReadme: false, hasTests: false, npmDownloads: null,
    })).toBeLessThan(5)
  })
})
