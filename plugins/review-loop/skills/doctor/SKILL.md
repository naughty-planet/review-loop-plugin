---
name: doctor
description: Diagnoses whether review-loop can run here (Bun, the enabled reviewers (Codex CLI, agy) and their logins, locations exposed to agy's sandbox and MCP permission rules, git, .claude/review-loop.json, permission allow rules, lint and test commands, leftover Runs), and explains fixes and how to do a trial run. Use for requests such as "check my review-loop setup", "doctor", 「review-loop の導入を確認して」, and for /review-loop:doctor.
argument-hint: "[--run-commands] [--language <ja|en>]"
allowed-tools: Bash(bun ${CLAUDE_PLUGIN_ROOT}/dist/doctor.mjs*)
---

# review-loop doctor

Check whether review-loop can run in this repository. The script does the checking; you (the LLM reading this skill) read the results and explain how to fix problems. No review is requested from the reviewers.

## Procedure

1. Run the following inside the target repository. Add `--run-commands` if the request includes it (it actually runs `lintCommand` and `testCommand` to check them, which takes time, so add it only when asked).

   ```bash
   bun ${CLAUDE_PLUGIN_ROOT}/dist/doctor.mjs [--run-commands] [--language <ja|en>]
   ```

   The output language is `language` in the configuration (Japanese by default). If the user is speaking English and it is not configured, add `--language en`. Write your explanation of the results in the user's language too. In Japanese output, `[WARN]` is shown as `[注意]`.

   If it fails without printing the list, Bun, which runs the script, is not usable.
   - `bun: command not found` or similar: Bun is not installed or not on the PATH. Tell the user to install it with `curl -fsSL https://bun.sh/install | bash` (or `brew install oven-sh/bun/bun` with Homebrew), reopen the shell, and restart Claude Code. If it is installed but not found, have them check that `~/.bun/bin` is on the PATH.
   - Syntax or API errors: Bun is too old. Suggest `bun upgrade` (1.3 or later is required).
   - In either case the other items have not been checked, so tell the user to run doctor again after fixing it.

2. Show the results as they are, and for each `[NG]` and `[WARN]` item, turn the fix after `→` into concrete steps.
   - `[NG]` items prevent a Run from starting or stop it partway unless they are fixed. `[WARN]` items do not stop it but cost extra effort (for example, without the allow rule, permission prompts appear in the middle of the loop).
   - Edit configuration files (`.claude/review-loop.json`, `.claude/settings*.json`) only when the user asks you to.
   - If "Locations exposed to agy's sandbox" (「agy のサンドボックスに見せる場所」) is `[WARN]`, agy often cannot run tests. Explain how to add the toolchain locations (the real paths of `which node`, `which bun` and so on; check with `realpath`) to `agy.readPaths` and the dependency locations (such as `node_modules`) to `agy.linkPaths`, following "Letting agy run tests" in the plugin's README.md (「テストを流させる」 in README.ja.md). agy (Gemini) can read the permitted locations, so do not recommend locations that contain credentials (all of `~`, or `~/.config`).
   - If "Permission rules passed to agy" (「agy に渡す許可ルール」) is `[WARN]`, rules in `agy.allowRules` are overridden by the user's own agy settings (`deny` and `ask` under `permissions` in `~/.gemini/antigravity-cli/settings.json`). agy decides in the order Deny > Ask > Allow. Calling a tool that matches `ask` is denied because confirmation is impossible, and the review is cut off. A tool that matches `deny` cannot be used, but the review continues. Explain which rule is overridden by which, and let the user decide whether to change their settings (do not edit the user's agy settings).
   - If you ran it without `--run-commands` and lint or test commands are configured, you may ask whether to run them to check.

3. If there are no `[NG]` items, guide the user through a trial run to check what doctor cannot (whether the Stop hook works, whether permission prompts appear in the middle of the loop, and whether the loop completes a full cycle). Use a throwaway repository and keep the load on the reviewer light.

   ```bash
   mkdir -p /tmp/rl-try && cd /tmp/rl-try && git init && echo 'export const add = (a, b) => a + b;' > calc.js && git add -A && git commit -m init
   ```

   Have the user start Claude Code in that directory and ask for the following (translated into the user's language).

   ```text
   /review-loop:review-loop Add a division function to calc.js. Throw a RangeError when dividing by 0 --effort low --max-rounds 2
   ```

   It is a success if the loop reaches the commit confirmation without the user having to say "continue".
