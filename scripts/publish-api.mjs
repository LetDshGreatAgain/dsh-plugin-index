#!/usr/bin/env node
/**
 * 纯 API 发布（不依赖 git push / github.com 可达性），适合国内网络或本机只有 api.github.com 可达的场景。
 * 用 Git Data API 一次性提交：blob → tree → commit → ref。
 *
 * 用法：
 *   $env:NODE_TLS_REJECT_UNAUTHORIZED='0'   # 仅当本机有 FastGithub 之类 MITM 代理时
 *   $env:GITHUB_TOKEN='ghp_xxx'; node scripts/publish-api.mjs [--repo dsh-plugin-index] [--desc "..."] [--no-pages] [--no-dispatch]
 *
 * token scope: repo + workflow；只从环境变量读取。
 */
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const args = process.argv.slice(2)
const flag = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined)

const token = process.env.GITHUB_TOKEN ?? process.env.IDX_TOKEN
if (!token) {
  console.error('missing GITHUB_TOKEN')
  process.exit(2)
}
const repoName = flag('--repo') ?? 'dsh-plugin-index'
const description =
  flag('--desc') ?? 'DSH 插件索引：每日扫描 GitHub，产出可被 agent 检索的插件/技能目录（含官方市场格式与原生能力清单）'
const API = 'https://api.github.com'
const H = {
  authorization: `Bearer ${token}`,
  accept: 'application/vnd.github+json',
  'content-type': 'application/json',
  'user-agent': 'dsh-index-publisher',
  'x-github-api-version': '2022-11-28',
}

async function api(method, path, body) {
  const res = await fetch(`${API}${path}`, { method, headers: H, body: body ? JSON.stringify(body) : undefined })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {}
  if (res.status >= 400) {
    const msg = json?.message ?? text.slice(0, 300)
    throw new Error(`${method} ${path} → ${res.status} ${msg}`)
  }
  return json
}

const me = await api('GET', '/user')
const owner = me.login
const full = `${owner}/${repoName}`
console.log(`auth: ${owner}`)

let head = null
try {
  const existing = await api('GET', `/repos/${full}`)
  head = existing.default_branch
  console.log(`repo exists: ${full} (default branch ${head})`)
} catch (error) {
  if (!/→ 404/.test(error.message)) throw error
  await api('POST', '/user/repos', {
    name: repoName,
    description,
    private: false,
    has_wiki: false,
    auto_init: false,
  })
  console.log(`created ${full}`)
  // 空仓库不能直接用 Git Data API（blobs 会 409），先用 contents API 落一个初始化提交
  await api('PUT', `/repos/${full}/contents/.gitkeep`, {
    message: 'chore: init',
    content: Buffer.from('\n').toString('base64'),
  })
  head = 'main'
}

const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
  .split(/\r?\n/)
  .map((s) => s.trim())
  .filter(Boolean)
console.log(`files: ${files.length}`)

// 空仓库需要父提交为空；已有仓库则接在默认分支头后面
let parents = []
if (head) {
  let ref = null
  try {
    ref = await api('GET', `/repos/${full}/git/ref/heads/${head}`)
  } catch {
    // 仓库存在但一条提交都没有：Git Data API 会 409，先用 contents API 落初始化提交
    await api('PUT', `/repos/${full}/contents/.gitkeep`, {
      message: 'chore: init',
      content: Buffer.from('\n').toString('base64'),
    })
    ref = await api('GET', `/repos/${full}/git/ref/heads/${head}`)
  }
  parents = ref?.object?.sha ? [ref.object.sha] : []
}

const tree = []
for (const path of files) {
  const buf = await readFile(join(root, path))
  const blob = await api('POST', `/repos/${full}/git/blobs`, {
    content: buf.toString('base64'),
    encoding: 'base64',
  })
  tree.push({ path, mode: '100644', type: 'blob', sha: blob.sha })
}

const newTree = await api('POST', `/repos/${full}/git/trees`, { tree })
// 远端提交信息取本地最新提交的标题，便于回查
const subject = execFileSync('git', ['log', '-1', '--format=%s'], { cwd: root, encoding: 'utf8' }).trim()
const commit = await api('POST', `/repos/${full}/git/commits`, {
  message: subject || 'chore: sync',
  tree: newTree.sha,
  parents,
})

if (!head) {
  await api('POST', `/repos/${full}/git/refs`, { ref: 'refs/heads/main', sha: commit.sha })
  console.log(`pushed initial commit ${commit.sha.slice(0, 7)} → main`)
} else {
  await api('PATCH', `/repos/${full}/git/refs/heads/${head}`, { sha: commit.sha, force: true })
  console.log(`pushed commit ${commit.sha.slice(0, 7)} → ${head}`)
}

if (!args.includes('--no-pages')) {
  try {
    await api('POST', `/repos/${full}/pages`, { source: { branch: 'main', path: '/docs' } })
  } catch (error) {
    if (!/→ 409/.test(error.message)) console.log(`pages: ${error.message}`)
  }
  const pages = await api('GET', `/repos/${full}/pages`).catch(() => null)
  console.log(`pages: ${pages?.html_url ?? '已开启，构建需要几分钟'}`)
}

if (!args.includes('--no-dispatch')) {
  try {
    await api('POST', `/repos/${full}/actions/workflows/daily.yml/dispatches`, { ref: 'main' })
    console.log('dispatched daily-index (需要先设置 IDX_TOKEN secret，否则以匿名限流运行)')
  } catch (error) {
    console.log(`dispatch: ${error.message}`)
  }
}

console.log(`\ndone → https://github.com/${full}`)
