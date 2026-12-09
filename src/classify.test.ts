import { describe, it, expect } from 'vitest'
import { classifyRepository } from './classify.js'
import type { PkgJson, TreeEntry } from './types.js'

function blob(path: string): TreeEntry { return { path, type: 'blob' } }
function tree(path: string): TreeEntry { return { path, type: 'tree' } }

const base = { repo: 'o/r', ref: 'main' }

describe('classifyRepository', () => {
  it('detects a single root plugin from cordis.patch.yml + dsh.bundle', () => {
    const r = classifyRepository({
      ...base,
      tree: [blob('package.json'), blob('cordis.patch.yml'), tree('src'), blob('src/index.ts')],
      packages: { '': { name: 'dsh-hello', dsh: { bundle: {} } } },
    })
    expect(r.variants).toHaveLength(1)
    expect(r.variants[0]).toMatchObject({
      type: 'plugin',
      installTarget: null,
      source: { repo: 'o/r', ref: 'main', path: '' },
      requiresRestart: true,
      npmName: 'dsh-hello',
    })
  })

  it('emits one plugin per sub-package in a monorepo', () => {
    const r = classifyRepository({
      ...base,
      tree: [
        blob('package.json'),
        blob('packages/a/package.json'),
        blob('packages/a/cordis.patch.yml'),
        blob('packages/b/package.json'),
      ],
      packages: {
        'packages/a': { name: 'dsh-a', dsh: { bundle: {} } },
        'packages/b': { name: 'dsh-b', dsh: { bundle: {} } },
      },
    })
    const plugins = r.variants.filter((v) => v.type === 'plugin')
    expect(plugins.map((v) => v.source.path).sort()).toEqual(['packages/a', 'packages/b'])
    expect(plugins.map((v) => v.npmName).sort()).toEqual(['dsh-a', 'dsh-b'])
  })

  it('detects skill directories at root and under .dsh/skills', () => {
    const r = classifyRepository({
      ...base,
      tree: [blob('SKILL.md'), blob('.dsh/skills/foo/SKILL.md'), blob('.dsh/skills/foo/README.md')],
      skills: { '': '# root', '.dsh/skills/foo': '# foo' },
    })
    const skills = r.variants.filter((v) => v.type === 'skill')
    expect(skills.map((v) => v.source.path).sort()).toEqual(['', '.dsh/skills/foo'])
    expect(skills.every((v) => v.requiresRestart === false)).toBe(true)
  })

  it('detects a preset from presets/*.yml', () => {
    const r = classifyRepository({ ...base, tree: [blob('presets/fast.yml'), blob('README.md')] })
    expect(r.variants).toHaveLength(1)
    expect(r.variants[0]).toMatchObject({ type: 'preset', source: { path: 'presets/fast.yml' } })
  })

  it('detects an mcp server from bin + @modelcontextprotocol/sdk', () => {
    const pkgs: Record<string, PkgJson> = {
      '': { name: 'my-mcp', bin: { 'my-mcp': 'bin.js' }, dependencies: { '@modelcontextprotocol/sdk': '^1.0.0' } },
    }
    const r = classifyRepository({ ...base, tree: [blob('package.json')], packages: pkgs })
    expect(r.variants).toHaveLength(1)
    expect(r.variants[0]).toMatchObject({ type: 'mcp', requiresRestart: true })
  })

  it('returns no variants when nothing matches', () => {
    const r = classifyRepository({ ...base, tree: [blob('README.md'), blob('src/index.ts')] })
    expect(r.variants).toEqual([])
    expect(r.reason).toBeTruthy()
  })

  it('refuses to classify a truncated tree and says why', () => {
    const r = classifyRepository({
      ...base,
      truncated: true,
      tree: [blob('package.json')],
      packages: { '': { name: 'x', dsh: { bundle: {} } } },
    })
    expect(r.variants).toEqual([])
    expect(r.reason).toMatch(/truncated/i)
  })

  it('dedupes the same plugin discovered twice', () => {
    const r = classifyRepository({
      ...base,
      tree: [blob('package.json'), blob('cordis.patch.yml')],
      packages: { '': { name: 'dsh-hello', dsh: { bundle: {} } } },
    })
    expect(r.variants.filter((v) => v.type === 'plugin')).toHaveLength(1)
  })
})
