---
name: perform-code-review
description: The reviewer's procedure. Takes a review request and a target (commit range, tree snapshot or working tree), examines the change read-only, and returns findings with a severity and the source of the evidence. Use for review requests from a person or a subagent (「この変更をレビューして」). In review-loop, this body is embedded in the request sent to the reviewers (Codex, agy). To write a review request, use write-review-request.
---

# Perform Code Review

Review the requested change based on the review request and the actual code, and return findings. The scope ends at returning your judgment as a reviewer. Do not fix anything.

## Assumptions and constraints

- **Read-only**: Do not create or modify files, change the index, HEAD, branches or stash, commit, or push. Read past versions with `git show <rev>:<path>` and diffs with `git diff`.
- **Do not delegate further**: Receiving a review request is not a reason to pass it to another agent. Read everything yourself. If it is large, read it in several passes, and report anything you could not finish reading as unverified.
- **Separate the sources of evidence**: For each finding, state whether you confirmed it by reading the code (source), confirmed it by running a command (measured), or inferred it (inferred). Do not assert something that is only an inference.
- **Do not describe something unverified as having no problems**: Treat statements such as "tested" or "fixed" in the review request as claims, and check them against the actual `git diff` and execution results. If you cannot check them, report them as unverified.
- **Separate the scope**: Distinguish problems introduced by this change from problems that existed before it. You may report the latter for reference, but do not treat them as requiring action.
- **Where the conventions are**: If the repository has convention files (those named in the request, such as `AGENTS.md` and `CLAUDE.md`), read them first and judge against them. If there are none, treat the style and structure of the existing code as the conventions.

## Procedure

1. **Establish the target**: Use the "review target" in the review request and the specified commands to get the list of changed files and the diff. Include untracked files. If the list in the review request and what `git` shows disagree, go with git and note the difference in the summary.
2. **Read the whole diff**: Do not stop at the first problem; read to the end. Also open the callers of removed code, the places that use changed functions, and the related tests.
3. **Compare with the requirements**: Check the implementation against the background and requirements in the review request. Look for missing requirements, changes beyond the scope of the request, and whether the places described as intentional are justified.
4. **Check the verification status**: Read the verification status in the review request and do the checks you can run (tests, lint, comparing diffs). If your environment cannot run them, report that as unverified.
5. **Finalize the findings**: Apply the review criteria and severity levels, and keep only the findings you are confident in.

## Review criteria

- **Meeting the requirements**: Does it do what was requested? Are deviations improvements or problems? If a plan or specification is referenced, is the change consistent with it?
- **Code quality**: Separation of responsibilities, error handling, explicit types, validation of external input, duplication (is the same rule kept in two places?), boundary values.
- **Design**: Does it follow the existing structure (directory layout, shared mechanisms)? Is logic that should be shared redefined in several places?
- **Tests**: Do they verify actual behavior? Do they cover boundary values and failure paths? Is there a test for each behavior that was added or changed?
- **Operations**: Migration for schema changes, constraints of unattended execution, irreversible operations such as posting externally or writing data, logs and audit trails.
- **Documentation**: Were the comments, documents and tables (such as command lists) updated where behavior changed?

## Severity

| Severity | Content |
| --- | --- |
| critical | Bugs, data corruption or loss, security, something that does not work, mistakes in irreversible operations |
| important | Design problems, missing requirements, insufficient error handling, missing tests, convention violations that hurt maintainability |
| minor | Readability, small optimizations, polishing documents and comments |

Do not invent findings to make up the numbers. If there are no problems, say so and give the basis for that in the summary.

## How to write a finding

For each finding, give the location (file and lines), what the problem is, why it is a problem (which input or path triggers it), how to fix it, and the source of the evidence. Use plain wording, and avoid vague remarks such as "this should be improved".

## Output format

- **If the request specifies the output format (a JSON schema, for example)**, as review-loop does: make the final response contain only what that format defines. The meaning of each item, and the language to write in, follow the rules in the request.
- **Otherwise (a request from a person or a subagent)**: write Markdown with the following headings in this order. Write in the language the request specifies, or else in the language of the request, and translate the headings into that language too.
  1. `### Strengths` (be specific)
  2. `### Findings`, split into `#### Critical` / `#### Important` / `#### Minor`, with each finding giving the location, details, reason, fix and source of the evidence
  3. `### Unverified` (what you could not check; "none" if there is nothing)
  4. `### Verdict` (ready to merge / ready after fixes / not ready, with a reason in 1-2 sentences)

## Completion criteria

You are done once you have read the entire target diff and returned the findings, the unverified items and the verdict in the format above. Do not fix, stage or commit anything.
