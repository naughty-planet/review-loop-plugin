---
name: review-loop
description: Runs the whole review cycle after an implementation. Writes a review request, has Codex and/or agy (Antigravity CLI, e.g. Gemini) review it, triages and fixes the findings, and re-reviews only the diff until no findings need action, then writes the commit message and asks for confirmation to commit (or commits automatically if configured). Use for requests such as "use the review loop", "go back and forth with Codex on reviews", "have Gemini review it too", 「レビューループで」「Codex とレビューを往復して」「Gemini にもレビューさせて」, and for /review-loop. Do not use for a request for a single review.
argument-hint: "[--auto-commit] [--reviewers <codex,agy>] [--model <model>] [--effort <effort>] [--agy-model <model>] [--agy-effort <effort>] [--language <ja|en>] <what to implement, or the target>"
allowed-tools: Bash(bun ${CLAUDE_PLUGIN_ROOT}/dist/*)
---

# Review Loop

Carry the cycle of implementation → review (Codex, agy) → triage and fixes → re-review through to the end without a person giving instructions each time. The scripts in `${CLAUDE_PLUGIN_ROOT}/dist/` handle the progression of phases, fixing the review range, calling the reviewers, validating the disposition table, and committing. You (the LLM reading this skill) do only the implementation, the text of the review request and the disposition table, the technical triage of the findings, and the text of the commit message. "The user" below means the person who made the request.

## What is involved

| Item | Role |
| --- | --- |
| `start-run.mjs` | Starts a Run. Creates `.tmp/review-loop/<Run ID>/state.json` |
| `review-loop:write-review-request` skill | Writes the first-round review request (intent not visible in the diff, verification status) to a file with `--out` |
| `request-review.mjs` | Takes a snapshot of the working tree, has the configured reviewers review it along with the review request and the previous disposition table, and returns the findings as one list with IDs of the form `R<round>-<number>`. Codex (`codex exec`) runs in a read-only sandbox; agy (`agy -p`) runs in a throwaway clone with the snapshot checked out. Multiple reviewers run in parallel |
| `review-loop:perform-code-review` skill | The procedure, review criteria and severity levels the reviewers follow. Its body is embedded in the request to the reviewers (you do not need to call this skill yourself) |
| `record-dispositions.mjs` | Validates the disposition table (addressed / rejected / out_of_scope) and decides the next phase |
| `finish-run.mjs` | Verifies that the working tree is identical to what was reviewed, then waits for confirmation or commits |
| `pause-run.mjs` | Pauses the Run so that you can ask the user a question (lets the Stop hook allow stopping) |
| `stop-guard.mjs` | The plugin's Stop hook. If you try to end the turn while a Run is in progress, it shows the next step and makes you continue |
| `cleanup-run-files.mjs` | Deletes the working files of a finished Run |

Working files (state, review request, prompts, results, disposition tables, logs, commit message) are placed in `.tmp/review-loop/<Run ID>/`. `.tmp/review-loop/.gitignore` is created automatically, so they are not included in snapshots or commits.

## Configuration

Goes in `.claude/review-loop.json` in the repository (defaults are used if it is missing; every key is optional). The output of `start-run.mjs` shows the values used for this Run.

| Key | Default | Meaning |
| --- | --- | --- |
| `reviewers` | `["codex"]` | The reviewers. `["codex"]` / `["agy"]` / `["codex", "agy"]` |
| `codex.model` / `codex.reasoningEffort` | `null` | Codex model and effort. `null` uses Codex's defaults (top-level `model` / `reasoningEffort` mean the same) |
| `agy.model` / `agy.effort` | `null` | agy model (an ID from `agy models`) and effort (`low` to `max`). `null` uses agy's defaults |
| `agy.allowRules` | `[]` | MCP permission rules passed to agy for the review run only (`mcp(server/tool)` or `mcp(server/*)`). The user decides whether to add any |
| `language` | `"ja"` | Language for the review request, findings, disposition notes, reports to the user and script output. `"ja"` (Japanese) / `"en"` (English) |
| `maxRounds` | `5` | Maximum number of review rounds |
| `autoCommit` | `false` | If `true`, commits without asking for confirmation |
| `timeoutMinutes` | `30` | Time limit for one review (per reviewer) |
| `conventionFiles` | `null` | Convention files. `null` uses whichever of `AGENTS.md`, `CLAUDE.md` and `.claude/CLAUDE.md` exist |
| `outOfScopeFile` | `docs/out-of-scope-todo.md` | Where out-of-scope problems are recorded. Created from a template if missing |
| `lintCommand` / `testCommand` | `null` | Commands that must pass after implementing and after fixing. `null` follows the rules in the convention files |
| `checkPushAfterCommit` | `false` | If `true`, reports after the commit whether upstream matches HEAD (that is, whether something such as a post-commit hook pushed it) |

### Language

Follow the "Language" (「言語」) line in the output of `start-run.mjs`, even though this skill is written in English. Write the review request, the disposition notes, the `--reason` for `pause-run.mjs`, additions to the out-of-scope file, and your reports and questions to the user (including the `AskUserQuestion` options) in that language. The script output is in the same language. If neither the request nor the configuration file specifies a language and the user is speaking English, pass `--language en` to `start-run.mjs`. Code and comments follow the convention files and the existing code, and the commit message follows "Writing the commit message" (this setting does not change them).

## Procedure

### 0. Start

```bash
bun ${CLAUDE_PLUGIN_ROOT}/dist/start-run.mjs --task "<one-line summary of the request>"
```

- Use the Run ID in the output (`YYYY-MM-DD.HHmmss`) for `--run` from here on. If only one Run is in progress, `--run` can be omitted.
- If it warns about changes that were uncommitted at the start, they are included in the review and the commit too. If they are unrelated to the request, check with the user before going on.
- If the request specifies `--auto-commit`, `--reviewers`, `--model`, `--effort`, `--agy-model`, `--agy-effort` or `--language`, pass it as the argument of the same name (`--auto-commit true`, `--reviewers codex,agy` and so on). `--model` / `--effort` are for Codex and `--agy-*` are for agy. `--max-rounds <n>` and `--timeout-minutes <n>` can be passed as well.
- The next-step commands in the script output have their actual paths filled in. You can use them as they are from here on.

### 1. Implement

Implement what was requested, following the convention files. Get the affected tests and lint to pass (`testCommand` and `lintCommand` in the configuration, or the rules in the convention files if they are not set). Do not stage (`git add`). The scripts fix the review range with a snapshot, so there is no need to express it through staging.

### 2. Review request (first round only)

Run the `review-loop:write-review-request` skill with the arguments `--out .tmp/review-loop/<run>/1.request.md --language <language of this Run (ja or en)>`. The review request is passed to the reviewers in every round.

### 3. Request the review

```bash
bun ${CLAUDE_PLUGIN_ROOT}/dist/request-review.mjs --run <run>
```

- A review can take several minutes or more, so run it in the background and wait for the completion notification. Do not change the working tree while waiting (it would no longer match what was reviewed, and the script fails if it changed).
- Use the same command from the second round on. The script passes the reviewers only the diff from the previous snapshot, together with the previous disposition table (covering every reviewer's findings).
- If even one reviewer fails (a timeout, a CLI error, an invalid response, agy ending early after attempting an action that is not permitted, and so on), the phase becomes `review_failed`, and the output shows each reviewer's reason and the location of its log (`.tmp/review-loop/<run>/<round>.<reviewer>.log`). Look at the cause, then rerun the same command or report to the user. Do not rerun without looking at the cause. In a rerun, as long as the working tree has not changed, the results of reviewers that succeeded are reused and only the failed reviewers run.
- If failures continue (agy's quota has run out, for example), report to the user. Only when the user decides to continue that round with the remaining reviewers, rerun with `--skip-reviewer agy`. Do not skip a reviewer on your own judgment.
- If agy was cut off because it tried to call an MCP tool that is not permitted (the output shows the denied target in the form `mcp(server/tool)`), a rerun stops at the same place unless it is permitted. Do not rerun. Tell the user which tool was denied, and that permitting it passes its results to agy (Gemini), and ask them to decide. Only when the user permits it, rerun with `--agy-allow-rule 'mcp(server/tool)'` (comma-separated for more than one). The added rules also apply to the remaining rounds of that Run. Do not add rules on your own judgment. Likewise, write to `agy.allowRules` in `.claude/review-loop.json` only when the user asks (it does not affect the Run in progress; it takes effect from the next Run).

### 4. Triage the findings

Judge each finding in the output one at a time against the actual thing (the code, `git diff`, running tests). Treat the reviewers' (Codex, agy) findings as the opinions of outside reviewers, and act on them only after confirming that they are correct.

- **Do not take them at face value**: For a claim such as "this breaks" or "this is never called", read the relevant code, and reproduce it with a test or command if needed, before judging. Do not reject on a guess either.
- **What to check**: Is it technically correct in this codebase? Would fixing it break existing behavior? Is there a reason for the current implementation (compatibility, a decision by the user, intentional design)? Has the reviewer misread the context (the intent in the review request)?
- **Check actual usage before building more**: For suggestions such as "implement this properly" or "generalize this", search for the callers to see whether it is actually used, and do not add features that are not used.
- **Ask the user about what you cannot decide**: If a finding cannot be checked against the actual code, conflicts with an earlier decision by the user, or would change the direction of the design, pause with `pause-run.mjs` and ask the user.
- **With multiple reviewers**: The findings are one list with consecutive numbers, and each heading shows the reviewer who reported it. A finding marked "Same place" (「同じ箇所」) was reported by another reviewer on nearly the same lines of the same file (this is only a guide; findings without the mark can also be about the same problem). If they are the same problem, give them the same classification and put the other ID in the note ("same as R1-2", for example). If they are different problems, judge each one. If the two reviewers disagree, decide by the actual code, not by majority.
- **Do not write thanks or agreement**: In the notes of the disposition table, write only what you will fix or the facts you base the decision on.

| Classification | Criteria | note |
| --- | --- | --- |
| `addressed` | The finding is correct, within the scope of the request, and worth fixing. As a rule, critical / important findings go here | Optional (what you will fix) |
| `rejected` | You checked it against the actual code and it is wrong, or the design is intentional and there is a reason for it | Required. The evidence (file, line, measurement) |
| `out_of_scope` | The finding is correct but not required to complete the request (a problem that existed before the change, a different feature, waiting for the user's decision) | Required. First add a row to the list in the out-of-scope file (`outOfScopeFile` in the configuration) with the source written as `review-loop <Run ID> <finding ID>`, then summarize it here |

- For a finding that is correct but not worth fixing now: if you want to decide later (leaving it could cause trouble), record it as `out_of_scope`. If it is a matter of taste with no convention or specification behind it, make it `rejected` with the reason. Do not omit the basis from the note in either case.
- If the out-of-scope file does not exist, `record-dispositions.mjs` creates it from a template and asks you to fill it in. Add rows following the rules at the top of the template ("How to fill this in" / 「記入の決まり」), then run it again.

Write the disposition table to `.tmp/review-loop/<run>/<round>.dispositions.json`.

```json
{
	"round": 1,
	"items": [
		{ "id": "R1-1", "disposition": "addressed", "note": "Add a branch for null" },
		{ "id": "R1-2", "disposition": "rejected", "note": "The caller at src/x.ts:40 only passes validated values" },
		{ "id": "R1-3", "disposition": "out_of_scope", "note": "Recorded as OOS-12. Existed before this change" }
	]
}
```

```bash
bun ${CLAUDE_PLUGIN_ROOT}/dist/record-dispositions.mjs --run <run>
```

When there are no findings, pass `--none` instead of writing a disposition table. The script checks that every finding has a disposition and that each `out_of_scope` finding has a row containing the Run ID and finding ID in the out-of-scope file, saves the validated table to the standard path, and prints the next step.

### 5. Branches

- `fixing`: Fix the `addressed` findings. Go one at a time, in the order serious (breakage, security) → simple → structural changes, get the tests and lint to pass, and return to step 3 (do not rewrite the review request).
- `ready_to_finish`: Go to step 6.
- `max_rounds`: The maximum number of rounds was reached. Fix the `addressed` findings but do not request another review. Report the remaining findings and their dispositions to the user and ask them to decide (you may end the turn). If the user chooses to continue, resume with `bun ${CLAUDE_PLUGIN_ROOT}/dist/request-review.mjs --run <run> --max-rounds <new limit>`. If they decide to commit without a review, `--abort` the Run and commit as usual outside the loop.

### 6. Finish

1. Write the message following "Writing the commit message" below and save it to `.tmp/review-loop/<run>/commit-message.txt`.
2. Run `bun ${CLAUDE_PLUGIN_ROOT}/dist/finish-run.mjs --run <run>`. The script verifies that the working tree is identical to the reviewed snapshot, prints the message, the changed files and the diff statistics, and sets the phase to `awaiting_confirmation`. Changes after the review are accepted only if they are additions to the end of the out-of-scope file (with the reviewed content left intact at the beginning). Any other change (another file, or deleting or rewriting existing records) is refused, so have the changes reviewed again with `request-review.mjs` and retry (you can request a review from the ready-to-finish and awaiting-confirmation phases too).
3. If autoCommit is false (the default): include the output (the commit message, changed files and diff statistics) in the body of your reply to show the user, and rerun with `--commit` after getting approval. Get the approval through a choice, not by asking in text. Use `AskUserQuestion` with exactly two options, "Commit" and "Don't commit" (「コミットする」 and 「コミットしない」 in Japanese); instructions such as changes to the message come through the free-text field that is added automatically. If "Commit" is chosen, run `--commit`. If "Don't commit" is chosen, stay in the awaiting-confirmation phase and wait for instructions. Where no tool for showing choices is available, ask in text; you may end the turn while waiting for approval. If autoCommit is true: run it with `--commit` right away.
4. `--commit` runs `git add -A` → compares the index with the reviewed tree (and cancels if it contains something that is not in the snapshot, such as an ignored file that was added with `git add -f`) → runs `git commit -F`. The repository's git hooks (pre-commit and so on) run as usual, so if it fails, read the output and fix the cause, and if that changed anything, have it reviewed again before retrying. If `checkPushAfterCommit` is true, also report the push check in the output.

### 7. Clean up

Keep the review request, prompts, results, disposition tables and logs in `.tmp/review-loop/<run>/` as a record. Delete them with `bun ${CLAUDE_PLUGIN_ROOT}/dist/cleanup-run-files.mjs --run <run>` only when asked (a Run in progress cannot be deleted).

## Writing the commit message

- **Match the repository's format and language**: Check the format of recent commits with `git log -10` (Conventional Commits or not, the language of the subject, capitalization) and the trailers (such as `Co-Authored-By`), and follow them. If no convention is apparent, use Conventional Commits.
- **Subject**: `<type>(<scope>): <summary>` (scope is optional; type is one of `feat` `fix` `refactor` `perf` `docs` `test` `chore` `build` `ci` `style` `revert`). Use the imperative present tense, with no period at the end. Aim for about 50 characters and do not exceed 72 (`finish-run.mjs` checks this).
- **Body**: Omit it if the subject is enough. Write one, after a blank line, only when the reason cannot be read from the diff, compatibility is broken, migration is needed, or there is a related issue. Write why, not what. Wrap at about 72 characters and use `-` for bullets.
- **What not to write**: Openings such as "This commit", lists of changes that are obvious from the diff, a file name that repeats the scope, emoji (unless the repository's conventions call for them), and statements that it was written by AI (unless the repository's conventions or trailers call for them).
- For changes that break compatibility, security fixes, data migrations and reverts, do not stop at the subject; explain the circumstances in the body.

## Out-of-scope problems

If you find a bug or improvement idea during the loop that is not required to complete the request, do not fix it; add it to the out-of-scope file (with `review-loop <Run ID> self` as the source). Do not widen the scope of the request on your own. Reviewer findings that you marked `out_of_scope` go in the same file. Follow the file's own rules for adding rows.

## Stopping, pausing and the Stop hook

- Abort: `bun ${CLAUDE_PLUGIN_ROOT}/dist/finish-run.mjs --run <run> --abort`. The working tree is kept.
- Pause: To ask the user a question and wait for the answer, run `bun ${CLAUDE_PLUGIN_ROOT}/dist/pause-run.mjs --run <run> --reason "<summary of the question>"` before ending the turn. Running the script for the next step clears the pause.
- The plugin's Stop hook (`stop-guard.mjs`) makes you continue, giving the next step as the reason, when you try to end the turn while the Run is in the `implementing` / `reviewing` / `triaging` / `fixing` / `ready_to_finish` phase. You may stop while a background command is running (waiting for a review), while paused, and in the phases that wait for the user's decision (`awaiting_confirmation` / `review_failed` / `max_rounds`). Runs that have not been updated for 24 hours are not watched.
- Claude Code cuts off consecutive continuations by a Stop hook after a certain number, but the count restarts with every tool call, so `maxRounds` is what limits the number of rounds.
- A Run records the session ID at its start (the environment variable `CLAUDE_CODE_SESSION_ID`), and the Stop hook watches only the Runs that match the `session_id` in the hook input (a Run whose ID could not be obtained is watched by every session). Other sessions in the same repository are not held up.
- If `request-review.mjs` died partway and left a Run in `reviewing`, you can rerun the same command once the time limit (`timeoutMinutes`) has passed and all the recorded reviewer processes have exited. Until then, treat it as running and wait.

## Completion criteria

You are done when no findings need action and `finish-run.mjs` has reached the awaiting-confirmation phase (autoCommit=false) or committed (autoCommit=true). When waiting for confirmation, the scope of this skill extends to running `--commit` after approval and reporting the result.
