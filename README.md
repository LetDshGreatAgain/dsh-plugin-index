# dsh-plugin-index

DSH 插件的**机器可读索引**。每天由中国时区 02:17 的 GitHub Actions 扫描 GitHub 上的 DSH 插件仓库，产出三份 JSON，供 [dsh-plugin-scout](https://github.com/dacqedqwdwsa/dsh-plugin-scout) 检索与推荐。

## 产出

| 文件 | 用途 |
| --- | --- |
| `docs/index.json` | 完整索引：每个仓库的变体分类、成熟度分、安装目标 |
| `docs/index.format1.json` | DSH 原生「插件市场」格式（兼容官方 `@deepseek-ai/dsh-plugin-market`） |
| `docs/native.json` | DSH 自带的工具与内置插件清单 |
| `docs/entries/<owner>__<name>.json` | 分片，供发现器按需读取 |

部署在 GitHub Pages：

- `https://dacqedqwdwsa.github.io/dsh-plugin-index/index.json`
- `https://dacqedqwdwsa.github.io/dsh-plugin-index/index.format1.json`
- `https://dacqedqwdwsa.github.io/dsh-plugin-index/native.json`

## 分类口径

| type | 判定 |
| --- | --- |
| `plugin` | 含 `cordis.patch.yml`，或 `package.json` 里有 `dsh.bundle` |
| `skill` | 仓库内有 `**/SKILL.md` 目录 |
| `mcp` | `package.json` 有 `bin` 且依赖 `@modelcontextprotocol/sdk` |
| `preset` | `presets/**/*.yaml` |

**仓库名不代表任何东西**，一切以文件内容为准。子包（`packages/*`、`apps/*`、`plugins/*` 下的 `package.json`）按目录计算安装目标，互不覆盖。

`installTarget` 取值：

- `npm:<name>` —— 仓库同名包在 npm 上存在（探测 `registry.npmjs.org/<name>`）
- `git+https://github.com/<repo>` —— 非 npm 分发
- `git+https://github.com/<repo>#path:<dir>` —— monorepo 中的子包
- `null` —— skill / preset，目录即内容

`maturity` 是 0–100 分：stars 30 / 最近提交 30 / license 10 / README 10 / 测试 10 / npm 月下载 10，**分数只用于排序，不是质量背书**。

## 在 DSH 里安装

三种方式任选，见 [dsh-plugin-scout 的安装指南](https://github.com/dacqedqwdwsa/dsh-plugin-scout#安装)。

## 本地运行

```bash
npm ci
npm test
IDX_TOKEN=<你的 GitHub PAT> npx tsx src/cli.ts crawl --limit 50 --out public --cache .cache --seeds data/seeds.json
npx tsx src/cli.ts native --dsh-dir . --out public
```

- 无 token 也能跑（限流 60 次/小时，约 50 个仓库就会耗尽）
- `--full` 忽略增量缓存，`--incremental`（默认）按 `pushed_at` 复用旧条目
- token 只需要 `repo` + `workflow` 两个 scope

### 搜索 query 池

`src/crawl.ts` 里 `DEFAULT_QUERIES = [...CORE_QUERIES, ...DEV_QUERIES]`：

- `CORE_QUERIES`：`topic:dsh-plugin`、`topic:dsh-skill`、`dsh-plugin in:name`、`deepseek-harness plugin in:readme`
- `DEV_QUERIES`：开发工具垂类，用 `dsh-plugin <英文工程词> in:name,description`（code / test / review / mcp / browser / git / skill / lsp）再补 `dsh-skill`、`deepseek harness skill`。裸 `dsh <词>` 会撞上大量名字带 dsh 的无关仓库，必须带 `dsh-plugin` 限定。

`limit` 会**按 query 数量均分**（每条 query 一个预算），再按预算翻页，保证后面的开发类 query 不会被第一条 query 的一整页吃光名额。

临时换 query 池不用改代码：
```bash
# 用 | 或换行分隔；不能用逗号（query 本身含 in:name,description）
DSH_INDEX_QUERIES='dsh-plugin mcp in:name,description|dsh-skill in:name,description' npx tsx src/cli.ts crawl ...
# 或在默认池后追加
DSH_INDEX_EXTRA_QUERIES='dsh-plugin rag in:name,description' npx tsx src/cli.ts crawl ...
```

## 收录你的仓库

发 PR 在 `data/seeds.json` 的 `repos` 数组里加一行仓库全名即可；每日构建会自动覆盖。

## 发布（维护者）

本机 `github.com:443` 不可达、只有 `api.github.com` 通（FastGithub 本地转发），所以不用 `git push`，改为纯 API 上传：

```powershell
$env:GITHUB_TOKEN='<PAT, scope=repo+workflow>'
$env:NODE_TLS_REJECT_UNAUTHORIZED='0'   # 仅因为本机有 FastGithub 的 MITM 证书
node scripts/publish-api.mjs --repo dsh-plugin-index
```

它做四件事：建仓库（已存在则跳过）、用 Git Data API 把当前工作区全部已跟踪文件提交成一个 commit、开启 Pages（`main` / `docs`）、手动触发一次 `daily-index`。

## License

MIT
