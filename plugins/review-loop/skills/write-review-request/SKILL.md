---
name: write-review-request
description: Writes a review request that hands a change over to another LLM or session, based on the conversation and the git diff, and prints it in the chat (or writes it to a file with `--out <path>`). Use when asked to prepare review material or a review request (「レビュー依頼書を作って」), and for the first-round request in review-loop.
argument-hint: "[--out <path>] [--language <ja|en>] [extra instructions]"
---

# Write Review Request

Generate a review request that hands the implementation or fixes made in this session over to another LLM (the reviewer) that has no context. The reviewer has only the diff and the review request to go on, so the purpose of this skill is to put into words what cannot be learned just by reading the diff.

## Assumptions

The reviewer reads the target diff in the same repository. Do not assume that the reviewer uses a particular review-request skill or delegates further.
The labels DESCRIPTION / PLAN_OR_REQUIREMENTS / BASE_SHA / HEAD_SHA are kept for compatibility with existing templates, but do not force uncommitted changes into a SHA range.

## Workflow

### Step 1: Establish the review target by measuring it

Work out what was done from the session context (how the request came about, requirements, design decisions). Measure the actual changes with git, though, not from your memory of the session:

```bash
git status
git log --oneline -10
git diff --stat   # if there are uncommitted changes
git diff --name-status <BASE_SHA> <HEAD_SHA>   # files changed in the committed range
git ls-files --others --exclude-standard   # check for untracked files
```

- All of the work is committed → determine BASE_SHA (the commit just before the work started) and HEAD_SHA. If one session contains several pieces of work, start from the commit just before the work you are requesting a review for.
- Uncommitted changes remain → state clearly that this is a working tree review, and include the list of target files and one line with the command the reviewer should use to see the diff. Use `git diff HEAD` as the default command (the target files may be staged before the request is handed over; `git diff` shows nothing once they are staged, and newly added files only appear in a diff after they are staged).
- For a request that covers only staged changes, give `git diff --cached`. For untracked target files, list the actual paths and note that they do not appear in `git diff HEAD` until they are staged. Tell the reviewer to check the state as of the start of the review. Do not stage or commit in order to write the review request.
- When called from review-loop with `--out`, establish the target in the same way. The review-loop scripts fix the diff range with a snapshot and pass it to the reviewer, so it is enough to give `git diff HEAD` as a reference command, and staging is not needed.
- If your memory of the session and what git shows disagree (for example, an unexpected file has changed), go with git and note the difference in the review request.
- If you cannot find any implementation work in this session to write about, do not guess. Ask a single question: which change is the review request for?

### Step 2: Write the review request

Using the template below, write concisely what cannot be learned just by reading the diff. Keep the length in proportion to the size of the change, and do not pad it to fill lines.

```markdown
# Review request: <short title>

## Summary of the change (DESCRIPTION)

<What was built or changed, in 2-4 lines>

## Background and requirements (PLAN_OR_REQUIREMENTS)

<Why this change was made. The original request and the requirements to meet. If a plan or document was used, give its path in the repository>

## Review target (BASE_SHA / HEAD_SHA)

- State: <commit range / staged / working tree>
- BASE_SHA: <sha> / HEAD_SHA: <sha> (if uncommitted, say so and give the command for viewing the diff)
- Changed files: <list (as measured with git)>
- Untracked files: <paths of those included in the target, or "none">

## Intent and design decisions not visible in the diff

<The core of this review request. List only the points below that apply>
- Why this approach was taken (and any alternatives that were considered and dropped)
- Places that look redundant or unnatural but are intentional
- Constraints followed to stay consistent with existing code, operations or specifications

## Verification status

- Done: <tests run, and what was confirmed by measurement>
- Not verified: <what has not been checked>

## Points to look at closely

<Places you are unsure about, decisions you hesitated over, points you want discussed>
```

- If arguments other than `--out` and `--language` (extra instructions) are passed when the skill is run, reflect them in the relevant section, such as "Points to look at closely".
- In the verification status, do not mix what was confirmed by measurement or tests with what was not verified. Do not describe something unverified as having no problems. Do not force content into a section that has none; write "none" (but never omit "Not verified").
- Write the content in the language given by `--language` (`ja` is Japanese, `en` is English). Without it, use the language the user is speaking in this conversation. Write everything in that language, including the headings, but keep labels such as DESCRIPTION, paths and commands as they are.

### Step 3: Output it

- Without `--out <path>`: print the full review request in the chat as a code block (for copying). Do not create or save Markdown files or output directories.
- With `--out <path>`: write the review request to that path as a file, and print only the path and a 1-2 line summary of the change in the chat (do not repeat the full text). The path must be under `.tmp/` or in a directory that already exists. review-loop passes `.tmp/review-loop/<Run ID>/1.request.md`.

## Completion criteria and scope

- You are done once a review request containing the requirements, the target diff, the intent that cannot be read from the diff, and what has and has not been verified has been printed in the chat as a code block or written to the `--out` path.
- The scope of this skill is generating and outputting the review request. It does not include implementing, fixing, committing or reviewing. When checking facts for the review request, use only read-only commands such as `git show`.
- Include only background and intent from requests and decisions that actually occurred in this session. Do not make up plausible reasons to fill gaps.
