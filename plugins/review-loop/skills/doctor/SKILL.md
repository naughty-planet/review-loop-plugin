---
name: doctor
description: Diagnoses whether review-loop can run here (Bun, the enabled reviewers (Codex CLI, agy) and their logins, locations exposed to agy's sandbox and MCP permission rules, git, .claude/review-loop.json, permission allow rules, lint and test commands, leftover Runs), and explains fixes and how to do a trial run. Use for requests such as "check my review-loop setup", "doctor", 「review-loop の導入を確認して」, and for /review-loop:doctor.
argument-hint: "[--run-commands] [--language <ja|en>]"
allowed-tools: Bash(bun ${CLAUDE_PLUGIN_ROOT}/dist/doctor.mjs*)
---

# review-loop doctor

review-loop をこのリポジトリで回せるかを確かめる。確かめるのは script で、このスキルを読む側（LLM）は結果を読んで直し方を伝える。レビュアーにレビューは出さない。

## 手順

1. 対象のリポジトリの中で次を実行する。依頼に `--run-commands` があれば付ける（`lintCommand`・`testCommand` を実際に実行して確かめる。時間がかかるので、付けるのは依頼されたときだけ）。

   ```bash
   bun ${CLAUDE_PLUGIN_ROOT}/dist/doctor.mjs [--run-commands] [--language <ja|en>]
   ```

   出力の言語は設定の `language`（既定は日本語）。依頼者が英語で話していて設定が無ければ `--language en` を付ける。結果の説明も依頼者の言語で書く。英語の出力では、以下の `[注意]` は `[WARN]` と出る。

   一覧が出ずに失敗したら、script を動かす Bun が使えていない。
   - `bun: command not found` など: Bun が入っていないか PATH に無い。`curl -fsSL https://bun.sh/install | bash`（Homebrew なら `brew install oven-sh/bun/bun`）で入れ、シェルを開き直してから Claude Code を再起動するよう伝える。入っているのに見つからないなら、`~/.bun/bin` が PATH にあるかを確かめてもらう。
   - 構文や API のエラー: Bun が古い。`bun upgrade` を案内する（1.3 以上が必要）。
   - どちらの場合も、他の項目は確かめられていないので、直したらもう一度 doctor を実行するよう伝える。

2. 結果をそのまま見せ、`[NG]` と `[注意]` の項目ごとに、`→` の対処を具体的な手順にして伝える。
   - `[NG]` は直さないと Run が始められないか、途中で止まるもの。`[注意]` は回るが手間が増えるもの（例: allow が無いとループの途中で権限の確認が出る）。
   - 設定ファイル（`.claude/review-loop.json`・`.claude/settings*.json`）の書き換えは、依頼者が頼んだときだけ行う。
   - 「agy のサンドボックスに見せる場所」（英語では Locations exposed to agy's sandbox）が `[注意]` なら、agy はテストを流せないことが多い。ツールチェーンの場所（`which node`・`which bun` などの実体。`realpath` で確かめる）を `agy.readPaths`、依存の場所（`node_modules` など）を `agy.linkPaths` に足す方法を README.ja.md の「テストを流させる」（README.md の「Letting agy run tests」）に沿って伝える。許可した場所は agy（Gemini）から読めるので、認証情報を含む場所（`~` 全体や `~/.config`）は勧めない。
   - 「agy に渡す許可ルール」（英語では Permission rules passed to agy）が `[注意]` なら、`agy.allowRules` のルールが、利用者自身の agy の設定（`~/.gemini/antigravity-cli/settings.json` の `permissions` の `deny`・`ask`）に負けている。agy は Deny > Ask > Allow の順で決める。`ask` に重なるツールは、呼ぶと確認を出せずに拒否されてレビューが打ち切られる。`deny` に重なるツールは使えないが、レビューは続く。どのルールがどれに負けているかを伝え、利用者の設定を見直すかどうかは依頼者に決めてもらう（利用者の agy の設定は書き換えない）。
   - `--run-commands` を付けずに実行し、lint やテストのコマンドが設定されていれば、実行して確かめるかを尋ねてよい。

3. `[NG]` が 0 件なら、doctor では確かめられないこと（Stop フックが効くか・ループの途中で権限の確認が出ないか・手順どおりに一周するか）を確かめる試運転を案内する。使い捨てのリポジトリで、レビュアーの負担を軽くして回す。

   ```bash
   mkdir -p /tmp/rl-try && cd /tmp/rl-try && git init && echo 'export const add = (a, b) => a + b;' > calc.js && git add -A && git commit -m init
   ```

   そのディレクトリで Claude Code を起動し、次を頼む。

   ```text
   /review-loop:review-loop calc.js に割り算の関数を足して。0 で割ったら RangeError --effort low --max-rounds 2
   ```

   コミットの確認待ちまで、依頼者が「続けて」と言わずに進めば成功。
