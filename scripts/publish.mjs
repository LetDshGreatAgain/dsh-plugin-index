#!/usr/bin/env node
/**
 * 发布助手：创建仓库 → push → 开启 Pages → 触发首次构建。
 * 用法：GITHUB_TOKEN=xxx node scripts/publish.mjs [--repo NAME] [--dir PATH] [--desc TEXT] [--no-pages] [--no-dispatch]
 * token 需要 repo + workflow 两个 scope；只从环境变量或 --token 读取，绝不写入磁盘。
 */
import { execFileSync } from 'node:child_process'
import { argv } from 'node:process'

const args = argv.slice(2)
function flag(name) {
  const i = args.indexOf(name)
  return i === -1 ? undefined : args[i + 1]
}
const has = (name) => args.includes(name)

const token = flag('--token') ?? process.env.GITHUB_TOKEN ?? process.env.IDX_TOKEN
if (!token) {
  console.error('missing token: pass --token or set GITHUB_TOKEN')
  process.exit(2)
}
const repoName = flag('--repo') ?? 'dsh-plugin-index'
const dir = flag('--dir') ?? '.'
const description =
  flag('--desc') ?? 'DSH 插件索引：每日扫描 GitHub，产出可被 agent 检索的插件/技能目录'
const API = 'https://api.github.com'
const headers = {
  authorization: `Bearer ${token}`,
  accept: 'application/vnd.github+json',
  'user-agent': 'dsh-publish-script',
  'x-github-api-version': '2022-11-28',
}

async function api(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    /* 非 JSON（402 等） */
  }
  return { status: res.status, json, text }
}

function git(...a) {
  return execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

const me = await api('GET', '/user')
if (me.status !== 200) {
  console.error(`token invalid: HTTP ${me.status} ${me.text.slice(0, 200)}`)
  process.exit(1)
}
const owner = me.json.login
console.log(`auth: ${owner}`)

const full = `${owner}/${repoName}`
let exists = (await api('GET', `/repos/${full}`)).status === 200
if (!exists) {
  const created = await api('POST', '/user/repos', {
    name: repoName,
    description,
    private: false,
    has_issues: true,
    has_wiki: false,
    auto_init: false,
  })
  if (created.status !== 201) {
    console.error(`create failed: HTTP ${created.status} ${created.text.slice(0, 300)}`)
    process.exit(1)
  }
  console.log(`created ${full}`)
  exists = true
} else {
  console.log(`repo ${full} already exists`)
}

const remote = `https://x-access-token:${token}@github.com/${full}.git`
try {
  git('remote', 'get-url', 'origin')
  git('remote', 'set-url', 'origin', remote)
} catch {
  git('remote', 'add', 'origin', remote)
}
git('push', '-u', 'origin', 'HEAD:main', '--force')
git('remote', 'set-url', 'origin', `https://github.com/${full}.git`)
console.log(`pushed → https://github.com/${full}`)

if (!has('--no-pages')) {
  const pages = await api('POST', `/repos/${full}/pages`, { source: { branch: 'main', path: '/public' } })
  const after = await api('GET', `/repos/${full}/pages`)
  const url = after.json?.html_url ?? ''
  if (pages.status === 201 || pages.status === 409 || after.status === 200) {
    console.log(`pages: ${url || 'enabled'} (首次构建需要几分钟)`)
  } else {
    console.log(`pages: HTTP ${pages.status} ${pages.text.slice(0, 200)} — 可到 Settings → Pages 手动开启 (main /public)`)
  }
}

if (!has('--no-dispatch')) {
  const run = await api('POST', `/repos/${full}/actions/workflows/daily.yml/dispatches`, { ref: 'main' })
  console.log(run.status === 204 ? 'dispatched daily-index' : `dispatch: HTTP ${run.status} ${run.text.slice(0, 200)}`)
}
