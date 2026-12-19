# review-loop

English | [日本語](README.ja.md)

A Claude Code plugin that automates the review cycle: Claude Code implements a change, Codex CLI, agy (Antigravity CLI, which runs Gemini and other models) or both review it, and Claude Code examines the findings and fixes them, repeating until no findings need action. At the end it writes a commit message and commits after asking for your confirmation (it can also be configured to commit automatically). A Stop hook keeps Claude from ending its turn in the middle of the loop.

This repository is itself a Claude Code marketplace (the same layout as [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc)).

> [!NOTE]
> The default language is Japanese. Set [`language`](#4-configuration-file-optional) to `"en"` to get review findings, review requests, Claude's reports and script output in English. The bodies of the skills and the prompt template sent to the reviewers are written in Japanese.

## What's included

| Type | Name | Description |
| --- | --- | --- |
| Skill | `review-loop:review-loop` | The procedure for the whole loop. Use it with `/review-loop:review-loop <request>` or by saying 「レビューループで〜」 ("with the review loop, ...") |
| Skill | `review-loop:write-review-request` | Writes a review request that summarizes the intent of the change and how it has been verified. Can also be used on its own |
| Skill | `review-loop:perform-code-review` | The reviewer's procedure, review criteria and severity levels. In review-loop, its body is embedded in the request sent to the reviewers. Can also be used on its own |
| Skill | `review-loop:doctor` | Diagnoses the installation (Bun, the CLIs and logins of the enabled reviewers, git, configuration, permission allow rules, lint and test commands, leftover Runs) and guides you through a trial run. Use it with `/review-loop:doctor` |
| Hook | Stop | If Claude tries to end its turn while a Run is in progress, shows the next step and makes it continue |
| Scripts | `dist/*.mjs` | Step progression, snapshots, calling the reviewers, validating the disposition table, and committing. Each is a single-file ESM script that runs on Bun (dependencies bundled) |

## Requirements

- [Bun](https://bun.sh) 1.3 or later (`bun` must be on your PATH; the Stop hook also runs on `bun`)
- The CLI of each reviewer enabled in the configuration (only Codex by default)
  - [Codex CLI](https://github.com/openai/codex) (`codex` on your PATH, already logged in with `codex login`)
  - To use agy, [Antigravity CLI](https://antigravity.google/) (`agy` on your PATH, already logged in by starting `agy` interactively once in a terminal). Also read [Using agy as a reviewer](#using-agy-antigravity-cli-as-a-reviewer)
- Use it inside a git repository

The projects where you use the plugin do not need Node.js or `node_modules`.

## Installation

### 1. Add the marketplace and install

Inside Claude Code:

```text
/plugin marketplace add naughty-planet/review-loop-plugin
/plugin install review-loop@review-loop
```

Or from a terminal:

```bash
claude plugin marketplace add naughty-planet/review-loop-plugin
```

```bash
claude plugin install review-loop@review-loop
```

To install per project, add `--scope project` (this records "enabled in this project" in `.claude/settings.json`, which is shared through the repository; each person still has to install the plugin itself, see [When a teammate clones the repository](#when-a-teammate-clones-the-repository)) or `--scope local`. After installing, restart Claude Code or run `/reload-plugins`.

### 2. Permission allow rules (per project)

A plugin cannot distribute permission settings (only `agent` and `subagentStatusLine` take effect in a plugin's `settings.json`). The skills' `allowed-tools` permit running the scripts, but only during the turn in which the skill was invoked. To avoid permission prompts in the middle of the loop, add the following to the project's `.claude/settings.json` (or `.claude/settings.local.json` for yourself only).

```json
{
	"permissions": {
		"allow": [
			"Bash(bun */.claude/plugins/cache/review-loop/review-loop/*/dist/*)"
		]
	}
}
```

The scripts live in the plugin cache (`~/.claude/plugins/cache/review-loop/review-loop/<version>/dist/`). Parts of the path are `*` so that the rule keeps working when the version changes. Test and lint commands also run in every round, so add them to the allow list too if needed.

### 3. `.gitignore` (optional)

Working files are placed in `.tmp/review-loop/<Run ID>/`, and `.tmp/review-loop/.gitignore` (containing `*`) is created automatically, so they stay out of snapshots and commits without any setup. You may also ignore `.tmp/` as a whole in the project's `.gitignore`.

If you do not track `.claude/settings.local.json` in git, add it to `.gitignore` as well (otherwise it is included in reviews and commits as an untracked file).

### 4. Configuration file (optional)

The plugin itself lives in the cache and cannot be edited, so per-project values go in `.claude/review-loop.json` in the repository. Every key is optional, and unknown keys are an error.

```json
{
	"reviewers": ["codex", "agy"],
	"codex": { "model": null, "reasoningEffort": "high" },
	"agy": {
		"model": "gemini-4-neon-high",
		"effort": null,
		"readPaths": ["~/.local/share/mise", "~/.local/bin"],
		"linkPaths": ["node_modules"],
		"allowRules": []
	},
	"language": "en",
	"maxRounds": 5,
	"autoCommit": false,
	"timeoutMinutes": 30,
	"conventionFiles": ["AGENTS.md", "docs/coding-rules.md"],
	"outOfScopeFile": "docs/out-of-scope-todo.md",
	"lintCommand": "yarn lint",
	"testCommand": "yarn test",
	"checkPushAfterCommit": false
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `reviewers` | `["codex"]` | The reviewers. `["codex"]` (Codex only) / `["agy"]` (agy only) / `["codex", "agy"]` (both, run in parallel with their findings merged into one list) |
| `codex.model` | `null` | Codex model. `null` uses the default in `~/.codex/config.toml` |
| `codex.reasoningEffort` | `null` | `none` / `minimal` / `low` / `medium` / `high` / `xhigh`. `null` uses Codex's default |
| `agy.model` | `null` | agy model (an ID listed by `agy models`, e.g. `gemini-4-neon-high`). `null` uses the default in agy's settings |
| `agy.effort` | `null` | `low` / `medium` / `high` / `xhigh` / `max`. `null` uses agy's default |
| `agy.readPaths` | `[]` | Locations exposed read-only to commands inside agy's sandbox (toolchains installed with mise and the like). Absolute paths or paths starting with `~/` (`~` expands to each person's home, so the setting can be shared in a team). See [Letting agy run tests](#agy-run-tests) |
| `agy.linkPaths` | `[]` | Locations to duplicate from the original repository to the same place in agy's review copy (dependencies ignored by .gitignore, such as `node_modules`). Paths relative to the repository root. The duplicates are writable inside the copy and writes never reach the originals (the name dates from versions up to 0.6.0, which used links) |
| `agy.allowRules` | `[]` | MCP permission rules passed to agy for the review run only. Written as `mcp(server/tool)` or `mcp(server/*)` (`mcp(*)` and non-MCP rules such as `command(...)` are errors). Your own agy settings are not changed. See [Letting agy use MCP tools](#agy-mcp-tools) |
| `language` | `"ja"` | Language for review requests, findings, disposition notes, reports to you and script output (such as the doctor results). `"ja"` (Japanese) or `"en"` (English). The out-of-scope file is also created from a template in this language. Commit messages follow the repository's own conventions. Versions 0.6.1 and earlier treat this key as a configuration error, so if your team shares the file, have everyone update before adding it |
| `maxRounds` | `5` | Maximum number of review rounds. When reached, the loop stops and asks you to decide |
| `autoCommit` | `false` | If `true`, commits without asking for confirmation |
| `timeoutMinutes` | `30` | Time limit for one review (per reviewer) |
| `conventionFiles` | `null` | Convention files that both the implementer and the reviewers follow. `null` uses whichever of `AGENTS.md`, `CLAUDE.md` and `.claude/CLAUDE.md` exist |
| `outOfScopeFile` | `"docs/out-of-scope-todo.md"` | Where out-of-scope problems are recorded. If missing, it is created from a template when the first one is recorded |
| `lintCommand` / `testCommand` | `null` | Commands that must pass after implementing and after fixing. `null` follows the rules in the convention files. Also included in the request sent to the reviewers |
| `checkPushAfterCommit` | `false` | If `true`, reports after the commit whether upstream matches HEAD (that is, whether something such as a post-commit hook pushed it) |

Top-level `model` / `reasoningEffort` are the notation from when Codex was the only reviewer, and mean the same as `codex.model` / `codex.reasoningEffort` (setting both is an error).

`reviewers`, the Codex model and effort (`--model` / `--effort`), the agy model and effort (`--agy-model` / `--agy-effort`), `language`, `maxRounds`, `autoCommit` and `timeoutMinutes` can be overridden per Run by putting options such as `--reviewers codex,agy` in the request. The configuration is read when a Run starts and saved in its state file, so editing the configuration file does not affect a Run in progress (for a Run that stopped because agy was denied an MCP tool, you can add rules with `--agy-allow-rule` on `request-review`; see [Letting agy use MCP tools](#agy-mcp-tools)).

The out-of-scope file is a Markdown table with one item per line: each row starts with `| OOS-<number> |` and has `review-loop <Run ID> <finding ID>` in its "Source" column (「発見元」 in the Japanese template) (the template contains the rules for filling it in). An existing file can be used as is if it has rows in this format.

### 5. Diagnosis and trial run

```text
/review-loop:doctor --language en
```

Checks the Bun version, the CLIs and logins of the enabled reviewers (and the remaining quota for agy), git (whether HEAD exists), the configuration file, the permission allow rules, the lint and test commands, and leftover Runs, then lists the results as `[OK]` / `[WARN]` / `[NG]` (failure). The output is in English if `language` is `"en"` or you add `--language en` (in Japanese, `[WARN]` is shown as `[注意]`). It does not request a review from the reviewers. With `--run-commands`, it actually runs `lintCommand` and `testCommand` to check them. You can also run the script directly with `bun <path to dist>/doctor.mjs`; it exits with code 1 if there is any NG.

Whether the Stop hook works, and whether permission prompts appear in the middle of the loop, can only be checked by running the loop inside Claude Code. If there is no NG, the doctor skill guides you through a trial run in a throwaway repository (`--effort low --max-rounds 2`).

### When a teammate clones the repository

A repository where the plugin was installed with `--scope project` contains `enabledPlugins` (`"review-loop@review-loop": true`) in `.claude/settings.json`, plus the allow rules, `.gitignore` and `.claude/review-loop.json` from steps 2-4. It does not contain the plugin itself, so cloning alone is not enough to use it (the plugin is enabled in the settings but missing from that person's `~/.claude/plugins/cache/`). Someone who clones the repository only has to do these three things.

1. Install Bun and the CLIs of the reviewers enabled in the configuration (Codex CLI, agy) listed under [Requirements](#requirements), and log in
2. Add the marketplace (it goes into their own user settings), then install with project scope in that repository's directory

   ```bash
   claude plugin marketplace add naughty-planet/review-loop-plugin
   ```

   ```bash
   claude plugin install review-loop@review-loop --scope project
   ```

   With Claude Code v2.1.292 or later, the single command `claude plugin install review-loop --marketplace naughty-planet/review-loop-plugin --scope project` does both.
3. Restart Claude Code and check with `/review-loop:doctor`

The settings from steps 2-4 come with the repository, so there is no need to redo them. Plugins in the project settings are not loaded until you first trust the repository (by answering the workspace trust dialog).

### Updating

When a new version is released, run the following two commands in a terminal (`/plugin` inside Claude Code only opens the settings screen, even with arguments). First, bring the local copy of the marketplace up to date. This works the same from any directory.

```bash
claude plugin marketplace update review-loop
```

Next, replace the plugin. Use the same `--scope` as when you installed it; if you installed with `project` / `local`, run this in the directory of the project where you installed it (the default is `user`).

```bash
claude plugin update review-loop@review-loop --scope project
```

Then restart Claude Code. `claude plugin list` shows the scope of each installation (see `~/.claude/plugins/installed_plugins.json` for the project paths as well). When updating from the settings screen, also update the marketplace first and then the plugin.

The plugin itself is always placed in `~/.claude/plugins/cache/review-loop/review-loop/<version>/` regardless of scope; the scope only determines where it is enabled. After updating, check that it works with `/review-loop:doctor`.

## Usage

```text
/review-loop:review-loop Add a division function to calc.js. Throw a RangeError when dividing by 0
```

You can also ask in words, such as 「レビューループで〜を実装して」 ("implement ... with the review loop"). The flow is as follows.

1. `start-run` starts a Run (`.tmp/review-loop/<Run ID>/state.json`)
2. Claude implements the change and gets the tests and lint to pass
3. `write-review-request` writes the review request (first round only)
4. `request-review` takes a snapshot of the working tree and has the configured reviewers review it (Codex with `codex exec -s read-only`, agy with `agy -p` in a throwaway clone; in parallel if both). From the second round on, it passes the diff from the previous snapshot and the previous disposition table. If any reviewer fails, the loop stops, and a rerun runs only the reviewers that failed
5. Claude checks each finding against the actual code and writes a disposition table marking it as addressed, rejected or out of scope (`addressed` / `rejected` / `out_of_scope`). `record-dispositions` validates it
6. If any finding is addressed, Claude fixes it and returns to step 4. Otherwise it goes on to step 7
7. Claude writes a commit message, and `finish-run` verifies that the working tree is identical to what was reviewed and then waits for confirmation. It commits after you approve

For the detailed procedure, see [skills/review-loop/SKILL.md](plugins/review-loop/skills/review-loop/SKILL.md) (in Japanese).

## Using agy (Antigravity CLI) as a reviewer

Add `"agy"` to `reviewers` in `.claude/review-loop.json` to have Antigravity CLI (`agy`) review as well.

- **Terms of service** (as of 2026-12-03): Antigravity's terms and FAQ allow calling an unmodified `agy` headlessly (`agy -p`) from another harness ([FAQ](https://antigravity.google/docs/faq/), [Additional Terms](https://antigravity.google/terms)). This plugin only starts `agy` as a child process and does not touch credentials (OAuth tokens and the like). The terms prohibit uses such as sharing one person's quota across a team, so each person should log in with their own account.
- **How the code you send is handled**: Section 5 of the terms says that submitted content (the code under review) is used for Google's research and improvement and may be read by humans. Before using it on a confidential repository, either opt out in Antigravity's settings or confirm that this use is acceptable.
- **Quota**: Every review consumes quota. `/review-loop:doctor` checks the remainder with `agy usage` and warns if it is low. If agy keeps failing, for example because the quota has run out, the person who made the request can decide to proceed with Codex alone for that round using `--skip-reviewer agy`.
- **A substitute for read-only mode**: agy has no equivalent of Codex's `-s read-only` (plan mode returns only a preamble to a plan and stops). Instead, the plugin makes an independent copy in a temporary directory with `git clone --shared --no-checkout` (objects are only read from the original repository; the remote is removed and git hooks do not run), points HEAD at the same commit as the original, checks out the snapshot under review, and runs `agy --sandbox` inside it. If agy modifies files or runs `git branch`, `git stash` or `git config`, only the copy changes, and the whole copy is deleted afterwards (`git worktree` shares `.git`, so these would reach the original repository; measured on 2026-12-03). The plugin also verifies that the working tree is unchanged before and after the review. Files ignored by `.gitignore` (such as `node_modules`) are not in the copy (`agy.linkPaths` can place duplicates there; see the next item). If `request-review` is killed partway through, its temporary directory (`$TMPDIR/review-loop-copy-*`) may be left behind (it is safe to delete).
- <a id="agy-run-tests"></a>**Letting agy run tests**: agy's sandbox (`sandbox-exec` on macOS) hides locations that are not permitted. By default, a `node` or `bun` installed under your home directory (with mise, asdf, nvm, etc.) cannot start and fails with `operation not permitted`; the copy has no dependencies (`node_modules`) either, and they cannot be installed because there is no network access. Testing is then left to Codex. To let agy run tests too, put the locations of your toolchain in `agy.readPaths` and the locations of your dependencies in `agy.linkPaths`.
  - Examples by language (check where the tools are in your own environment with `which` and `realpath`).

    | Project | `readPaths` | `linkPaths` | What works and what doesn't |
    | --- | --- | --- | --- |
    | Bun / Node (mise) | `["~/.local/share/mise", "~/.local/bin"]` | `["node_modules"]` | Works (`bun test` and `tsc --incremental` confirmed on 2026-12-03). In a monorepo with `node_modules` at lower levels too, list each one, such as `"packages/app/node_modules"` |
    | Bun / Node (nvm, Homebrew) | `["~/.nvm"]` / `["/opt/homebrew"]` | `["node_modules"]` | Same as above |
    | Rust (rustup) | `["~/.cargo", "~/.rustup"]` | None | Works for projects without dependency crates (confirmed on 2026-12-03; `target/` is created inside the copy, and every run builds from scratch). With dependency crates, cargo may fail when it tries to write to a lock inside `~/.cargo` (unverified). Large projects are likely to hit `timeoutMinutes`. If you list `target/` in `linkPaths`, it is duplicated and writable, so the previous build should be usable (unverified) |
    | Python (uv, venv) | `["~/.local/share/uv"]` (Python installed by uv) | `[".venv"]` | Unverified. The actual binary that the Python in `.venv` points to (`realpath .venv/bin/python`) must also be in `readPaths`. `__pycache__` and `.pytest_cache` are created inside the copy |
    | PHP / Laravel (Homebrew) | `["/opt/homebrew"]` | `["vendor"]` | Unverified. The sandbox makes `.env` unreadable by default, so tests fail unless values such as `APP_KEY` are in `phpunit.xml`. Tests that connect to MySQL, Redis, etc. fail because there is no network access (in-memory SQLite should work) |
    | Go | The location of Go, such as `["~/.local/share/mise"]`, and `["~/go/pkg/mod"]` | None | Unverified. May fail if it cannot write to the build cache (`~/Library/Caches/go-build`) |

  - In any language, tests that use external services such as databases or Docker, secrets such as those in `.env`, or caches that need writing do not work in agy. Leave checking those tests to Codex (Codex runs read-only in your own environment, so the dependencies are in place).
  - For each review, the plugin passes agy a settings file through `agy --settings`, for that run only, with `read_file(...)` rules that permit the `readPaths` and the original locations of the `linkPaths`. Your own agy permission rules (`permissions` in `~/.gemini/antigravity-cli/settings.json`, including deny) are carried over. Rules are written with the real path after following links, so if a command in `~/.local/bin` is a link to somewhere else, add that location to `readPaths` too.
  - The `linkPaths` locations (such as `node_modules`) are duplicated into the copy for every review (an APFS clone with `cp -c -R` on macOS; `cp -R --reflink=auto` on Linux, which clones on btrfs, XFS, etc.; both use almost no disk space. On Linux file systems that cannot clone, such as ext4, it becomes an ordinary copy. If `cp -c` fails on macOS, and on other operating systems, the plugin copies with Node's `fs.cp`, and on macOS notes this in the log). Symbolic links inside are copied as they are. The duplicates are writable inside the copy, so the tsc cache (`node_modules/.cache/tsc`) and writes into packages also work, and they never reach the originals. Reading the original locations is also permitted so that absolute links inside that point to them can be read. Missing locations are skipped and noted in the log (so the review does not stop when teammates keep their tools in different places). `/review-loop:doctor` lists the missing locations.
  - Versions up to 0.6.0 placed links instead of duplicates. As a result, loading packages that have dependencies of their own (`node-html-parser` → `he`, for example) failed with `Cannot find package`. This is because Bun and Node look for dependencies by walking up the parent folders from the link's real target (inside the original repository), which the sandbox hides (measured on 2026-12-10 with agy 1.5.28; it does not happen if the original repository is under `/tmp`, which is readable).
  - Approximate duplication time (APFS): for a `node_modules` with 44,506 files and 439 MB, 4.5 seconds to duplicate and 1.4 seconds to delete afterwards. This is incurred on every agy run.
  - agy (Gemini) can read the permitted locations, so their contents may be sent to Google. Limit them to toolchains and dependencies, and do not permit locations that contain credentials, such as `~` or `~/.config`.
  - Regardless of the configuration, reading the original repository's `.git/objects`, which the copy reads from, is permitted (for a worktree, the shared `.git/objects`). Without this, the `git diff HEAD <tree>` in the request and `git status` fail with `fatal: bad object HEAD`. This means agy can also read the contents of the commit history (including any secrets in past commits).
  - `bunx` may fail because it cannot write to the temporary directory (`unable to write files to tempdir: EPERM`). Calling the binary directly, as in `./node_modules/.bin/tsc`, works.
  - On 2026-12-03, this repository's `bun test`, `tsc --incremental`, `git diff` and `git status` were confirmed to work inside agy.
- <a id="agy-mcp-tools"></a>**Letting agy use MCP tools**: Headless agy (`agy -p`) cannot show a confirmation dialog. If it calls an MCP tool that is not permitted, the call is denied automatically and the review is cut off on the spot (exit code 0 and an empty response; measured on 2026-12-05 with agy 1.5.24). This happens, for example, when the review request cites measurements from a database as evidence and agy tries to verify them through MCP. With the same review request, a rerun stops at the same place. Tools listed in `agy.allowRules` are permitted for the review run only.

  ```json
  { "agy": { "allowRules": ["mcp(supabase/execute_sql)", "mcp(j-quants-doc-mcp/*)"] } }
  ```

  - Of agy's permission rule formats ([Agent permissions](https://antigravity.google/docs/permissions)), you can use the per-tool `mcp(server/tool)` and the per-server `mcp(server/*)`. The server name is the key in `mcpServers` in agy's MCP configuration (each person's `~/.gemini/config/mcp_config.json`, or `.agents/mcp_config.json` in the repository). A rule with the wrong name simply matches no tool and does not cause an error.
  - `mcp(*)`, which permits every server, and non-MCP rules such as `command(...)`, `read_url(...)` and `write_file(...)` are rejected when the configuration is validated. In agy, permitting `command` also applies to execution outside the sandbox, `read_url` is added to the sandbox's network permissions, and `write_file` can write outside the copy. Each of them can defeat the read-only substitute built from the throwaway copy and the sandbox. MCP servers also run outside the sandbox and the copy (there is no network access inside the sandbox, but MCP tools can reach databases and so on). Whatever a permitted tool can do, the reviewer can do.
  - These rules apply to the review run only (they are added to the same settings as the `read_file(...)` rules and passed with `agy --settings` for that run). Your agy settings (`~/.gemini/antigravity-cli/settings.json`) are not modified, so other projects and interactive agy sessions are not affected.
  - The `deny` and `ask` rules in your agy settings are carried over. agy decides in the order Deny > Ask > Allow, so your `deny` and `ask` win. A tool that matches `ask` is denied in headless mode, where confirmation is impossible, and the review is cut off. A tool that matches `deny` cannot be used, but the review continues without being cut off (both measured on 2026-12-05 with agy 1.5.24). `/review-loop:doctor` lists the `deny` and `ask` rules that overlap with `agy.allowRules`.
  - The results of permitted MCP tools are passed to agy (Gemini), so their contents are sent to Google. Do not permit tools that return production data or personal information.
  - A per-server rule (`mcp(server/*)`) also permits that server's write tools. Even with a per-tool rule, a tool that can run anything, such as `execute_sql`, can write. Either permit only servers that use a read-only connection (a read-only role or a local development database), or list only read-only tools one by one.
  - Versions that do not support this key (0.5.1 and earlier) treat the unknown key under `agy` as a configuration error. If your team shares the configuration file, have everyone update the plugin before adding the key ([Updating](#updating)).
  - The configuration is saved to the state file when a Run starts, so adding rules to the configuration file after a Run has stopped on an MCP denial does not affect that Run. For a Run in progress, and only when the person who made the request has approved it, rerun `request-review` with `--agy-allow-rule 'mcp(server/tool)'` (comma-separated for more than one). The added rules are saved in the state file and also apply to the remaining rounds of that Run. To use them in future Runs, add them to the configuration file as well.
  - The rules passed to agy are shown in the summary at the start of the Run and in `.tmp/review-loop/<run>/<round>.agy.log`.
  - On 2026-12-05, with agy 1.5.24, it was confirmed that a run without rules was cut off when `supabase/list_migrations` was denied, and that runs given `mcp(supabase/*)` (through both the configuration file and `--agy-allow-rule`) were permitted and completed the review.
- **How failure is determined**: When agy attempts an operation that is not permitted, it may end the review there and return an empty response with exit code 0. If there is no structured final response (the result of `--json-schema`), or if any operation was denied (the review may be incomplete because it was cut off), the plugin treats it as a failure and records the denied operations and the commands that were run in `.tmp/review-loop/<run>/<round>.agy.log`. Rerunning does not fix an MCP tool denial, so the failure output shows what was denied (such as `mcp(supabase/execute_sql)`) and how to add a rule if you want to permit it.
- **Model**: If `agy.model` is `null`, agy runs with the default in its own settings (`model` in `~/.gemini/antigravity-cli/settings.json`). The default may be a lightweight model, so it is best to set the model used for reviews in `agy.model` (`agy models` lists them).
- **Conversation history**: agy has no equivalent of Codex's `--ephemeral`, so every review leaves one entry in agy's conversation history.

## Using only the standalone skills with other agents

`write-review-request` and `perform-code-review` are written so that they do not depend on a particular project, and can be added individually with the [skills CLI](https://github.com/vercel-labs/skills) (they also work with agents other than Claude Code). The skills are written in Japanese.

```bash
npx skills add naughty-planet/review-loop-plugin --skill write-review-request
```

```bash
npx skills add naughty-planet/review-loop-plugin --skill perform-code-review
```

The `review-loop` skill relies on the plugin's scripts and Stop hook, so do not add it on its own.

## Claude Code behavior this plugin relies on

Confirmed in the [official documentation](https://code.claude.com/docs/en/plugins) (the plugins / plugin marketplaces / plugins reference / hooks / skills sections) as of 2026-10-20.

- **Marketplace**: `.claude-plugin/marketplace.json` contains `name`, `owner.name` and `plugins[]` (each with `name` and `source`). `source` is a path relative to the marketplace root (`..` is not allowed). This repository points to `./plugins/review-loop`.
- **Plugin**: The only required key in `.claude-plugin/plugin.json` is `name`. `skills/<name>/SKILL.md` and `hooks/hooks.json` are default locations, so they are loaded without being listed in the manifest. If `version` is set, the plugin is cached under that version (bump it to distribute an update).
- **Skill namespace**: A plugin's skills are invoked as `<plugin name>:<skill name>` (e.g. `/review-loop:write-review-request`). The same name is used when one skill's procedure calls another skill.
- **Hooks**: `hooks/hooks.json` has the form `{"hooks": {"Stop": [...]}}`. Commands can use `${CLAUDE_PLUGIN_ROOT}` (where the plugin is located). A Stop hook receives JSON on standard input (`session_id`, `cwd`, `stop_hook_active`, `background_tasks`, etc.), and printing `{"decision":"block","reason":"..."}` to standard output prevents the turn from ending and makes Claude continue.
- **Variables in skill bodies**: `${CLAUDE_PLUGIN_ROOT}` and `${CLAUDE_SKILL_DIR}` are substituted in the skill body and in the Bash rules of `allowed-tools` (they are not passed as Bash environment variables).
- **Permissions**: A plugin cannot distribute `permissions`. A skill's `allowed-tools` apply only during that turn.

## Development

Development also uses Bun (`bun:test` for tests, `Bun.build` for builds). The distributed files in `plugins/review-loop/dist/` are built and committed.

```bash
bun install
```

```bash
bun run check
```

`check` verifies that the `version` in `plugin.json` and `marketplace.json` match, then runs type checking, tests and the build, and finally verifies that the build output is identical to the committed `dist/`. The source is in `src/` (`bin/` has the entry point of each script, `commands/` the commands, `lib/` the shared code), the text and schema passed to the reviewers are in `src/assets/`, and the code that calls each reviewer is in `src/lib/reviewers/`. `src/e2e.test.ts` runs the built `dist/` on Bun and covers one full round with a fake `codex`, a two-reviewer review with fake `codex` and `agy` (including one reviewer failing and being rerun), and the MCP permission rules passed to agy (the fake `agy` only inspects the settings it receives, so whether the permissions take effect has to be checked with the real `agy`).

To try your local repository as a marketplace:

```bash
claude plugin marketplace add /path/to/review-loop-plugin --scope local
```

```bash
claude plugin install review-loop@review-loop --scope local
```

Updates do not reach existing installations unless you bump the `version` in `plugin.json` and `marketplace.json`.

## License

[MIT](LICENSE)
