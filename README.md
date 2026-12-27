# TokenFjord（鲸湾）

[简体中文](README.zh-CN.md) · Orca for Windows · 0.4.6

Find out which project, bot or model drove a spike in token usage. TokenFjord reads local usage records, groups them by Orca identity and estimates the equivalent API cost in USD. The dashboard is in Simplified Chinese.

![Wide view with seven daily bars, input and output totals, model rankings and project costs](docs/overview.png)

*All screenshots use synthetic events and fictitious projects rendered with the plugin UI in an isolated browser.*

## Install from GitHub

Use Orca desktop **1.4.321 or later** on Windows with the local default profile. The readers target the 1.4.321 database layout. Changes in Orca or an agent can affect coverage. Enable plugins in **Settings → Plugins**. The Orca CLI and Git must be available on the host. No build, dependency installation or API key is needed.

**Before approving**, review the [worker](worker.mjs) and the access described below. In an Orca terminal, run

```sh
orca plugin install bearbrick/orca-tokenfjord@main --json
```

On first install, expect `approval_required` (exit 3). Check the repository, commit, publisher `bearbrick`, contributions and permissions. If you trust them, run the exact command in `error.data.command` with its approval fingerprint. Orca pins the resolved commit. To update to the latest commit on `main` or uninstall, use the corresponding command.

```sh
orca plugin update bearbrick.tokenfjord --json
orca plugin uninstall bearbrick.tokenfjord --json
```

The Git install uses `bearbrick.tokenfjord`. Inspecting a folder shows `local.tokenfjord`. Choose one installation. Groups, rates, the start date and the cache are isolated from earlier local builds. The wide view uses its own `.tokenfjord` extension.

## Explore the dashboard

- **Quick check** — Open **TokenFjord** in the right sidebar, or run `orca plugin open bearbrick.tokenfjord --panel usage --json`. The first scan can take time. The default covers seven local calendar days including today.
- **Investigate a spike** — Choose **+ → TokenFjord · 宽版** in the tab bar. This opens a dashboard in an untitled editor. No file needs saving. Click a bar to inspect a day, then a model or member to narrow the results. **明细** shows individual events. **重置** resets filters. In compact numbers, 万 means 10,000 and 亿 means 100 million.
- **Compare related work** — Use **新建文件夹** to group projects and bots. In **管理分组**, moving a member moves its history too. Deleting a group keeps its members and usage. Groups plus **未分组** (ungrouped) cover all attributed usage. **仅 Orca 工作树** restricts the view to worktrees.

| Sidebar with the Agent picker | Managing a project and a bot together |
| --- | --- |
| ![Gemini selected in the sidebar](docs/sidebar.png) | ![Folder membership dialog with two members selected](docs/folders.png) |

## What counts

**Agent** identifies the record source. **模型** identifies the model recorded for an event. A source can report several model families.

| Agent | Local evidence | Pricing coverage |
| --- | --- | --- |
| Codex | Active and archived rollout JSONL, including Zstandard archives | Selected GPT models. Cumulative usage is differenced and replayed turns are deduplicated. Only verified request amounts are priced. |
| Claude | Claude Code project JSONL | Selected Claude models, including cache reads and writes with known duration. |
| Gemini | Antigravity CLI conversation databases (internally `AGY`) | Gemini 4 Neon and Hydrogen, plus recognized Claude models. The standalone Gemini CLI is outside this reader. |
| OpenCode | SQLite assistant messages in either supported schema | A valid positive message cost takes priority. Otherwise the provider and model must match a known or manually entered rate. |

**DeepSeek** calls recorded by OpenCode appear under OpenCode with their recorded model. There is no built-in DeepSeek rate or separate DeepSeek Harness (dsh/ACP) reader.

**Attribution.** Native session IDs connect events to local workspaces, projects and bot chats. Dispatched workers count toward their own projects when identifiable. Without a direct mapping, only an exact, unambiguous local root can qualify. A shared name or parent directory is insufficient. Missing or conflicting evidence, deleted logs and remote-only sessions can leave gaps. Local activity outside Orca using the same root may be included.

**Start date.** On a successful scan the worker saves local midnight on the day of the first valid Orca event (`orca-stats.json` → `aggregates.firstEventAt`). It uses the saved date on later scans. Without either source, totals stay paused. Check local Orca statistics and click **刷新**. The scanner processes history before applying date filters to preserve differences and deduplication.

**Estimates.** Total tokens = input (including cache reads and writes) + output (including identifiable reasoning). Avoid adding those subsets again. [Built-in rates](pricing.mjs) use an Orca 1.4.321 and [Google AI Studio](https://aistudio.google.com/docs/pricing) snapshot. Rates can change. Subscriptions, discounts and actual bills can differ. **未计价** means unpriced and `*` marks a known subtotal. In **费率 → 补价**, enter USD per million tokens for uncached input, cache reads, output and cache writes. This recalculates eligible historical gaps for that exact agent, provider and model.

## Access and local data

**The trusted worker runs with your OS account’s access.** Its two Orca grants are `workspace:read` for project and workspace lists and `storage:own` for groups, manual rates and the start date. These grants do not sandbox Node filesystem access. The plugin makes no network requests.

- The worker uses `ORCA_USER_DATA_PATH` or, by default, `%APPDATA%\orca`. It reads local stats and opens `profiles/local-default/profile-state.db`, `orchestration.db` and `agent-session-domain.db` read-only to match identities. It checks supported agent directories under the user profile (`.codex`, `.claude`, `.gemini/antigravity-cli`, `.local/share/opencode`) and in Orca-managed account directories. See [discovery](scan.mjs) and [identity matching](identity.mjs).
- JSONL records can contain conversations. They pass through memory during parsing. The worker does not save message bodies in its index or send them to the dashboard. Names, IDs, model labels and amounts shown in your own UI can be sensitive.
- The worker keeps a compressed index under `plugins-data/tokenfjord/<module-hash>/usage-v1.bin` relative to the Orca data directory. The directory suffix derives from the module URL, so moving a copy can trigger a fresh scan. The index contains times, model/provider labels, counts, pricing evidence, offsets and hashed identifiers. Hashing is not encryption. Treat the cache as private.
- **刷新** checks for changes. **⋯ → 全量重建** rereads sources while retaining groups, prices and the start date. If a scan fails, check the displayed timestamp before relying on a previous snapshot. To clear residual cache after stopping the worker, remove only its `usage-v1.bin` and any `usage-v1.bin.next` in that directory.

## Verify a checkout

From the repository root with Node.js 24.4+ and the Orca CLI, run

```sh
orca plugin validate . --json
orca plugin inspect . --json
orca plugin check . --json
node --test
```

Review code first. Checks and tests can execute local code. The tests use synthetic data and temporary storage. The HTML editor check is static. For a visual check after installation, compare the same date and filters in both views and confirm that changing Agent updates the available models.

[MIT license](LICENSE) · [Third-party references and notices](NOTICE)
