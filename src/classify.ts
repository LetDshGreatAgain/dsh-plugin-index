/**
 * 仓库分类器（规格 §5.2）。纯函数：所有文件内容由编排层预先取好。
 *
 * 判定顺序 plugin → skill → mcp → preset；同一 (type, path) 只保留一份。
 * `installTarget` 由编排层解析，这里只填 `npmName` 候选。
 */
import type { PkgJson, TreeEntry, Variant } from './types.js'

export interface ClassifyInput {
  repo: string
  ref: string
  tree: TreeEntry[]
  /** 目录 → package.json 内容；`''` 表示仓库根 */
  packages?: Record<string, PkgJson>
  /** skill 目录 → SKILL.md 内容；`''` 表示仓库根 */
  skills?: Record<string, string>
  /** 树被 GitHub 截断时拒绝分类 */
  truncated?: boolean
}

export interface ClassifyResult {
  variants: Variant[]
  reason?: string
}

const MCP_DEP = '@modelcontextprotocol/sdk'

function containsSkillFile(tree: TreeEntry[]): string[] {
  const dirs: string[] = []
  for (const entry of tree) {
    if (entry.type !== 'blob') continue
    if (!/^(.+\/)?SKILL\.md$/i.test(entry.path)) continue
    dirs.push(entry.path.replace(/\/?SKILL\.md$/i, ''))
  }
  return dirs
}

function containsPresetFile(tree: TreeEntry[]): string[] {
  return tree
    .filter((entry) => entry.type === 'blob' && /^presets\/.+\.ya?ml$/i.test(entry.path))
    .map((entry) => entry.path)
}

function dirOfManifest(path: string): string {
  return path === 'cordis.patch.yml' ? '' : path.replace(/\/cordis\.patch\.yml$/i, '')
}

export function classifyRepository(input: ClassifyInput): ClassifyResult {
  const { repo, ref, tree } = input
  const packages = input.packages ?? {}
  const skills = input.skills ?? {}

  if (input.truncated) {
    return { variants: [], reason: 'truncated tree: cannot classify reliably' }
  }

  const variants = new Map<string, Variant>()

  const push = (v: Variant): void => {
    const key = `${v.type}:${v.source.path}`
    if (!variants.has(key)) variants.set(key, v)
  }

  // --- plugin：cordis.patch.yml 是权威信号 ---
  const pluginDirs = new Set<string>()
  for (const entry of tree) {
    if (entry.type === 'blob' && /(^|\/)cordis\.patch\.yml$/i.test(entry.path)) {
      pluginDirs.add(dirOfManifest(entry.path))
    }
  }
  for (const [path, pkg] of Object.entries(packages)) {
    if (pkg.dsh?.bundle) pluginDirs.add(path)
  }
  for (const path of pluginDirs) {
    push({
      type: 'plugin',
      installTarget: null,
      registry: null,
      source: { repo, ref, path },
      requiresRestart: true,
      npmName: packages[path]?.name ?? null,
    })
  }

  // --- skill：SKILL.md 所在目录 ---
  const skillDirs = new Set([...containsSkillFile(tree), ...Object.keys(skills)])
  for (const path of skillDirs) {
    push({
      type: 'skill',
      installTarget: null,
      registry: null,
      source: { repo, ref, path },
      requiresRestart: false,
    })
  }

  // --- mcp：可执行 bin + MCP SDK 依赖 ---
  for (const [path, pkg] of Object.entries(packages)) {
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }
    if (pkg.bin && deps[MCP_DEP]) {
      push({
        type: 'mcp',
        installTarget: null,
        registry: null,
        source: { repo, ref, path },
        requiresRestart: true,
        npmName: pkg.name ?? null,
      })
    }
  }

  // --- preset：presets/**/*.yml ---
  for (const path of containsPresetFile(tree)) {
    push({
      type: 'preset',
      installTarget: null,
      registry: null,
      source: { repo, ref, path },
      requiresRestart: true,
    })
  }

  const list = [...variants.values()].sort((a, b) =>
    a.type === b.type ? a.source.path.localeCompare(b.source.path) : a.type.localeCompare(b.type),
  )
  if (list.length === 0) {
    return { variants: [], reason: 'no dsh artifacts (plugin/skill/mcp/preset) in tree' }
  }
  return { variants: list }
}
