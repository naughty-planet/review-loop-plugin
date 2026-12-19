# review-loop

[English](README.md) | 日本語

Claude Code が実装し、Codex CLI と agy（Antigravity CLI。Gemini など）のどちらか、または両方がレビューし、Claude Code が所見を精査して直す、という往復を、対応すべき指摘が無くなるまで自動で続ける Claude Code プラグイン。最後にコミットメッセージを書き、確認を取ってコミットする（設定で自動コミットにもできる）。Stop フックで、ループの途中で Claude がターンを終えないようにする。

このリポジトリ自体が Claude Code のマーケットプレイスになっている（[openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc) と同じ形）。既定の言語は日本語で、レビューの所見・依頼書・依頼者への報告・script の出力は、設定の `language` で英語に切り替えられる。スキルの本文とレビュアーへの依頼文の雛形は英語で書いてある（出力の言語には影響しない）。

## 含まれるもの

| 種類 | 名前 | 内容 |
| --- | --- | --- |
| スキル | `review-loop:review-loop` | ループ全体の手順。`/review-loop:review-loop <依頼>` か「レビューループで〜」で使う |
| スキル | `review-loop:write-review-request` | 変更の意図・検証状況をまとめたレビュー依頼書を書く。単体でも使える |
| スキル | `review-loop:perform-code-review` | レビュアー側の手順・観点・重大度。review-loop では本文がレビュアーへのレビュー依頼に埋め込まれる。単体でも使える |
| スキル | `review-loop:doctor` | 導入の診断（Bun・有効なレビュアーの CLI とログイン・git・設定・権限の allow・lint とテスト・残った Run）と試運転の案内。`/review-loop:doctor` で使う |
| フック | Stop | Run が途中のままターンを終えようとしたら、次の工程を示して続行させる |
| script | `dist/*.mjs` | 工程の進行・スナップショット・レビュアーの呼び出し・対応表の検証・コミット。Bun で動く 1 ファイルずつの ESM（依存も同梱） |

## 前提

- [Bun](https://bun.sh) 1.3 以上（`bun` が PATH にあること。Stop フックも `bun` で動く）
- 設定で有効にしたレビュアーの CLI（既定は Codex だけ）
  - [Codex CLI](https://github.com/openai/codex)（`codex` が PATH にあり、`codex login` 済み）
  - agy を使うなら [Antigravity CLI](https://antigravity.google/)（`agy` が PATH にあり、端末で `agy` を一度対話で起動してログイン済み）。[agy をレビュアーにする](#agyantigravity-cliをレビュアーにする)も読む
- git リポジトリの中で使う

Node.js や `node_modules` は利用先には要らない。

## 導入

### 1. マーケットプレイスの追加とインストール

Claude Code の中で:

```text
/plugin marketplace add naughty-planet/review-loop-plugin
/plugin install review-loop@review-loop
```

端末からなら:

```bash
claude plugin marketplace add naughty-planet/review-loop-plugin
```

```bash
claude plugin install review-loop@review-loop
```

プロジェクトごとに入れたいときは `--scope project`（`.claude/settings.json` に「このプロジェクトで有効」と書かれ、リポジトリで共有される。本体は各自のインストールが要る。[チームの人がクローンしたとき](#チームの人がクローンしたとき)）か `--scope local` を付ける。インストール後は Claude Code を再起動するか `/reload-plugins` を実行する。

### 2. 権限の allow（各プロジェクト）

プラグインからは権限の設定を配れない（プラグインの `settings.json` で効くのは `agent` と `subagentStatusLine` だけ）。スキルの `allowed-tools` で script の実行は許可しているが、それが効くのはスキルを呼んだターンの間だけなので、ループの途中で確認が出ないよう、プロジェクトの `.claude/settings.json`（個人用なら `.claude/settings.local.json`）に次を足す。

```json
{
	"permissions": {
		"allow": [
			"Bash(bun */.claude/plugins/cache/review-loop/review-loop/*/dist/*)"
		]
	}
}
```

script はプラグインのキャッシュ（`~/.claude/plugins/cache/review-loop/review-loop/<バージョン>/dist/`）に置かれる。バージョンが変わってもそのまま効くよう、パスの一部を `*` にしている。テストや lint のコマンドも往復のたびに実行されるので、必要ならそれらも allow に足す。

### 3. `.gitignore`（任意）

作業用ファイルは `.tmp/review-loop/<Run ID>/` に置かれ、`.tmp/review-loop/.gitignore`（中身は `*`）が自動で作られるので、そのままでもスナップショットとコミットには入らない。プロジェクトの `.gitignore` で `.tmp/` をまとめて無視しておいてもよい。

`.claude/settings.local.json` を git で管理していないなら、それも `.gitignore` に入れておく（入っていないと、未追跡のファイルとしてレビューとコミットの対象になる）。

### 4. 設定ファイル（任意）

プラグイン本体はキャッシュに置かれて書き換えられないので、プロジェクトごとの値はリポジトリの `.claude/review-loop.json` に置く。項目はすべて任意で、知らない項目はエラーになる。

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
	"language": "ja",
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

| 項目 | 既定値 | 意味 |
| --- | --- | --- |
| `reviewers` | `["codex"]` | レビュアー。`["codex"]`（Codex だけ）/ `["agy"]`（agy だけ）/ `["codex", "agy"]`（両方。並列に動かし、所見を 1 つの一覧にまとめる） |
| `codex.model` | `null` | Codex のモデル。`null` は `~/.codex/config.toml` の既定 |
| `codex.reasoningEffort` | `null` | `none` / `minimal` / `low` / `medium` / `high` / `xhigh`。`null` は Codex の既定 |
| `agy.model` | `null` | agy のモデル（`agy models` で出る ID。例 `gemini-4-neon-high`）。`null` は agy の設定の既定 |
| `agy.effort` | `null` | `low` / `medium` / `high` / `xhigh` / `max`。`null` は agy の既定 |
| `agy.readPaths` | `[]` | agy のサンドボックスの中のコマンドに読み取り専用で見せる場所（mise などで入れたツールチェーン）。絶対パスか `~/` で始まるパス（`~` は各自のホームになるので、チームで共有できる）。[テストを流させる](#agy-にテストを流させる)を参照 |
| `agy.linkPaths` | `[]` | agy のレビュー用のコピーの中に、元のリポジトリの同じ場所から複製する場所（`node_modules` など .gitignore で無視された依存）。リポジトリルートからの相対パス。複製はコピーの中で書けて、元には届かない（名前はリンクで置いていた 0.6.0 までのまま） |
| `agy.allowRules` | `[]` | agy へレビューの回だけ渡す MCP の許可ルール。`mcp(サーバー/ツール)` か `mcp(サーバー/*)` の形（`mcp(*)` と、`command(...)` など mcp 以外のルールはエラーになる）。利用者の agy の設定は変えない。[MCP のツールを使わせる](#agy-に-mcp-のツールを使わせる)を参照 |
| `language` | `"ja"` | 依頼書・所見・対応表の note・依頼者への報告と、script の出力（doctor の診断など）の言語。`"ja"`（日本語）か `"en"`（英語）。範囲外の記録先の雛形も、作られるときの言語になる。コミットメッセージの言語はリポジトリの慣例に従う。0.6.1 以前はこの項目を設定エラーにするので、チームで共有するなら全員が更新してから書く |
| `maxRounds` | `5` | レビューを出す回数の上限。達したら止めて判断を仰ぐ |
| `autoCommit` | `false` | `true` なら確認を挟まずにコミットする |
| `timeoutMinutes` | `30` | 1 回のレビューの打ち切り時間（レビュアーごと） |
| `conventionFiles` | `null` | 実装側とレビュアーが従う規約ファイル。`null` は `AGENTS.md`・`CLAUDE.md`・`.claude/CLAUDE.md` のうち、あるもの |
| `outOfScopeFile` | `"docs/out-of-scope-todo.md"` | 範囲外の問題の記録先。無ければ最初の記録のときに雛形から作られる |
| `lintCommand` / `testCommand` | `null` | 実装と修正のあとに通すコマンド。`null` は規約ファイルの決まりに従う。レビュアーへの依頼文にも載る |
| `checkPushAfterCommit` | `false` | `true` ならコミット後に upstream が HEAD と一致するか（post-commit フックなどで push されたか）を報告する |

トップレベルの `model` / `reasoningEffort` は、レビュアーが Codex だけだった頃の書き方で、`codex.model` / `codex.reasoningEffort` と同じ意味になる（両方に書くとエラー）。

`reviewers`・Codex のモデルと effort（`--model` / `--effort`）・agy のモデルと effort（`--agy-model` / `--agy-effort`）・`language`・`maxRounds`・`autoCommit`・`timeoutMinutes` は、依頼文の `--reviewers codex,agy` などで Run ごとに上書きできる。設定は Run の開始時に読み、状態ファイルに保存するので、途中で設定ファイルを書き換えても進行中の Run には効かない（agy が MCP の拒否で止まった Run には、`request-review` の `--agy-allow-rule` でルールを足せる。[MCP のツールを使わせる](#agy-に-mcp-のツールを使わせる)）。

範囲外の記録先は、1 件 1 行の Markdown の表で、`| OOS-<連番> |` で始まる行の「発見元」の欄に `review-loop <Run ID> <所見 ID>` を書く形（雛形に記入の決まりがある）。この形の行があれば、既存のファイルもそのまま使える。

### 5. 診断と試運転

```text
/review-loop:doctor
```

Bun のバージョン・有効なレビュアーの CLI とログイン（agy は利用枠の残りも）・git（HEAD があるか）・設定ファイル・権限の allow・lint とテストのコマンド・残った Run を確かめ、`[OK]` / `[注意]` / `[NG]` で一覧にする（`--language en` を付けるか、設定の `language` が `"en"` なら英語で出す）（レビュアーにレビューは出さない）。`--run-commands` を付けると `lintCommand`・`testCommand` を実際に実行して確かめる。script を直接 `bun <dist の場所>/doctor.mjs` で実行してもよく、NG があれば終了コード 1。

Stop フックが効くか、ループの途中で権限の確認が出ないかは、Claude Code の中で回さないと確かめられない。NG が無ければ、doctor スキルが使い捨てのリポジトリでの試運転（`--effort low --max-rounds 2`）を案内する。

### チームの人がクローンしたとき

`--scope project` で入れたリポジトリには、`.claude/settings.json` の `enabledPlugins`（`"review-loop@review-loop": true`）と、手順 2〜4 の allow・`.gitignore`・`.claude/review-loop.json` が入っている。ただしプラグイン本体は入っておらず、クローンしただけでは使えない（有効の設定はあるが、本体が各自の `~/.claude/plugins/cache/` に無い）。クローンした人がやるのは次の 3 つだけ。

1. 「前提」の Bun と、設定で有効なレビュアーの CLI（Codex CLI・agy）を入れてログインする
2. マーケットプレイスを追加し（各自のユーザー設定に入る）、そのリポジトリのディレクトリで project スコープでインストールする

   ```bash
   claude plugin marketplace add naughty-planet/review-loop-plugin
   ```

   ```bash
   claude plugin install review-loop@review-loop --scope project
   ```

   Claude Code v2.1.292 以上なら、`claude plugin install review-loop --marketplace naughty-planet/review-loop-plugin --scope project` の 1 つで両方を済ませられる。
3. Claude Code を再起動し、`/review-loop:doctor` で確かめる

手順 2〜4 の設定はリポジトリから届くので、やり直さなくてよい。リポジトリを最初に信頼する（ワークスペースの信頼ダイアログに答える）までは、プロジェクトの設定にあるプラグインは読み込まれない。

### 更新

新しいバージョンが出たら、端末で次の 2 つを実行する（Claude Code の中の `/plugin` は引数を付けても設定画面が開くだけ）。まずマーケットプレイスの写しを最新にする。これはどのディレクトリで実行しても同じ。

```bash
claude plugin marketplace update review-loop
```

次にプラグインを入れ替える。`--scope` は入れたときと同じにし、`project` / `local` で入れたなら、入れたプロジェクトのディレクトリで実行する（既定は `user`）。

```bash
claude plugin update review-loop@review-loop --scope project
```

実行したら Claude Code を再起動する。どのスコープで・どのプロジェクトに入れたかは `claude plugin list`（プロジェクトのパスまで見るなら `~/.claude/plugins/installed_plugins.json`）で分かる。設定画面から更新する場合も、マーケットプレイス → プラグインの順に更新する。

プラグイン本体はスコープに関係なく `~/.claude/plugins/cache/review-loop/review-loop/<バージョン>/` に置かれ、スコープで変わるのはどこで有効になるかだけ。更新のあとは `/review-loop:doctor` で動くかを確かめる。

## 使い方

```text
/review-loop:review-loop calc.js に割り算の関数を足して。0 で割ったら RangeError
```

「レビューループで〜を実装して」のように頼んでもよい。流れは次のとおり。

1. `start-run` が Run を始める（`.tmp/review-loop/<Run ID>/state.json`）
2. Claude が実装し、テストと lint を通す
3. `write-review-request` で依頼書を書く（1 回目だけ）
4. `request-review` が作業ツリーをスナップショットし、設定のレビュアーにレビューさせる（Codex は `codex exec -s read-only`、agy は使い捨てのクローンで `agy -p`。両方なら並列）。2 回目以降は前回のスナップショットからの差分と前回の対応表を渡す。1 人でも失敗したら止まり、再実行では失敗したレビュアーだけが動く
5. Claude が所見を現物で確かめ、対応（addressed）・却下（rejected）・範囲外（out_of_scope）の対応表を書く。`record-dispositions` が検証する
6. addressed があれば直して 4 へ戻る。無ければ 7 へ
7. コミットメッセージを書き、`finish-run` がレビュー済みの内容と作業ツリーが同じことを確かめて確認待ちにする。承認後にコミットする

詳しい手順は [skills/review-loop/SKILL.md](plugins/review-loop/skills/review-loop/SKILL.md)（英語）。

## agy（Antigravity CLI）をレビュアーにする

`.claude/review-loop.json` の `reviewers` に `"agy"` を入れると、Antigravity CLI（`agy`）にもレビューさせる。

- **規約**（2026-12-03 時点）: 改造していない `agy` をヘッドレス（`agy -p`）で別のハーネスから呼ぶことは、Antigravity の規約と FAQ が認めている（[FAQ](https://antigravity.google/docs/faq/)・[Additional Terms](https://antigravity.google/terms)）。このプラグインは `agy` を子プロセスとして起動するだけで、認証情報（OAuth トークンなど）には触れない。1 人分の利用枠をチームで共有するような使い方は規約で禁じられているので、各自のアカウントでログインする。
- **送ったコードの扱い**: 規約の第 5 条で、送った内容（レビュー対象のコード）は Google の研究・改善に使われ、人が目を通すこともあるとされている。社外秘のリポジトリで使う前に、Antigravity の設定で使われないようにする（オプトアウト）か、使ってよいかを確かめる。
- **利用枠**: レビューのたびに利用枠を消費する。`/review-loop:doctor` が `agy usage` で残りを確かめ、少なければ注意を出す。枠が切れたなどで agy が失敗し続けるときは、依頼者の判断でそのラウンドだけ `--skip-reviewer agy` で Codex だけで進められる。
- **読み取り専用の代わり**: agy には Codex の `-s read-only` に当たるモードが無い（plan モードは計画の前置きだけを返して止まる）。そこで、一時ディレクトリに `git clone --shared --no-checkout` で独立したコピーを作り（オブジェクトは元のリポジトリを読むだけ。remote は消し、git フックは動かさない）、HEAD を元と同じコミットにしてレビュー対象のスナップショットを展開し、その中で `agy --sandbox` を動かす。agy がファイルを書き換えたり `git branch`・`git stash`・`git config` を実行したりしても、変わるのはコピーだけで、終わったらコピーごと消す（`git worktree` は `.git` を共有するので、これらが元のリポジトリに届いてしまう。2026-12-03 に実測）。レビューの前後で作業ツリーが変わっていないことも確かめる。`.gitignore` で無視されたファイル（`node_modules` など）はコピーに無い（`agy.linkPaths` で複製を置ける。次の項目）。`request-review` が途中で強制終了されると、一時ディレクトリ（`$TMPDIR/review-loop-copy-*`）が残ることがある（消してよい）。
- <a id="agy-にテストを流させる"></a>**テストを流させる**: agy のサンドボックス（macOS は `sandbox-exec`）は、許可していない場所を隠す。そのままだと、ホームの下（mise・asdf・nvm など）に入れた `node` や `bun` は `operation not permitted` で起動できず、コピーには依存（`node_modules`）も無く、ネットワークも使えないので入れられない。テストは Codex 頼みになる。agy にもテストを流させるには、`agy.readPaths` にツールチェーンの場所、`agy.linkPaths` に依存の場所を書く。
  - 言語ごとの例（ツールの置き場所は各自の環境で `which` と `realpath` で確かめる）。

    | プロジェクト | `readPaths` | `linkPaths` | 通るもの・通らないもの |
    | --- | --- | --- | --- |
    | Bun / Node（mise） | `["~/.local/share/mise", "~/.local/bin"]` | `["node_modules"]` | 通る（2026-12-03 に、`bun test` と `tsc --incremental` を確認）。モノレポで下の階層にも `node_modules` があれば `"packages/app/node_modules"` のように 1 つずつ書く |
    | Bun / Node（nvm・Homebrew） | `["~/.nvm"]` / `["/opt/homebrew"]` | `["node_modules"]` | 同上 |
    | Rust（rustup） | `["~/.cargo", "~/.rustup"]` | なし | 依存クレートの無いものは通る（2026-12-03 に確認。`target/` はコピーの中に作られ、毎回ゼロからビルドする）。依存クレートがあると、cargo が `~/.cargo` の中のロックに書き込もうとして落ちるおそれがある（未確認）。大きいプロジェクトは `timeoutMinutes` に引っかかりやすい。`target/` を `linkPaths` に書くと複製されて書けるので、前回のビルドを使える見込み（未確認） |
    | Python（uv・venv） | `["~/.local/share/uv"]`（uv が入れた Python） | `[".venv"]` | 未確認。`.venv` の中の Python が指す実体（`realpath .venv/bin/python`）も `readPaths` に要る。`__pycache__` や `.pytest_cache` はコピーの中に作られる |
    | PHP / Laravel（Homebrew） | `["/opt/homebrew"]` | `["vendor"]` | 未確認。`.env` はサンドボックスが既定で読めなくしているので、`APP_KEY` などを `phpunit.xml` に持たないテストは落ちる。MySQL・Redis などにつなぐテストはネットワークが使えないので落ちる（SQLite のインメモリなら通る見込み） |
    | Go | `["~/.local/share/mise"]` など Go の場所、`["~/go/pkg/mod"]` | なし | 未確認。ビルドキャッシュ（`~/Library/Caches/go-build`）に書けないと落ちるおそれがある |

  - どの言語でも、データベースや Docker など外のサービス、`.env` などの秘密の値、書き込みが要るキャッシュを使うテストは agy では通らない。そうしたテストの確認は Codex に任せる（Codex は利用者の環境で読み取り専用で動くので、依存も揃っている）。
  - レビューのたびに、`readPaths` と `linkPaths` の元の場所を許可する `read_file(...)` のルールを書いた設定を、`agy --settings` でその回だけ渡す。利用者自身の agy の許可ルール（`~/.gemini/antigravity-cli/settings.json` の `permissions`。deny を含む）は引き継ぐ。ルールはリンクをたどった先の実体のパスで書くので、`~/.local/bin` の中のコマンドが別の場所へのリンクなら、その場所も `readPaths` に足す。
  - `linkPaths` の場所（`node_modules` など）は、レビューのたびにコピーの中へ複製する（macOS は `cp -c -R` で APFS の複製、Linux は `cp -R --reflink=auto` で btrfs・XFS などの複製。どちらも容量をほとんど食わない。Linux で複製できないファイルシステム（ext4 など）では普通のコピーになる。macOS で `cp -c` が失敗したときと、ほかの OS では、Node の `fs.cp` でコピーし、macOS の場合はログに書く）。中のシンボリックリンクはそのまま写す。複製はコピーの中で書けるので、tsc のキャッシュ（`node_modules/.cache/tsc`）やパッケージの中への書き込みも通り、元には届かない。中の絶対パスのリンクが元の場所を指していても読めるよう、元の場所の読み取りも許可する。無い場所は飛ばしてログに書く（チームの人によってツールの置き場所が違っても止まらない）。`/review-loop:doctor` が無い場所を挙げる。
  - 0.6.0 までは複製でなくリンクで置いていた。そのため、依存先を持つパッケージ（`node-html-parser` → `he` など）の読み込みが `Cannot find package` で落ちていた。Bun や Node がリンク先の実体（元のリポジトリの中）から親のフォルダーをさかのぼって依存を探し、サンドボックスが元のリポジトリを隠すためである（2026-12-10 に agy 1.5.28 で実測。元のリポジトリが `/tmp` の下なら読めてしまうので起きない）。
  - 複製にかかる時間の目安（APFS）: 44,506 ファイル・439MB の `node_modules` で、複製 4.5 秒、後片付けの削除 1.4 秒。agy の 1 回ごとにかかる。
  - 許可した場所は agy（Gemini）から読めるので、中身が Google に送られることがある。ツールチェーンと依存だけにして、`~` や `~/.config` のように認証情報を含む場所は許可しない。
  - 設定に関わらず、コピーが読む元のリポジトリの `.git/objects`（worktree なら共有の `.git/objects`）は読み取りを許可する。これが無いと、依頼文の `git diff HEAD <ツリー>` や `git status` が `fatal: bad object HEAD` で落ちる。そのため agy はコミット履歴の中身も読める（過去のコミットに秘密の値が入っていれば、それも読める）。
  - `bunx` は一時ディレクトリに書けず失敗することがある（`unable to write files to tempdir: EPERM`）。`./node_modules/.bin/tsc` のように直接呼べば通る。
  - 2026-12-03 に、このリポジトリの `bun test`・`tsc --incremental`・`git diff`・`git status` が agy の中で通ることを確かめた。
- <a id="agy-に-mcp-のツールを使わせる"></a>**MCP のツールを使わせる**: ヘッドレスの agy（`agy -p`）は確認のダイアログを出せない。許可の無い MCP のツールを呼ぶと自動で拒否し、その場でレビューを打ち切る（終了コード 0・空の応答。2026-12-05 に agy 1.5.24 で実測）。依頼書が「DB の実測」を根拠に挙げていて、agy が MCP で裏取りしようとしたときなどに起きる。依頼書が同じなら、再実行しても同じ所で止まる。レビューで使わせてよいツールを `agy.allowRules` に書くと、レビューの回だけ許可される。

  ```json
  { "agy": { "allowRules": ["mcp(supabase/execute_sql)", "mcp(j-quants-doc-mcp/*)"] } }
  ```

  - 書式は agy の許可ルール（[Agent permissions](https://antigravity.google/docs/permissions)）のうち、ツール単位の `mcp(サーバー/ツール)` とサーバー単位の `mcp(サーバー/*)`。サーバーの名前は、agy の MCP の設定（各自の `~/.gemini/config/mcp_config.json` か、リポジトリの `.agents/mcp_config.json`）の `mcpServers` のキー。名前が違うルールは、どのツールにも当たらないだけでエラーにならない。
  - 全サーバーを通す `mcp(*)` と、`command(...)`・`read_url(...)`・`write_file(...)` など mcp 以外のルールは、設定の検証で拒否する。agy では、`command` の許可はサンドボックスの外での実行にも効き、`read_url` はサンドボックスの通信の許可に入り、`write_file` はコピーの外へ書ける。どれも、使い捨てのコピーとサンドボックスで作った読み取り専用の代わりを破れる。MCP のサーバーも、サンドボックスとコピーの外で動く（サンドボックスの中は通信できないが、MCP のツールは DB などに届く）。許可したツールにできることは、そのままレビュアーにできることになる。
  - このルールはレビューの回だけに効く（`read_file(...)` のルールと同じ設定に足して、`agy --settings` でその回だけ渡す）。利用者の agy の設定（`~/.gemini/antigravity-cli/settings.json`）は書き換えないので、ほかのプロジェクトや対話の agy には効かない。
  - 利用者の agy の設定の `deny`・`ask` は引き継ぐ。agy は Deny > Ask > Allow の順で決めるので、利用者の `deny`・`ask` が勝つ。`ask` に重なるツールは、ヘッドレスでは確認を出せずに拒否され、レビューが打ち切られる。`deny` に重なるツールは使えないが、レビューは打ち切られずに続く（どちらも 2026-12-05 に agy 1.5.24 で実測）。`/review-loop:doctor` が、`agy.allowRules` に重なる `deny`・`ask` を挙げる。
  - 許可した MCP のツールの結果は agy（Gemini）に渡るので、中身が Google に送られる。本番のデータや個人情報を返すツールは許可しない。
  - サーバー単位の許可（`mcp(サーバー/*)`）は、そのサーバーの書き込み系のツールも通す。ツール単位で書いても、`execute_sql` のように何でも実行できるツールは書き込める。読み取り専用の接続（読み取り専用のロールや、ローカルの開発用の DB）につないだサーバーだけを許可するか、読み取りだけのツールをツール単位で書く。
  - 未対応の版（0.5.1 以前）は、`agy` の知らないキーを設定エラーにする。設定ファイルをチームで共有しているなら、全員がプラグインを更新してからキーを書く（[更新](#更新)）。
  - 設定は Run の開始時に状態ファイルへ保存するので、MCP の拒否で止まってから設定ファイルに足しても、進行中の Run には効かない。進行中の Run には、依頼者が許可したときだけ、`request-review` に `--agy-allow-rule 'mcp(サーバー/ツール)'`（複数ならカンマ区切り）を付けて再実行する。足したルールは状態ファイルに保存され、その Run の残りのラウンドにも効く。次の Run からも使うなら設定ファイルにも書く。
  - 渡したルールは、Run 開始時の要約と `.tmp/review-loop/<run>/<ラウンド>.agy.log` に出る。
  - 2026-12-05 に agy 1.5.24 で、ルールを渡さない回は `supabase/list_migrations` が拒否されて打ち切られ、`mcp(supabase/*)` を渡した回（設定ファイルと `--agy-allow-rule` の両方）は通ってレビューが最後まで終わることを確かめた。
- **失敗の判定**: agy は許可されていない操作を試みるとそこでレビューを終え、終了コード 0 のまま空の応答を返すことがある。構造化された最終応答（`--json-schema` の結果）が無いか、拒否された操作があれば（途中で打ち切られた不完全なレビューかもしれない）失敗として扱い、拒否された操作と実行したコマンドを `.tmp/review-loop/<run>/<ラウンド>.agy.log` に残す。MCP のツールの拒否は再実行では直らないので、拒否された対象（`mcp(supabase/execute_sql)` など）と、許可するときの足し方を失敗の出力に出す。
- **モデル**: `agy.model` が `null` だと、agy の設定（`~/.gemini/antigravity-cli/settings.json` の `model`）の既定で動く。軽いモデルが既定になっていることがあるので、レビューに使うモデルは `agy.model` で決めておくとよい（`agy models` で一覧が出る）。
- **会話履歴**: agy には Codex の `--ephemeral` に当たるものが無く、レビューのたびに agy の会話履歴が 1 件ずつ残る。

## 自作スキルだけを他のエージェントで使う

`write-review-request` と `perform-code-review` は特定のプロジェクトに依存しない書き方にしてあり、[skills CLI](https://github.com/vercel-labs/skills) で単体でも取り込める（Claude Code 以外のエージェントでも使える）。本文は英語だが、出力は依頼の言語になる。

```bash
npx skills add naughty-planet/review-loop-plugin --skill write-review-request
```

```bash
npx skills add naughty-planet/review-loop-plugin --skill perform-code-review
```

`review-loop` スキルはプラグインの script と Stop フックを前提にしているので、単体では取り込まない。

## 前提にした Claude Code の仕様

[公式ドキュメント](https://code.claude.com/docs/en/plugins)（plugins / plugin marketplaces / plugins reference / hooks / skills の節）で確かめた内容（2026-10-20 時点）。

- **マーケットプレイス**: `.claude-plugin/marketplace.json` に `name`・`owner.name`・`plugins[]`（各 `name` と `source`）を書く。`source` はマーケットプレイスのルートからの相対パス（`..` は使えない）。このリポジトリは `./plugins/review-loop` を指す。
- **プラグイン**: `.claude-plugin/plugin.json` の必須項目は `name` だけ。`skills/<名前>/SKILL.md` と `hooks/hooks.json` は既定の場所なのでマニフェストに書かなくても読まれる。`version` を書くと、そのバージョンでキャッシュされる（更新を配るには上げる）。
- **スキルの名前空間**: プラグインのスキルは `<プラグイン名>:<スキル名>` で呼ばれる（例 `/review-loop:write-review-request`）。手順の中から別のスキルを呼ぶときもこの名前を使う。
- **フック**: `hooks/hooks.json` は `{"hooks": {"Stop": [...]}}` の形。コマンドの中で `${CLAUDE_PLUGIN_ROOT}`（プラグインの置き場所）が使える。Stop フックは標準入力の JSON（`session_id`・`cwd`・`stop_hook_active`・`background_tasks` など）を受け取り、標準出力に `{"decision":"block","reason":"..."}` を出すとターンの終了を止めて続行させる。
- **スキル本文の変数**: `${CLAUDE_PLUGIN_ROOT}`・`${CLAUDE_SKILL_DIR}` はスキル本文と `allowed-tools` の Bash 規則の中で置き換えられる（Bash の環境変数としては渡らない）。
- **権限**: プラグインから `permissions` は配れない。スキルの `allowed-tools` はそのターンの間だけ効く。

## 開発

開発にも Bun を使う（テストは `bun:test`、ビルドは `Bun.build`）。配布物の `plugins/review-loop/dist/` はビルドしてコミットする。

```bash
bun install
```

```bash
bun run check
```

`check` は `plugin.json` と `marketplace.json` の `version` が一致しているかを確かめたうえで型検査・テスト・ビルドを行い、ビルド結果がコミット済みの `dist/` と同じことまで確かめる。ソースは `src/`（`bin/` が各 script の入口、`commands/` が各コマンド、`lib/` が共通部分）、レビュアーに渡す文面とスキーマは `src/assets/`、レビュアーごとの呼び出しは `src/lib/reviewers/`。`src/e2e.test.ts` はビルド済みの `dist/` を Bun で実行し、偽の `codex` で 1 往復を、偽の `codex` と `agy` で 2 人でのレビュー（1 人の失敗と再実行）と、agy に渡す MCP の許可ルール（偽の `agy` は渡された設定を見るだけなので、許可の効き目は本物の `agy` で確かめる）を通す。

手元のリポジトリをマーケットプレイスとして試すには:

```bash
claude plugin marketplace add /path/to/review-loop-plugin --scope local
```

```bash
claude plugin install review-loop@review-loop --scope local
```

`plugin.json` と `marketplace.json` の `version` を上げないと、インストール済みの環境には更新が届かない。

## ライセンス

[MIT](LICENSE)
