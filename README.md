# <img src="docs/icon.png" alt="" width="48"> TokenFjord（鲸湾）

[简体中文](README.zh-CN.md) · Orca desktop · Windows, macOS, Linux · 1.0.7

Find out which project, bot or model drove a spike in token usage. TokenFjord reads local usage records, groups them by Orca identity and estimates the equivalent API cost in USD. Open the dashboard in English or Simplified Chinese. **Auto** follows the Orca language when available, otherwise the browser language. Choose **English** or **中文** in the header to save a local preference. The two views read this preference when opened. System date pickers can follow your OS language.

![Wide view with seven daily bars, input and output totals, model rankings and project costs](docs/overview.png)

*All screenshots use synthetic events and fictitious projects rendered with the plugin UI in a local browser preview.*

Version 1.0.7 adds hourly usage in both views. Permissions and pricing are unchanged.

## Install from GitHub

Use Orca desktop **1.4.321 or later** with the local default profile. The readers target the 1.4.321 database layout. Changes in Orca or an agent can affect coverage. Enable plugins in **Settings → Plugins**. The Orca CLI and Git must be available on the host. No build, dependency installation or API key is needed.

Version 1.0.5 adds macOS and Linux support and fixes attribution for POSIX paths containing `::`. The test suite ran on Windows. Tests simulated macOS and Linux with synthetic profiles. Neither desktop has been tested natively.

On Linux, use `orca-ide` in place of `orca` in all examples outside an Orca terminal. The system command `orca` can start the GNOME screen reader.

**Before approving**, review the [worker](worker.mjs) and the access described below. In an Orca terminal, run

```sh
orca plugin install bearbrick/orca-tokenfjord@v1.0.7 --json
```

On first install, expect `approval_required` (exit 3). Check the repository, commit, publisher `bearbrick`, contributions and permissions. If you trust them, run the exact command in `error.data.command` with its approval fingerprint. Orca pins the resolved commit. **Review every update.** Updates from a version tag follow the newest version tag. An update with unchanged grants from the same repository may run new code without asking again. Inspect the changes before updating.

**Version 1.0.7 requests no additional access over 1.0.4.** If upgrading from an earlier version than 1.0.4, approve the `openUsage` command and its **Today** status bar binding. Both use the official Orca CLI to open the dashboard for this installation locally. To update or uninstall, use the corresponding command.

```sh
orca plugin update bearbrick.tokenfjord --json
orca plugin uninstall bearbrick.tokenfjord --json
```

The Git install uses `bearbrick.tokenfjord`. Inspecting a folder shows `local.tokenfjord`. Use one installation at a time. Each identity has separate storage. There is no automatic import of folders, language, rates or start date from other identities. The cache also depends on the module path. The wide view uses its own `.tokenfjord` extension.

## Explore the dashboard

The badge beside the title shows the installed manifest version. **Today** on the right of the desktop status bar counts all attributed local members for this local day, subject to **Usage start**. Temporary dashboard filters have no effect. Hover for the exact count, scope and snapshot time. **Pending** indicates a missing first use date, an expired or failed scan, or a scan still needed. A confirmed empty day shows zero. In **Auto**, the worker uses the system locale until a view supplies the Orca language.

- **Quick check** — With a workspace open, click the **Today** icon or text, or focus it and press Enter or Space. This opens **TokenFjord** in the right sidebar. The first scan can take time. The default covers seven local calendar days including today. Returning keeps your filters while Orca retains the hidden page. You can also click the whale tail in the sidebar or run `orca plugin open bearbrick.tokenfjord --panel usage --json` for the marketplace version.
- **Investigate a spike** — Choose **+ → TokenFjord · Wide / 宽版** in the tab bar. This opens a dashboard in an untitled editor. No file needs saving. Click a bar to inspect a day, then a model or member to narrow the results. **Details** shows individual events. **Reset** resets filters. English totals use K, M and B. Hover over a metric for its exact value.
- **Daily usage** starts **By time**. Each day stacks four local periods from midnight up, with purple, blue, orange and teal marking successive six-hour blocks. Select a legend item to highlight a period, then select it again to clear. **By type** shows the original token breakdown on the same daily scale. Both views remember the mode locally.
- **Hourly usage** sums each clock hour across all filtered days, including bars outside the visible area. The peak is the highest hourly sum, with ties going to the earliest hour. Hover, focus or tap an hour to read its count and share of the filtered total. Arrow keys move between bars. The chart uses deduplicated event times. Repeated hours at daylight saving transitions are combined, skipped hours stay empty and hatching marks upcoming hours on today’s chart.
- Select a daily bar, segment or date to filter the dashboard to that day. In **By time**, choose **View day details** for individual events. **Back to range** restores the prior dates. Turn on **Hide inactive days** to hide only days with zero tokens under the current filters. Days with free or unpriced tokens stay visible. The switch starts off and remembers your choice locally.
- **Compare related work** — Use **New folder** to group projects, Orca workspaces and bots. In **Manage folders**, moving a member moves its history too. Deleting a group keeps its members and usage. Groups plus **Ungrouped** cover all attributed usage. **Orca worktrees only** restricts the view to worktrees.

| Agent filter and DeepSeek in the sidebar | Folders and rates |
| --- | --- |
| ![Chinese agent menu and English DeepSeek selection](docs/sidebar.png) | ![A folder with three members and API rates by model](docs/folders.png) |

## Share an annual card

Use the share icon in either dashboard. **Fjord Leap** opens automatically. Select **Pixel Party** for the model mix and hourly distribution. The local calendar year starts on January 1 or your later Usage start and runs through the completed snapshot. The cards ignore temporary filters and use positive, attributed tokens from the existing ledger. Sessions are distinct per agent and native session ID. Trends switch from days to months after 62 days. Ties in peaks and streaks show the first occurrence. Only exact built-in public model IDs can appear. Other models and any beyond the top three are combined. No cost, project, bot, session ID or log is included.

**Save PNG** opens the Orca desktop save dialog for a 1600 × 1000 image. Preview and export stay local. Public sharing is optional. Review the selected card, choose **Share publicly via Orca**, then confirm publication to Orca Artifacts. Anyone with the link can view and forward it. Closing the dialog cannot stop an accepted request. If the result is unclear, check your Orca artifacts before publishing again. Use `orca artifacts list --json` and `orca artifacts delete <id> --json` to find and revoke a link. Revoking cannot remove copies.

## What counts

**Agent** identifies the record source. **Model** identifies the model recorded for an event. A source can report several model families.

| Agent | Local evidence | Pricing coverage |
| --- | --- | --- |
| Codex | Active and archived rollout JSONL, including Zstandard archives | Selected GPT models. Cumulative usage is differenced and replayed turns are deduplicated. Only verified request amounts are priced. |
| Claude | Claude Code project JSONL | Selected Claude models, including cache reads and writes with known duration. |
| Gemini | Antigravity CLI conversation databases (internally `AGY`) | Gemini 4 Neon and Hydrogen, plus recognized Claude models. The standalone Gemini CLI is outside this reader. |
| OpenCode | SQLite assistant messages in either supported schema | A valid positive message cost takes priority. Otherwise the provider and model must match a known or manually entered rate. |
| DeepSeek | [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh/ACP) with a direct local Orca native session match | Current API equivalents on selected official routes. Custom rates for eligible gaps. |

**DeepSeek coverage.** This agent represents the standalone Harness. DeepSeek calls from OpenCode stay under OpenCode. The reader targets dsh 0.3.0-rc.3, using `session.v4.jsonl` or its concatenated `.zstd` frames under `~/.dsh/sessions`. It counts settled usage, the last stream sample when needed, separate retries and metered compaction summaries. A retry without model evidence stays **Unknown model**. In the optional `.segments/sessions.sqlite` v2/v3 store, only synchronized `llm_calls` v1 rows matched to events are usable. Attempts without a derived count can be missing. Inherited fork prefixes are excluded. After merging both stores by session ID and event sequence, an update replaces the last settlement on the same turn and step unless a matching retry started. Missing retry metadata cannot establish a separate charge. Conflicts, unsupported logs, missing timestamps, incomplete counts and ambiguous ownership can reduce coverage. Expand **Source coverage** for diagnostics. The scan summary describes local files and metered sessions before dashboard filters.

**DeepSeek estimates.** The [API price snapshot](https://api-docs.deepseek.com/quick_start/pricing/) of December 27, 2026 applies to exact `deepseek-official` and `deepseek-account` routes with known cache splits and no cache writes. Per million tokens, uncached input / cache read / output cost $0.15 / $0.003 / $0.60 for `deepseek-flash` (also its documented legacy aliases `deepseek-v4-flash` and `deepseek-v4-flash-vision-exp`) or $0.66 / $0.022 / $1.98 for `deepseek-v4-pro` off-peak. Peak rates are double. Event times in [01:00,04:00) or [06:00,10:00) UTC on weekdays use peak rates except Chinese public holidays ([2026](https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm), [2027](https://www.gov.cn/zhengce/content/202611/content_7085101.htm)). Weekends are always off-peak. Potential peak windows outside the calendar and routes with cache writes have no built-in price. An unknown cache split preserves the total without a price. These are current equivalents at settlement time, which can differ from request start, historical rates and account charges. Search, OCR and other non-token fees are excluded.

**Orca folder workspaces.** A native handle can identify a local folder workspace even when it has no project or active bot. Its member key uses the local host and exact workspace ID. Host-created folders require a unique local profile entry. A chat marked with bot context needs an explicit owner-only principal and no competing bot or worker claim. This attributes usage to the workspace only. It makes no claim about a previous bot. Renaming a workspace preserves its group. Worktrees only excludes these folders. Opening or refreshing resolves the cached events again.

**Source coverage.** The DeepSeek line counts metered events and tokens without a unique owner after deduplication, using Usage start and the date range only. Other filters have no effect. These events stay out of totals, costs, groups, details, Today and annual cards. Missing measurements appear separately in the unfiltered scan summary. Context estimates and undated session totals are never added. Unversioned `session.jsonl` and both `.zst` and `.zstd` variants must pass the same v4 checks. Replayed steps are reconciled across days and files, even with other steps in between.

**Attribution.** Native session IDs connect events to local workspaces, projects and bot chats. Dispatched workers count toward their own projects when identifiable. For sources other than dsh, without a direct mapping, only an exact, unambiguous local root can qualify. A shared name or parent directory is insufficient. POSIX paths preserve case, including on macOS. If only a differently spelled path is available, the event may be omitted. Windows drive and UNC paths retain case-insensitive matching. A session known only on a remote host cannot use a local path as a fallback. Missing or conflicting evidence, deleted logs and remote-only sessions can leave gaps. Local activity outside Orca using the same root may be included.

**Usage start.** Open **Usage start** below the filters in either view. Choose a mode and **Save**, or use **Cancel** or Esc to discard the edit. This local preference applies to both open views and survives reopening, **Reset**, refreshes and cache rebuilds.

- **Since first Orca use** (default) keeps the existing local midnight saved in `localSince.v1`. If absent, the worker uses the local day of `aggregates.firstEventAt` in `orca-stats.json` and saves it on a successful scan. If neither is available, totals pause. Check local statistics and refresh, or select either other mode.
- **All history** includes readable, reliably attributed usage even before installation. Pair it with **All time** to see the entire available history.
- **Custom start date** includes the selected local calendar day and later days. It can precede first use. Neither alternative overwrites the original date.

**Effective range** shows the overlap with the last 7, 30 or 90 days, **All time** or **Custom** dates. An earlier end date gives an empty selection. History is differenced, deduplicated and attributed before filtering, so changing the start requires no rescan. Totals, charts, rankings, pricing and event details use the same range. **Source coverage** shows selected sessions and tokens separately from scan diagnostics.

**Estimates.** Total tokens = input (including cache reads and writes) + output (including identifiable reasoning). Avoid adding those subsets again. [Built-in rates](pricing.mjs) use an Orca 1.4.321 and [Google AI Studio](https://aistudio.google.com/docs/pricing) snapshot. Rates can change. Subscriptions, discounts and actual bills can differ. **Unpriced** means the token count is known but cost is unavailable and `*` marks a known subtotal. In **Rates → Add rate**, enter USD per million tokens for uncached input, cache reads, output and cache writes. This recalculates eligible historical gaps for that exact agent, provider and model.

## Access and local data

**The trusted worker runs with your OS account’s access.** Its two Orca grants are `workspace:read` for project and workspace lists and `storage:own` for language, groups, manual rates, the start date and daily chart preferences. These grants do not sandbox Node filesystem access. Local usage and previews work offline.

- **Open dashboard** — Version 1.0.4 introduced the workspace command and status bar binding. Activating either runs the bundled CLI locally to open this installation’s `usage` panel. No counts or files are sent.
- **CLI availability** — The worker uses the host launcher or its bundled entry point. It never searches PATH for Orca. Linux accepts the current profile’s Orca shim or an official `orca-ide` path. If the CLI is missing, use the whale tail to open the sidebar. Local statistics, previews and PNG export work independently of the CLI.
- **Public sharing** — Only after explicit confirmation does the CLI publish a standalone HTML file containing the card via the current Orca account, subject to device and team policy. The worker removes its temporary file after the command. Orca manages publication records. If the launcher is unavailable, save the PNG instead.

- **Background activity.** While enabled, Orca keeps the worker running even with both views closed. It scans on startup, checks local changes about every five minutes and rechecks at local midnight or after waking past a refresh. It shares the panel scan queue, reuses unchanged data and skips unnecessary cache writes. Readings expire after ten minutes. Automatic retries pause after three consecutive scan or cache failures. Use **Refresh** to retry. Disable the plugin to stop background activity.
- The worker prefers the host’s `ORCA_USER_DATA_PATH`. The defaults are `%APPDATA%\orca` on Windows, `~/Library/Application Support/orca` on macOS and `$XDG_CONFIG_HOME/orca` or `~/.config/orca` on Linux. It reads local stats and opens `profiles/local-default/profile-state.db`, `orchestration.db` and `agent-session-domain.db` read-only to match identities. It checks supported agent directories under the user profile (`.codex`, `.claude`, `.gemini/antigravity-cli`, `.local/share/opencode`, `.dsh/sessions`) and in Orca-managed account directories. Custom paths only apply if the worker receives the corresponding environment variable. The [Orca 1.4.321 worker allowlist](https://github.com/stablyai/orca/blob/c1a350d99a4b432f682ab13b661423512e06d585/src/main/plugins/workers/parent-process/plugin-worker-env.ts#L50-L119) excludes `DSH_HOME`, `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `XDG_DATA_HOME` and `OPENCODE_DB`. Setting `DSH_HOME` in a terminal therefore does not redirect the desktop plugin. Where passed through, `DSH_HOME` must be absolute. No credentials file is needed. See [discovery](scan.mjs) and [identity matching](identity.mjs).
- JSONL records can contain conversations. They pass through memory during parsing. The worker does not save message bodies in its index or send them to the dashboard. Names, IDs, model labels and amounts shown in your own UI can be sensitive.
- The worker keeps a compressed index under `plugins-data/tokenfjord/<module-hash>/usage-v1.bin` relative to the Orca data directory. The directory suffix derives from the module URL, so moving a copy can trigger a fresh scan. The index contains times, model/provider labels, counts, pricing evidence, offsets and hashed identifiers. Hashing is not encryption. Treat the cache as private.
- **Refresh** checks for changes and reuses unchanged measurements. Changed dsh logs are read again from the beginning to verify forks and retries. **Rebuild stats** asks for confirmation before rereading all local usage logs and rebuilding the usage cache. It keeps folders, settings and original logs. If a scan fails, check the displayed timestamp before relying on a previous snapshot. To clear residual cache after stopping the worker, remove only its `usage-v1.bin` and any `usage-v1.bin.next` in that directory.

## Verify a checkout

The worker requires `node:sqlite` and Zstandard support for compressed logs. From the repository root with Node.js 24.4+ and the Orca CLI, run

```sh
orca plugin validate . --json
orca plugin inspect . --json
orca plugin check . --json
orca plugin test . --json
node --test
```

Review code first. Checks and tests can execute local code. The tests use synthetic data and temporary storage. The HTML editor check is static. For a visual check after installation, compare the same date and filters in both views and confirm that changing Agent updates the available models.

[MIT license](LICENSE) · [Third-party references and notices](NOTICE)
