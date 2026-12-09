import { describe, it, expect } from 'vitest'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { collectNativeFeatures, loadOverrides } from './native.js'

const here = dirname(fileURLToPath(import.meta.url))
const fixtureDir = join(here, '..', 'test', 'fixtures', 'dsh-install')
const overridesPath = join(here, '..', 'data', 'native-overrides.json')

describe('collectNativeFeatures', () => {
  it('includes curated tool overrides with non-empty summaries', async () => {
    const features = await collectNativeFeatures({ dshDir: fixtureDir, overridesPath })
    const search = features.find((f) => f.id === 'web_search')
    expect(search).toMatchObject({ kind: 'tool', source: 'override' })
    expect(features.every((f) => f.summary.length > 0)).toBe(true)
  })

  it('adds scanned @deepseek-ai packages as bundled entries', async () => {
    const features = await collectNativeFeatures({ dshDir: fixtureDir, overridesPath })
    const tools = features.find((f) => f.id === 'dsh-tools')
    expect(tools).toMatchObject({ kind: 'plugin', source: 'bundled' })
    expect(tools?.summary).toContain('defineTool')
  })

  it('never emits duplicate ids', async () => {
    const features = await collectNativeFeatures({ dshDir: fixtureDir, overridesPath })
    expect(new Set(features.map((f) => f.id)).size).toBe(features.length)
  })

  it('falls back to overrides only when the dsh dir is missing', async () => {
    const features = await collectNativeFeatures({
      dshDir: join(here, 'no-such-dir'),
      overridesPath,
    })
    expect(features.length).toBeGreaterThan(0)
    expect(features.every((f) => f.source === 'override')).toBe(true)
  })
})

describe('loadOverrides', () => {
  it('returns {} for a missing file instead of throwing', async () => {
    expect(await loadOverrides(join(here, 'nope.json'))).toEqual({})
  })
})
