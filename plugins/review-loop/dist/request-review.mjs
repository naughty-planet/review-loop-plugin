// @bun
// src/commands/request-review.ts
import { access } from "fs/promises";
import { join as join6 } from "path";

// plugins/review-loop/skills/perform-code-review/SKILL.md
var SKILL_default = `---
name: perform-code-review
description: The reviewer's procedure. Takes a review request and a target (commit range, tree snapshot or working tree), examines the change read-only, and returns findings with a severity and the source of the evidence. Use for review requests from a person or a subagent (\u300C\u3053\u306E\u5909\u66F4\u3092\u30EC\u30D3\u30E5\u30FC\u3057\u3066\u300D). In review-loop, this body is embedded in the request sent to the reviewers (Codex, agy). To write a review request, use write-review-request.
---

# Perform Code Review

Review the requested change based on the review request and the actual code, and return findings. The scope ends at returning your judgment as a reviewer. Do not fix anything.

## Assumptions and constraints

- **Read-only**: Do not create or modify files, change the index, HEAD, branches or stash, commit, or push. Read past versions with \`git show <rev>:<path>\` and diffs with \`git diff\`.
- **Do not delegate further**: Receiving a review request is not a reason to pass it to another agent. Read everything yourself. If it is large, read it in several passes, and report anything you could not finish reading as unverified.
- **Separate the sources of evidence**: For each finding, state whether you confirmed it by reading the code (source), confirmed it by running a command (measured), or inferred it (inferred). Do not assert something that is only an inference.
- **Do not describe something unverified as having no problems**: Treat statements such as "tested" or "fixed" in the review request as claims, and check them against the actual \`git diff\` and execution results. If you cannot check them, report them as unverified.
- **Separate the scope**: Distinguish problems introduced by this change from problems that existed before it. You may report the latter for reference, but do not treat them as requiring action.
- **Where the conventions are**: If the repository has convention files (those named in the request, such as \`AGENTS.md\` and \`CLAUDE.md\`), read them first and judge against them. If there are none, treat the style and structure of the existing code as the conventions.

## Procedure

1. **Establish the target**: Use the "review target" in the review request and the specified commands to get the list of changed files and the diff. Include untracked files. If the list in the review request and what \`git\` shows disagree, go with git and note the difference in the summary.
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
  1. \`### Strengths\` (be specific)
  2. \`### Findings\`, split into \`#### Critical\` / \`#### Important\` / \`#### Minor\`, with each finding giving the location, details, reason, fix and source of the evidence
  3. \`### Unverified\` (what you could not check; "none" if there is nothing)
  4. \`### Verdict\` (ready to merge / ready after fixes / not ready, with a reason in 1-2 sentences)

## Completion criteria

You are done once you have read the entire target diff and returned the findings, the unverified items and the verdict in the format above. Do not fix, stage or commit anything.
`;
// src/assets/review-result.schema.json
var review_result_schema_default = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "review-loop reviewer result",
  type: "object",
  additionalProperties: false,
  required: ["verdict", "summary", "findings", "tests_run", "unverified"],
  properties: {
    verdict: { type: "string", enum: ["approve", "needs_attention"] },
    summary: { type: "string" },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "severity",
          "scope",
          "title",
          "file",
          "line_start",
          "line_end",
          "body",
          "recommendation",
          "evidence"
        ],
        properties: {
          severity: {
            type: "string",
            enum: ["critical", "important", "minor"]
          },
          scope: { type: "string", enum: ["change", "pre_existing"] },
          title: { type: "string" },
          file: { type: "string" },
          line_start: { type: "integer" },
          line_end: { type: "integer" },
          body: { type: "string" },
          recommendation: { type: "string" },
          evidence: {
            type: "string",
            enum: ["source", "measured", "inferred"]
          }
        }
      }
    },
    tests_run: { type: "array", items: { type: "string" } },
    unverified: { type: "array", items: { type: "string" } }
  }
};

// src/assets/reviewer-prompt.md
var reviewer_prompt_default = '# Code review request (review-loop Run {{RUN_ID}} / round {{ROUND}})\n\nYou are a reviewer examining changes to this repository. Follow the "Reviewer\'s procedure" below and report findings using its review criteria and severity levels. Write all text in your response (`summary`, `title`, `body`, `recommendation`, `tests_run`, `unverified`) in {{LANGUAGE}}, regardless of the language of this request, the review request or the code.\n\n## Constraints\n\n- Read-only. Do not create or modify files, change the index, HEAD or branches, commit, or delegate to other agents.\n- Check claims in the review request and the previous disposition table ("tests passed", "fixed") against the actual code and `git diff` before relying on them. Put what you cannot check in `unverified`.\n- If a test cannot be run (it needs to write in a read-only sandbox), do not run it, and say so in `unverified`.\n- The final response must follow the specified JSON schema. Do not include any text or Markdown outside the schema in the final response.\n\n## Project conventions and verification commands\n\n{{PROJECT}}\n\n## Review target\n\n{{SCOPE}}\n\n## Review request (background, intent and verification status, written by the implementer)\n\n{{REQUEST}}\n\n## Previous round\'s findings and the implementer\'s dispositions\n\n{{PREVIOUS}}\n\n## Output rules\n\n- `verdict`: `needs_attention` if there are findings that need action (critical / important, or minor ones that should be dealt with), otherwise `approve`.\n- `severity`: `critical` (bugs, data corruption, security, something that does not work, mistakes in irreversible operations), `important` (design, missing requirements, error handling, insufficient tests, convention violations that hurt maintainability), `minor` (readability, small optimizations, documentation).\n- `scope`: `change` for problems introduced by this change, `pre_existing` for problems that existed before it.\n- `file` is a path relative to the repository root, and `line_start` / `line_end` are line numbers in the current working tree (for a finding on deleted lines, use the line just before them; for a whole new file, use 0).\n- `evidence`: `source` (confirmed by reading the code), `measured` (measured by running a command), `inferred` (an inference; do not assert it as fact).\n- In `body`, write what the problem is, why it is a problem, and which input or path triggers it. In `recommendation`, write how to fix it (an empty string if there is nothing to write).\n- In `tests_run`, write the commands you ran and their results, and in `unverified`, what you could not check. Use empty arrays if there is nothing.\n- If there are no findings, make `findings` an empty array and give the basis for that in `summary`. Do not invent findings to make up the numbers.\n- Write the text in {{LANGUAGE}}. Keep the enum values above, paths and identifiers as they are.\n\n## Reviewer\'s procedure\n\nThe following is the body of the `perform-code-review` skill. For "Output format", the case of a request from review-loop applies: the final response follows the JSON schema above.\n\n{{REVIEWER_GUIDE}}\n';

// src/lib/config.ts
import { join } from "path";

// node_modules/valibot/dist/index.mjs
var store$4;
var DEFAULT_CONFIG = {
  lang: undefined,
  message: undefined,
  abortEarly: undefined,
  abortPipeEarly: undefined
};
function getGlobalConfig(config$1) {
  if (!config$1 && !store$4)
    return DEFAULT_CONFIG;
  return {
    lang: config$1?.lang ?? store$4?.lang,
    message: config$1?.message,
    abortEarly: config$1?.abortEarly ?? store$4?.abortEarly,
    abortPipeEarly: config$1?.abortPipeEarly ?? store$4?.abortPipeEarly
  };
}
var store$3;
function getGlobalMessage(lang) {
  return store$3?.get(lang);
}
var store$2;
function getSchemaMessage(lang) {
  return store$2?.get(lang);
}
var store$1;
function getSpecificMessage(reference, lang) {
  return store$1?.get(reference)?.get(lang);
}
function _stringify(input) {
  const type = typeof input;
  if (type === "string")
    return `"${input}"`;
  if (type === "number" || type === "bigint" || type === "boolean")
    return `${input}`;
  if (type === "object" || type === "function")
    return (input && Object.getPrototypeOf(input)?.constructor?.name) ?? "null";
  return type;
}
function _addIssue(context, label, dataset, config$1, other) {
  const input = other && "input" in other ? other.input : dataset.value;
  const expected = other?.expected ?? context.expects ?? null;
  const received = other?.received ?? /* @__PURE__ */ _stringify(input);
  const issue = {
    kind: context.kind,
    type: context.type,
    input,
    expected,
    received,
    message: `Invalid ${label}: ${expected ? `Expected ${expected} but r` : "R"}eceived ${received}`,
    requirement: context.requirement,
    path: other?.path,
    issues: other?.issues,
    lang: config$1.lang,
    abortEarly: config$1.abortEarly,
    abortPipeEarly: config$1.abortPipeEarly
  };
  const isSchema = context.kind === "schema";
  const message$1 = other?.message ?? context.message ?? /* @__PURE__ */ getSpecificMessage(context.reference, issue.lang) ?? (isSchema ? /* @__PURE__ */ getSchemaMessage(issue.lang) : null) ?? config$1.message ?? /* @__PURE__ */ getGlobalMessage(issue.lang);
  if (message$1 !== undefined)
    issue.message = typeof message$1 === "function" ? message$1(issue) : message$1;
  if (isSchema)
    dataset.typed = false;
  if (dataset.issues)
    dataset.issues.push(issue);
  else
    dataset.issues = [issue];
}
function _isValidObjectKey(object$1, key) {
  return Object.prototype.hasOwnProperty.call(object$1, key) && key !== "__proto__" && key !== "prototype" && key !== "constructor";
}
function _joinExpects(values$1, separator) {
  const list = [...new Set(values$1)];
  if (list.length > 1)
    return `(${list.join(` ${separator} `)})`;
  return list[0] ?? "never";
}
function _standardSchema(schema) {
  schema["~standard"] = {
    version: 1,
    vendor: "valibot",
    validate: (value$1) => schema["~run"]({ value: value$1 }, /* @__PURE__ */ getGlobalConfig())
  };
  return schema;
}
function getDotPath(issue) {
  if (issue.path) {
    let key = "";
    for (const item of issue.path)
      if (typeof item.key === "string" || typeof item.key === "number")
        if (key)
          key += `.${item.key}`;
        else
          key += item.key;
      else
        return null;
    return key;
  }
  return null;
}
var ISO_TIMESTAMP_REGEX = /^\d{4}-(?:0[1-9]|1[0-2])-(?:[12]\d|0[1-9]|3[01])[T ](?:0\d|1\d|2[0-3])(?::[0-5]\d){2}(?:\.\d{1,9})?(?:Z| ?[+-](?:0\d|1\d|2[0-3])(?::?[0-5]\d)?)$/u;
function check(requirement, message$1) {
  return {
    kind: "validation",
    type: "check",
    reference: check,
    async: false,
    expects: null,
    requirement,
    message: message$1,
    "~run"(dataset, config$1) {
      if (dataset.typed && !this.requirement(dataset.value))
        _addIssue(this, "input", dataset, config$1);
      return dataset;
    }
  };
}
function integer(message$1) {
  return {
    kind: "validation",
    type: "integer",
    reference: integer,
    async: false,
    expects: null,
    requirement: Number.isInteger,
    message: message$1,
    "~run"(dataset, config$1) {
      if (dataset.typed && !this.requirement(dataset.value))
        _addIssue(this, "integer", dataset, config$1);
      return dataset;
    }
  };
}
function isoTimestamp(message$1) {
  return {
    kind: "validation",
    type: "iso_timestamp",
    reference: isoTimestamp,
    async: false,
    expects: null,
    requirement: ISO_TIMESTAMP_REGEX,
    message: message$1,
    "~run"(dataset, config$1) {
      if (dataset.typed && !this.requirement.test(dataset.value))
        _addIssue(this, "timestamp", dataset, config$1);
      return dataset;
    }
  };
}
function minLength(requirement, message$1) {
  return {
    kind: "validation",
    type: "min_length",
    reference: minLength,
    async: false,
    expects: `>=${requirement}`,
    requirement,
    message: message$1,
    "~run"(dataset, config$1) {
      if (dataset.typed && dataset.value.length < this.requirement)
        _addIssue(this, "length", dataset, config$1, { received: `${dataset.value.length}` });
      return dataset;
    }
  };
}
function minValue(requirement, message$1) {
  return {
    kind: "validation",
    type: "min_value",
    reference: minValue,
    async: false,
    expects: `>=${requirement instanceof Date ? requirement.toJSON() : /* @__PURE__ */ _stringify(requirement)}`,
    requirement,
    message: message$1,
    "~run"(dataset, config$1) {
      if (dataset.typed && !(dataset.value >= this.requirement))
        _addIssue(this, "value", dataset, config$1, { received: dataset.value instanceof Date ? dataset.value.toJSON() : /* @__PURE__ */ _stringify(dataset.value) });
      return dataset;
    }
  };
}
function regex(requirement, message$1) {
  return {
    kind: "validation",
    type: "regex",
    reference: regex,
    async: false,
    expects: `${requirement}`,
    requirement,
    message: message$1,
    "~run"(dataset, config$1) {
      if (dataset.typed && !this.requirement.test(dataset.value))
        _addIssue(this, "format", dataset, config$1);
      return dataset;
    }
  };
}
function transform(operation) {
  return {
    kind: "transformation",
    type: "transform",
    reference: transform,
    async: false,
    operation,
    "~run"(dataset) {
      dataset.value = this.operation(dataset.value);
      return dataset;
    }
  };
}
function getFallback(schema, dataset, config$1) {
  return typeof schema.fallback === "function" ? schema.fallback(dataset, config$1) : schema.fallback;
}
function getDefault(schema, dataset, config$1) {
  return typeof schema.default === "function" ? schema.default(dataset, config$1) : schema.default;
}
function array(item, message$1) {
  return _standardSchema({
    kind: "schema",
    type: "array",
    reference: array,
    expects: "Array",
    async: false,
    item,
    message: message$1,
    "~run"(dataset, config$1) {
      const input = dataset.value;
      if (Array.isArray(input)) {
        dataset.typed = true;
        dataset.value = [];
        for (let key = 0;key < input.length; key++) {
          const value$1 = input[key];
          const itemDataset = this.item["~run"]({ value: value$1 }, config$1);
          if (itemDataset.issues) {
            const pathItem = {
              type: "array",
              origin: "value",
              input,
              key,
              value: value$1
            };
            for (const issue of itemDataset.issues) {
              if (issue.path)
                issue.path.unshift(pathItem);
              else
                issue.path = [pathItem];
              dataset.issues?.push(issue);
            }
            if (!dataset.issues)
              dataset.issues = itemDataset.issues;
            if (config$1.abortEarly) {
              dataset.typed = false;
              break;
            }
          }
          if (!itemDataset.typed)
            dataset.typed = false;
          dataset.value.push(itemDataset.value);
        }
      } else
        _addIssue(this, "type", dataset, config$1);
      return dataset;
    }
  });
}
function boolean(message$1) {
  return _standardSchema({
    kind: "schema",
    type: "boolean",
    reference: boolean,
    expects: "boolean",
    async: false,
    message: message$1,
    "~run"(dataset, config$1) {
      if (typeof dataset.value === "boolean")
        dataset.typed = true;
      else
        _addIssue(this, "type", dataset, config$1);
      return dataset;
    }
  });
}
function looseObject(entries$1, message$1) {
  return _standardSchema({
    kind: "schema",
    type: "loose_object",
    reference: looseObject,
    expects: "Object",
    async: false,
    entries: entries$1,
    message: message$1,
    "~run"(dataset, config$1) {
      const input = dataset.value;
      if (input && typeof input === "object") {
        dataset.typed = true;
        dataset.value = {};
        for (const key in this.entries) {
          const valueSchema = this.entries[key];
          if (key in input || (valueSchema.type === "exact_optional" || valueSchema.type === "optional" || valueSchema.type === "nullish") && valueSchema.default !== undefined) {
            const value$1 = key in input ? input[key] : /* @__PURE__ */ getDefault(valueSchema);
            const valueDataset = valueSchema["~run"]({ value: value$1 }, config$1);
            if (valueDataset.issues) {
              const pathItem = {
                type: "object",
                origin: "value",
                input,
                key,
                value: value$1
              };
              for (const issue of valueDataset.issues) {
                if (issue.path)
                  issue.path.unshift(pathItem);
                else
                  issue.path = [pathItem];
                dataset.issues?.push(issue);
              }
              if (!dataset.issues)
                dataset.issues = valueDataset.issues;
              if (config$1.abortEarly) {
                dataset.typed = false;
                break;
              }
            }
            if (!valueDataset.typed)
              dataset.typed = false;
            dataset.value[key] = valueDataset.value;
          } else if (valueSchema.fallback !== undefined)
            dataset.value[key] = /* @__PURE__ */ getFallback(valueSchema);
          else if (valueSchema.type !== "exact_optional" && valueSchema.type !== "optional" && valueSchema.type !== "nullish") {
            _addIssue(this, "key", dataset, config$1, {
              input: undefined,
              expected: `"${key}"`,
              path: [{
                type: "object",
                origin: "key",
                input,
                key,
                value: input[key]
              }]
            });
            if (config$1.abortEarly)
              break;
          }
        }
        if (!dataset.issues || !config$1.abortEarly) {
          for (const key in input)
            if (/* @__PURE__ */ _isValidObjectKey(input, key) && !Object.prototype.hasOwnProperty.call(this.entries, key))
              dataset.value[key] = input[key];
        }
      } else
        _addIssue(this, "type", dataset, config$1);
      return dataset;
    }
  });
}
function nullable(wrapped, default_) {
  return _standardSchema({
    kind: "schema",
    type: "nullable",
    reference: nullable,
    expects: `(${wrapped.expects} | null)`,
    async: false,
    wrapped,
    default: default_,
    "~run"(dataset, config$1) {
      if (dataset.value === null) {
        if (this.default !== undefined)
          dataset.value = /* @__PURE__ */ getDefault(this, dataset, config$1);
        if (dataset.value === null) {
          dataset.typed = true;
          return dataset;
        }
      }
      return this.wrapped["~run"](dataset, config$1);
    }
  });
}
function number(message$1) {
  return _standardSchema({
    kind: "schema",
    type: "number",
    reference: number,
    expects: "number",
    async: false,
    message: message$1,
    "~run"(dataset, config$1) {
      if (typeof dataset.value === "number" && !isNaN(dataset.value))
        dataset.typed = true;
      else
        _addIssue(this, "type", dataset, config$1);
      return dataset;
    }
  });
}
function object(entries$1, message$1) {
  return _standardSchema({
    kind: "schema",
    type: "object",
    reference: object,
    expects: "Object",
    async: false,
    entries: entries$1,
    message: message$1,
    "~run"(dataset, config$1) {
      const input = dataset.value;
      if (input && typeof input === "object") {
        dataset.typed = true;
        dataset.value = {};
        for (const key in this.entries) {
          const valueSchema = this.entries[key];
          if (key in input || (valueSchema.type === "exact_optional" || valueSchema.type === "optional" || valueSchema.type === "nullish") && valueSchema.default !== undefined) {
            const value$1 = key in input ? input[key] : /* @__PURE__ */ getDefault(valueSchema);
            const valueDataset = valueSchema["~run"]({ value: value$1 }, config$1);
            if (valueDataset.issues) {
              const pathItem = {
                type: "object",
                origin: "value",
                input,
                key,
                value: value$1
              };
              for (const issue of valueDataset.issues) {
                if (issue.path)
                  issue.path.unshift(pathItem);
                else
                  issue.path = [pathItem];
                dataset.issues?.push(issue);
              }
              if (!dataset.issues)
                dataset.issues = valueDataset.issues;
              if (config$1.abortEarly) {
                dataset.typed = false;
                break;
              }
            }
            if (!valueDataset.typed)
              dataset.typed = false;
            dataset.value[key] = valueDataset.value;
          } else if (valueSchema.fallback !== undefined)
            dataset.value[key] = /* @__PURE__ */ getFallback(valueSchema);
          else if (valueSchema.type !== "exact_optional" && valueSchema.type !== "optional" && valueSchema.type !== "nullish") {
            _addIssue(this, "key", dataset, config$1, {
              input: undefined,
              expected: `"${key}"`,
              path: [{
                type: "object",
                origin: "key",
                input,
                key,
                value: input[key]
              }]
            });
            if (config$1.abortEarly)
              break;
          }
        }
      } else
        _addIssue(this, "type", dataset, config$1);
      return dataset;
    }
  });
}
function optional(wrapped, default_) {
  return _standardSchema({
    kind: "schema",
    type: "optional",
    reference: optional,
    expects: `(${wrapped.expects} | undefined)`,
    async: false,
    wrapped,
    default: default_,
    "~run"(dataset, config$1) {
      if (dataset.value === undefined) {
        if (this.default !== undefined)
          dataset.value = /* @__PURE__ */ getDefault(this, dataset, config$1);
        if (dataset.value === undefined) {
          dataset.typed = true;
          return dataset;
        }
      }
      return this.wrapped["~run"](dataset, config$1);
    }
  });
}
function picklist(options, message$1) {
  return _standardSchema({
    kind: "schema",
    type: "picklist",
    reference: picklist,
    expects: /* @__PURE__ */ _joinExpects(options.map(_stringify), "|"),
    async: false,
    options,
    message: message$1,
    "~run"(dataset, config$1) {
      if (this.options.includes(dataset.value))
        dataset.typed = true;
      else
        _addIssue(this, "type", dataset, config$1);
      return dataset;
    }
  });
}
function record(key, value$1, message$1) {
  return _standardSchema({
    kind: "schema",
    type: "record",
    reference: record,
    expects: "Object",
    async: false,
    key,
    value: value$1,
    message: message$1,
    "~run"(dataset, config$1) {
      const input = dataset.value;
      if (input && typeof input === "object") {
        dataset.typed = true;
        dataset.value = {};
        for (const entryKey in input)
          if (/* @__PURE__ */ _isValidObjectKey(input, entryKey)) {
            const entryValue = input[entryKey];
            const keyDataset = this.key["~run"]({ value: entryKey }, config$1);
            if (keyDataset.issues) {
              const pathItem = {
                type: "object",
                origin: "key",
                input,
                key: entryKey,
                value: entryValue
              };
              for (const issue of keyDataset.issues) {
                issue.path = [pathItem];
                dataset.issues?.push(issue);
              }
              if (!dataset.issues)
                dataset.issues = keyDataset.issues;
              if (config$1.abortEarly) {
                dataset.typed = false;
                break;
              }
            }
            const valueDataset = this.value["~run"]({ value: entryValue }, config$1);
            if (valueDataset.issues) {
              const pathItem = {
                type: "object",
                origin: "value",
                input,
                key: entryKey,
                value: entryValue
              };
              for (const issue of valueDataset.issues) {
                if (issue.path)
                  issue.path.unshift(pathItem);
                else
                  issue.path = [pathItem];
                dataset.issues?.push(issue);
              }
              if (!dataset.issues)
                dataset.issues = valueDataset.issues;
              if (config$1.abortEarly) {
                dataset.typed = false;
                break;
              }
            }
            if (!keyDataset.typed || !valueDataset.typed)
              dataset.typed = false;
            if (keyDataset.typed)
              dataset.value[keyDataset.value] = valueDataset.value;
          }
      } else
        _addIssue(this, "type", dataset, config$1);
      return dataset;
    }
  });
}
function strictObject(entries$1, message$1) {
  return _standardSchema({
    kind: "schema",
    type: "strict_object",
    reference: strictObject,
    expects: "Object",
    async: false,
    entries: entries$1,
    message: message$1,
    "~run"(dataset, config$1) {
      const input = dataset.value;
      if (input && typeof input === "object") {
        dataset.typed = true;
        dataset.value = {};
        for (const key in this.entries) {
          const valueSchema = this.entries[key];
          if (key in input || (valueSchema.type === "exact_optional" || valueSchema.type === "optional" || valueSchema.type === "nullish") && valueSchema.default !== undefined) {
            const value$1 = key in input ? input[key] : /* @__PURE__ */ getDefault(valueSchema);
            const valueDataset = valueSchema["~run"]({ value: value$1 }, config$1);
            if (valueDataset.issues) {
              const pathItem = {
                type: "object",
                origin: "value",
                input,
                key,
                value: value$1
              };
              for (const issue of valueDataset.issues) {
                if (issue.path)
                  issue.path.unshift(pathItem);
                else
                  issue.path = [pathItem];
                dataset.issues?.push(issue);
              }
              if (!dataset.issues)
                dataset.issues = valueDataset.issues;
              if (config$1.abortEarly) {
                dataset.typed = false;
                break;
              }
            }
            if (!valueDataset.typed)
              dataset.typed = false;
            dataset.value[key] = valueDataset.value;
          } else if (valueSchema.fallback !== undefined)
            dataset.value[key] = /* @__PURE__ */ getFallback(valueSchema);
          else if (valueSchema.type !== "exact_optional" && valueSchema.type !== "optional" && valueSchema.type !== "nullish") {
            _addIssue(this, "key", dataset, config$1, {
              input: undefined,
              expected: `"${key}"`,
              path: [{
                type: "object",
                origin: "key",
                input,
                key,
                value: input[key]
              }]
            });
            if (config$1.abortEarly)
              break;
          }
        }
        if (!dataset.issues || !config$1.abortEarly) {
          for (const key in input)
            if (!Object.prototype.hasOwnProperty.call(this.entries, key)) {
              _addIssue(this, "key", dataset, config$1, {
                input: key,
                expected: "never",
                path: [{
                  type: "object",
                  origin: "key",
                  input,
                  key,
                  value: input[key]
                }]
              });
              break;
            }
        }
      } else
        _addIssue(this, "type", dataset, config$1);
      return dataset;
    }
  });
}
function string(message$1) {
  return _standardSchema({
    kind: "schema",
    type: "string",
    reference: string,
    expects: "string",
    async: false,
    message: message$1,
    "~run"(dataset, config$1) {
      if (typeof dataset.value === "string")
        dataset.typed = true;
      else
        _addIssue(this, "type", dataset, config$1);
      return dataset;
    }
  });
}
function unknown() {
  return _standardSchema({
    kind: "schema",
    type: "unknown",
    reference: unknown,
    expects: "unknown",
    async: false,
    "~run"(dataset) {
      dataset.typed = true;
      return dataset;
    }
  });
}
function omit(schema, keys) {
  const entries$1 = { ...schema.entries };
  for (const key of keys)
    delete entries$1[key];
  return _standardSchema({
    ...schema,
    entries: entries$1
  });
}
function partial(schema, keys) {
  const entries$1 = {};
  for (const key in schema.entries)
    entries$1[key] = !keys || keys.includes(key) ? /* @__PURE__ */ optional(schema.entries[key]) : schema.entries[key];
  return _standardSchema({
    ...schema,
    entries: entries$1
  });
}
function pipe(...pipe$1) {
  return _standardSchema({
    ...pipe$1[0],
    pipe: pipe$1,
    "~run"(dataset, config$1) {
      for (const item of pipe$1)
        if (item.kind !== "metadata") {
          if (dataset.issues && (item.kind === "schema" || item.kind === "transformation")) {
            dataset.typed = false;
            break;
          }
          if (!dataset.issues || !config$1.abortEarly && !config$1.abortPipeEarly)
            dataset = item["~run"](dataset, config$1);
        }
      return dataset;
    }
  });
}
function safeParse(schema, input, config$1) {
  const dataset = schema["~run"]({ value: input }, /* @__PURE__ */ getGlobalConfig(config$1));
  return {
    typed: dataset.typed,
    success: !dataset.issues,
    output: dataset.value,
    issues: dataset.issues
  };
}

// src/lib/fs.ts
var isNotFoundError = (error) => error instanceof Error && ("code" in error) && error.code === "ENOENT";
var readTextIfExists = async (path) => {
  try {
    return await Bun.file(path).text();
  } catch (error) {
    if (isNotFoundError(error))
      return null;
    throw error;
  }
};
var writeText = async (path, text) => {
  await Bun.write(path, text);
};
var writeJson = (path, data) => writeText(path, `${JSON.stringify(data, null, "\t")}
`);

// src/lib/i18n.ts
var LANGUAGES = ["ja", "en"];
var DEFAULT_LANGUAGE = "ja";
var current = DEFAULT_LANGUAGE;
var setLanguage = (language) => {
  current = language;
};
var isLanguage = (value) => LANGUAGES.includes(value);
var t = (ja, en) => current === "en" ? en : ja;
var localizedRecord = (ja, en) => {
  const record = {};
  for (const key of Object.keys(ja)) {
    Object.defineProperty(record, key, {
      enumerable: true,
      get: () => t(ja[key], en[key])
    });
  }
  return record;
};

// src/lib/util.ts
import { dirname } from "path";
var errorMessage = (error) => error instanceof Error ? error.message : String(error);
var formatIssues = (issues) => issues.map((issue) => {
  const path = getDotPath(issue);
  return path ? `${path}: ${issue.message}` : issue.message;
}).join("; ");
var parseJsonWith = (schema, text, label) => {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(t(`${label} \u3092 JSON \u3068\u3057\u3066\u8AAD\u3081\u307E\u305B\u3093: ${errorMessage(error)}`, `Cannot read ${label} as JSON: ${errorMessage(error)}`));
  }
  const result = safeParse(schema, data);
  if (!result.success) {
    throw new Error(t(`${label} \u306E\u5F62\u5F0F\u304C\u4E0D\u6B63\u3067\u3059: ${formatIssues(result.issues)}`, `${label} is invalid: ${formatIssues(result.issues)}`));
  }
  return result.output;
};
var scriptCommand = (name) => {
  const entry = process.argv[1];
  const distDir = entry?.endsWith(".mjs") === true ? dirname(entry) : "${CLAUDE_PLUGIN_ROOT}/dist";
  const path = `${distDir}/${name}.mjs`;
  return /^[\w@%+=:,./-]+$/.test(path) ? `bun ${path}` : `bun '${path.replaceAll("'", "'\\''")}'`;
};
var parseFlags = (args, spec) => {
  const values = new Map;
  const switches = new Set;
  for (let index = 0;index < args.length; index += 1) {
    const flag = args[index];
    if (flag === undefined)
      break;
    if (spec.switchFlags?.includes(flag)) {
      if (switches.has(flag))
        throw new Error(spec.usage);
      switches.add(flag);
      continue;
    }
    if (!spec.valueFlags.includes(flag)) {
      throw new Error(t(`${spec.usage}
\u4E0D\u660E\u306A\u5F15\u6570: ${flag}`, `${spec.usage}
Unknown argument: ${flag}`));
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--") || values.has(flag)) {
      throw new Error(spec.usage);
    }
    values.set(flag, value);
    index += 1;
  }
  return { values, switches };
};
var parsePositiveInteger = (value, label) => {
  if (value === undefined)
    return;
  if (!/^\d+$/.test(value) || Number(value) < 1) {
    throw new Error(t(`${label} \u306F 1 \u4EE5\u4E0A\u306E\u6574\u6570\u3067\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044: ${value}`, `${label} must be an integer of 1 or more: ${value}`));
  }
  return Number(value);
};
var parseBooleanValue = (value, label) => {
  if (value === undefined)
    return;
  if (value === "true")
    return true;
  if (value === "false")
    return false;
  throw new Error(t(`${label} \u306F true \u304B false \u3067\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044: ${value}`, `${label} must be true or false: ${value}`));
};

// src/lib/config.ts
var PROJECT_CONFIG_PATH = ".claude/review-loop.json";
var REVIEWER_IDS = ["codex", "agy"];
var REASONING_EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh"
];
var AGY_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
var LANGUAGE_LABELS = localizedRecord({ ja: "\u65E5\u672C\u8A9E", en: "\u82F1\u8A9E\uFF08English\uFF09" }, { ja: "Japanese", en: "English" });
var DEFAULT_CONVENTION_FILES = [
  "AGENTS.md",
  "CLAUDE.md",
  ".claude/CLAUDE.md"
];
var RepoRelativePathSchema = pipe(string(), minLength(1), check((path) => !path.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(path) && !path.split(/[\\/]/).includes(".."), () => t("\u30EA\u30DD\u30B8\u30C8\u30EA\u30EB\u30FC\u30C8\u304B\u3089\u306E\u76F8\u5BFE\u30D1\u30B9\u3067\u3001.. \u3092\u542B\u307E\u306A\u3044\u5F62\u306B\u3057\u3066\u304F\u3060\u3055\u3044", "must be a path relative to the repository root, without ..")));
var NonEmptyStringSchema = pipe(string(), minLength(1));
var AgyReadPathSchema = pipe(string(), check((path) => path === "~" || path.startsWith("~/") || path.startsWith("/"), () => t("\u7D76\u5BFE\u30D1\u30B9\u304B ~/ \u3067\u59CB\u307E\u308B\u30D1\u30B9\u306B\u3057\u3066\u304F\u3060\u3055\u3044", "must be an absolute path or start with ~/")), check((path) => !/[*()]/.test(path), () => t("* \u3068\u62EC\u5F27\u306F\u4F7F\u3048\u307E\u305B\u3093\uFF08agy \u306E\u8A31\u53EF\u30EB\u30FC\u30EB\u306B 1 \u3064\u306E\u5834\u6240\u3068\u3057\u3066\u6E21\u3057\u307E\u3059\uFF09", "* and parentheses are not allowed (the path is passed to an agy permission rule as a single location)")));
var AgyLinkPathSchema = pipe(RepoRelativePathSchema, check((path) => path.split(/[\\/]/)[0] !== ".git", () => t(".git \u306E\u4E2D\u306F\u6307\u5B9A\u3067\u304D\u307E\u305B\u3093", "paths inside .git are not allowed")));
var AGY_ALLOW_RULE_PATTERN = /^mcp\([^\s/()*,]+\/(?:\*|[^\s()*,]+)\)$/;
var AgyAllowRuleSchema = pipe(string(), regex(AGY_ALLOW_RULE_PATTERN, () => t("mcp(\u30B5\u30FC\u30D0\u30FC/\u30C4\u30FC\u30EB) \u304B mcp(\u30B5\u30FC\u30D0\u30FC/*) \u306E\u5F62\u306B\u3057\u3066\u304F\u3060\u3055\u3044\uFF08mcp(*) \u3068\u3001command\u30FBread_url \u306A\u3069 mcp \u4EE5\u5916\u306E\u64CD\u4F5C\u306F\u6307\u5B9A\u3067\u304D\u307E\u305B\u3093\uFF09", "must be mcp(server/tool) or mcp(server/*) (mcp(*) and non-MCP actions such as command and read_url are not allowed)")));
var CodexConfigSchema = strictObject({
  model: nullable(NonEmptyStringSchema),
  reasoningEffort: nullable(picklist(REASONING_EFFORTS))
});
var AgyConfigSchema = strictObject({
  model: nullable(NonEmptyStringSchema),
  effort: nullable(picklist(AGY_EFFORTS)),
  readPaths: array(AgyReadPathSchema),
  linkPaths: array(AgyLinkPathSchema),
  allowRules: array(AgyAllowRuleSchema)
});
var ReviewersSchema = pipe(array(picklist(REVIEWER_IDS)), minLength(1, () => t("\u30EC\u30D3\u30E5\u30A2\u30FC\u3092 1 \u3064\u4EE5\u4E0A\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044", "specify at least one reviewer")), check((ids) => new Set(ids).size === ids.length, () => t("\u540C\u3058\u30EC\u30D3\u30E5\u30A2\u30FC\u304C\u91CD\u8907\u3057\u3066\u3044\u307E\u3059", "the same reviewer is listed more than once")));
var ReviewLoopConfigSchema = object({
  reviewers: ReviewersSchema,
  codex: CodexConfigSchema,
  agy: AgyConfigSchema,
  language: picklist(LANGUAGES),
  maxRounds: pipe(number(), integer(), minValue(1)),
  autoCommit: boolean(),
  timeoutMinutes: pipe(number(), integer(), minValue(1)),
  conventionFiles: nullable(array(RepoRelativePathSchema)),
  outOfScopeFile: RepoRelativePathSchema,
  lintCommand: nullable(NonEmptyStringSchema),
  testCommand: nullable(NonEmptyStringSchema),
  checkPushAfterCommit: boolean()
});
var DEFAULT_CONFIG2 = {
  reviewers: ["codex"],
  codex: { model: null, reasoningEffort: null },
  agy: { model: null, effort: null, readPaths: [], linkPaths: [], allowRules: [] },
  language: DEFAULT_LANGUAGE,
  maxRounds: 5,
  autoCommit: false,
  timeoutMinutes: 30,
  conventionFiles: null,
  outOfScopeFile: "docs/out-of-scope-todo.md",
  lintCommand: null,
  testCommand: null,
  checkPushAfterCommit: false
};
var ProjectConfigFileSchema = strictObject({
  $schema: optional(string()),
  model: optional(CodexConfigSchema.entries.model),
  reasoningEffort: optional(CodexConfigSchema.entries.reasoningEffort),
  reviewers: optional(ReviewersSchema),
  codex: optional(partial(CodexConfigSchema)),
  agy: optional(partial(AgyConfigSchema)),
  ...partial(omit(ReviewLoopConfigSchema, ["reviewers", "codex", "agy"])).entries
});
var definedEntries = (value) => Object.fromEntries(Object.entries(value ?? {}).filter(([, item]) => item !== undefined));
var applyConfigOverrides = (fileConfig, overrides) => {
  const parsedFile = safeParse(ProjectConfigFileSchema, fileConfig);
  if (!parsedFile.success || Array.isArray(fileConfig)) {
    throw new Error(t(`${PROJECT_CONFIG_PATH} \u306E\u5F62\u5F0F\u304C\u4E0D\u6B63\u3067\u3059: ${parsedFile.success ? "JSON \u306E\u30AA\u30D6\u30B8\u30A7\u30AF\u30C8\u306B\u3057\u3066\u304F\u3060\u3055\u3044" : formatIssues(parsedFile.issues)}`, `${PROJECT_CONFIG_PATH} is invalid: ${parsedFile.success ? "it must be a JSON object" : formatIssues(parsedFile.issues)}`));
  }
  const {
    $schema: _,
    model,
    reasoningEffort,
    codex: fileCodex,
    agy: fileAgy,
    ...fromFile
  } = parsedFile.output;
  if (model !== undefined && fileCodex?.model !== undefined || reasoningEffort !== undefined && fileCodex?.reasoningEffort !== undefined) {
    throw new Error(t(`${PROJECT_CONFIG_PATH} \u306E\u5F62\u5F0F\u304C\u4E0D\u6B63\u3067\u3059: \u30C8\u30C3\u30D7\u30EC\u30D9\u30EB\u306E model / reasoningEffort \u306F codex.model / codex.reasoningEffort \u306E\u53E4\u3044\u66F8\u304D\u65B9\u3067\u3059\u3002\u3069\u3061\u3089\u304B\u4E00\u65B9\u306B\u3057\u3066\u304F\u3060\u3055\u3044`, `${PROJECT_CONFIG_PATH} is invalid: top-level model / reasoningEffort are the old notation for codex.model / codex.reasoningEffort. Use only one of them`));
  }
  const { codex: overrideCodex, agy: overrideAgy, ...rest } = overrides;
  const result = safeParse(ReviewLoopConfigSchema, {
    ...DEFAULT_CONFIG2,
    ...fromFile,
    ...definedEntries(rest),
    codex: {
      ...DEFAULT_CONFIG2.codex,
      ...definedEntries({ model, reasoningEffort }),
      ...definedEntries(fileCodex),
      ...definedEntries(overrideCodex)
    },
    agy: {
      ...DEFAULT_CONFIG2.agy,
      ...definedEntries(fileAgy),
      ...definedEntries(overrideAgy)
    }
  });
  if (!result.success) {
    throw new Error(t(`review-loop \u306E\u8A2D\u5B9A\u304C\u4E0D\u6B63\u3067\u3059: ${formatIssues(result.issues)}`, `The review-loop configuration is invalid: ${formatIssues(result.issues)}`));
  }
  return result.output;
};
var isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var migrateStoredConfig = (raw) => {
  if (!isRecord(raw))
    return raw;
  const record = { language: DEFAULT_CONFIG2.language, ...raw };
  if ("reviewers" in record || "codex" in record) {
    return isRecord(record.agy) ? { ...record, agy: { ...DEFAULT_CONFIG2.agy, ...record.agy } } : record;
  }
  const { model = null, reasoningEffort = null, ...rest } = record;
  return {
    ...rest,
    reviewers: DEFAULT_CONFIG2.reviewers,
    codex: { model, reasoningEffort },
    agy: DEFAULT_CONFIG2.agy
  };
};
var loadConfig = async (repoRoot, overrides = {}) => {
  const text = await readTextIfExists(join(repoRoot, PROJECT_CONFIG_PATH));
  let data = {};
  if (text !== null) {
    try {
      data = JSON.parse(text);
    } catch (error) {
      throw new Error(t(`${PROJECT_CONFIG_PATH} \u3092 JSON \u3068\u3057\u3066\u8AAD\u3081\u307E\u305B\u3093: ${errorMessage(error)}`, `Cannot read ${PROJECT_CONFIG_PATH} as JSON: ${errorMessage(error)}`));
    }
  }
  return applyConfigOverrides(data, overrides);
};
var resolveConventionFiles = async (config, exists) => {
  if (config.conventionFiles !== null)
    return [...config.conventionFiles];
  const found = [];
  for (const path of DEFAULT_CONVENTION_FILES) {
    if (await exists(path))
      found.push(path);
  }
  return found;
};
var REVIEWER_LABELS = {
  codex: "Codex",
  agy: "agy"
};
var reviewerSettings = (config, id) => id === "codex" ? { model: config.codex.model, effort: config.codex.reasoningEffort } : { model: config.agy.model, effort: config.agy.effort };
var describeReviewerConfig = (config, id) => {
  const { model, effort } = reviewerSettings(config, id);
  return t(`${REVIEWER_LABELS[id]}\uFF08\u30E2\u30C7\u30EB ${model ?? "\u65E2\u5B9A"} / effort ${effort ?? "\u65E2\u5B9A"}\uFF09`, `${REVIEWER_LABELS[id]} (model ${model ?? "default"} / effort ${effort ?? "default"})`);
};
var describeConfig = (config) => [
  t(`- \u30EC\u30D3\u30E5\u30A2\u30FC: ${config.reviewers.map((id) => describeReviewerConfig(config, id)).join("\u3001")}`, `- Reviewers: ${config.reviewers.map((id) => describeReviewerConfig(config, id)).join(", ")}`),
  ...config.reviewers.includes("agy") && (config.agy.readPaths.length > 0 || config.agy.linkPaths.length > 0) ? [
    t(`- agy \u306E\u30B5\u30F3\u30C9\u30DC\u30C3\u30AF\u30B9\u306B\u898B\u305B\u308B\u5834\u6240: \u8AAD\u307F\u53D6\u308A ${config.agy.readPaths.join(", ") || "\u306A\u3057"} / \u8907\u88FD ${config.agy.linkPaths.join(", ") || "\u306A\u3057"}`, `- Locations exposed to agy's sandbox: read ${config.agy.readPaths.join(", ") || "none"} / duplicate ${config.agy.linkPaths.join(", ") || "none"}`)
  ] : [],
  ...config.reviewers.includes("agy") && config.agy.allowRules.length > 0 ? [t(`- agy \u306B\u6E21\u3059\u8A31\u53EF\u30EB\u30FC\u30EB: ${config.agy.allowRules.join(", ")}`, `- Permission rules passed to agy: ${config.agy.allowRules.join(", ")}`)] : [],
  t(`- \u8A2D\u5B9A: \u6700\u5927 ${config.maxRounds} \u30E9\u30A6\u30F3\u30C9 / autoCommit ${config.autoCommit} / \u6253\u3061\u5207\u308A ${config.timeoutMinutes} \u5206`, `- Settings: up to ${config.maxRounds} rounds / autoCommit ${config.autoCommit} / timeout ${config.timeoutMinutes} min`),
  t(`- \u8A00\u8A9E: ${LANGUAGE_LABELS[config.language]}\uFF08\u4F9D\u983C\u66F8\u30FB\u6240\u898B\u30FB\u5BFE\u5FDC\u8868\u306E note\u30FB\u4F9D\u983C\u8005\u3078\u306E\u5831\u544A\uFF09`, `- Language: ${LANGUAGE_LABELS[config.language]} (review request, findings, disposition notes, reports to the user)`),
  t(`- lint: ${config.lintCommand ?? "\u672A\u8A2D\u5B9A\uFF08\u898F\u7D04\u30D5\u30A1\u30A4\u30EB\u306B\u5F93\u3046\uFF09"} / \u30C6\u30B9\u30C8: ${config.testCommand ?? "\u672A\u8A2D\u5B9A\uFF08\u898F\u7D04\u30D5\u30A1\u30A4\u30EB\u306B\u5F93\u3046\uFF09"}`, `- lint: ${config.lintCommand ?? "not set (follow the convention files)"} / tests: ${config.testCommand ?? "not set (follow the convention files)"}`),
  t(`- \u7BC4\u56F2\u5916\u306E\u8A18\u9332\u5148: ${config.outOfScopeFile}`, `- Out-of-scope file: ${config.outOfScopeFile}`)
];

// src/lib/state.ts
import { readdir } from "fs/promises";
import { isAbsolute, join as join3 } from "path";

// src/lib/git.ts
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join as join2 } from "path";

// src/lib/process.ts
var runProcess = async (command, args, options) => {
  const child = Bun.spawn([command, ...args], {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdin: options.input === undefined ? "ignore" : new TextEncoder().encode(options.input),
    stdout: "pipe",
    stderr: "pipe"
  });
  let timedOut = false;
  const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => {
    timedOut = true;
    child.kill();
  }, options.timeoutMs);
  try {
    const outputs = Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited
    ]);
    if (options.onSpawn) {
      try {
        await options.onSpawn(child.pid);
      } catch (error) {
        child.kill();
        outputs.catch(() => {});
        throw error;
      }
    }
    const [stdout, stderr] = await outputs;
    return { exitCode: child.exitCode, timedOut, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
};

// src/lib/git.ts
var GIT_LOCAL_ENV_VARS = new Set([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_OBJECT_DIRECTORY",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_GRAFT_FILE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE",
  "GIT_PREFIX",
  "GIT_SHALLOW_FILE",
  "GIT_COMMON_DIR"
]);
var withoutGitLocalEnv = (env) => Object.fromEntries(Object.entries(env).filter(([name]) => !GIT_LOCAL_ENV_VARS.has(name)));
var createGitRunner = (cwd, baseEnv = {}) => async (args, env = {}) => {
  const result = await runProcess("git", args, {
    cwd,
    env: { ...withoutGitLocalEnv(process.env), ...baseEnv, ...env }
  });
  return {
    exitCode: result.exitCode ?? 1,
    stdout: result.stdout,
    stderr: result.stderr
  };
};
var runGitOrThrow = async (git, args, env) => {
  const result = await git(args, env);
  if (result.exitCode !== 0) {
    throw new Error(t(`git ${args.join(" ")} \u304C\u5931\u6557\u3057\u307E\u3057\u305F\uFF08exit ${result.exitCode}\uFF09: ${result.stderr.trim()}`, `git ${args.join(" ")} failed (exit ${result.exitCode}): ${result.stderr.trim()}`));
  }
  return result.stdout;
};
var findRepoRoot = async (cwd) => {
  try {
    const result = await createGitRunner(cwd)(["rev-parse", "--show-toplevel"]);
    return result.exitCode === 0 ? result.stdout.trim() : null;
  } catch {
    return null;
  }
};
var snapshotWorkingTree = async (git) => {
  const dir = await mkdtemp(join2(tmpdir(), "review-loop-index-"));
  const env = { GIT_INDEX_FILE: join2(dir, "index") };
  try {
    await runGitOrThrow(git, ["read-tree", "HEAD"], env);
    await runGitOrThrow(git, ["add", "-A"], env);
    return (await runGitOrThrow(git, ["write-tree"], env)).trim();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
var hasDiff = async (git, from, to) => {
  const result = await git(["diff", "--quiet", from, to]);
  if (result.exitCode === 0)
    return false;
  if (result.exitCode === 1)
    return true;
  throw new Error(t(`git diff --quiet ${from} ${to} \u304C\u5931\u6557\u3057\u307E\u3057\u305F\uFF08exit ${result.exitCode}\uFF09: ${result.stderr.trim()}`, `git diff --quiet ${from} ${to} failed (exit ${result.exitCode}): ${result.stderr.trim()}`));
};
var getDiffStat = async (git, from, to) => (await runGitOrThrow(git, ["diff", "--stat", from, to])).trimEnd();
var revParse = async (git, ref) => (await runGitOrThrow(git, ["rev-parse", "--verify", ref])).trim();
var getStatusShort = async (git) => (await runGitOrThrow(git, ["status", "--short", "--untracked-files=all"])).trimEnd();
var listChangedPaths = async (git, from, to) => (await runGitOrThrow(git, [
  "diff",
  "--name-only",
  "--no-renames",
  "-z",
  from,
  to
])).split("\x00").filter((path) => path !== "");
var writeIndexTree = async (git) => (await runGitOrThrow(git, ["write-tree"])).trim();
var readTreeFile = async (git, tree, path) => {
  const result = await git(["cat-file", "blob", `${tree}:${path}`]);
  if (result.exitCode === 0)
    return result.stdout;
  if (result.exitCode === 128)
    return null;
  throw new Error(t(`git cat-file blob ${tree}:${path} \u304C\u5931\u6557\u3057\u307E\u3057\u305F\uFF08exit ${result.exitCode}\uFF09: ${result.stderr.trim()}`, `git cat-file blob ${tree}:${path} failed (exit ${result.exitCode}): ${result.stderr.trim()}`));
};
var isIgnored = async (git, path) => {
  const result = await git(["check-ignore", "-q", "--no-index", path]);
  if (result.exitCode === 0)
    return true;
  if (result.exitCode === 1)
    return false;
  throw new Error(t(`git check-ignore ${path} \u304C\u5931\u6557\u3057\u307E\u3057\u305F\uFF08exit ${result.exitCode}\uFF09: ${result.stderr.trim()}`, `git check-ignore ${path} failed (exit ${result.exitCode}): ${result.stderr.trim()}`));
};

// src/lib/state.ts
var WORK_DIR_RELATIVE = ".tmp/review-loop";
var CLAUDE_SESSION_ID_ENV = "CLAUDE_CODE_SESSION_ID";
var STATE_FILE_NAME = "state.json";
var RUN_PHASES = [
  "implementing",
  "reviewing",
  "triaging",
  "fixing",
  "ready_to_finish",
  "awaiting_confirmation",
  "review_failed",
  "max_rounds",
  "done",
  "aborted"
];
var PHASE_LABELS = localizedRecord({
  implementing: "\u5B9F\u88C5\u4E2D",
  reviewing: "\u30EC\u30D3\u30E5\u30FC\u5F85\u3061",
  triaging: "\u6240\u898B\u306E\u7CBE\u67FB\u5F85\u3061",
  fixing: "\u6307\u6458\u3078\u306E\u5BFE\u5FDC\u4E2D",
  ready_to_finish: "\u30B3\u30DF\u30C3\u30C8\u306E\u6E96\u5099\u5F85\u3061",
  awaiting_confirmation: "\u30B3\u30DF\u30C3\u30C8\u306E\u78BA\u8A8D\u5F85\u3061",
  review_failed: "\u30EC\u30D3\u30E5\u30FC\u306E\u5931\u6557",
  max_rounds: "\u30E9\u30A6\u30F3\u30C9\u4E0A\u9650\u306B\u5230\u9054",
  done: "\u5B8C\u4E86",
  aborted: "\u4E2D\u6B62"
}, {
  implementing: "implementing",
  reviewing: "waiting for the review",
  triaging: "waiting for triage of the findings",
  fixing: "fixing the findings",
  ready_to_finish: "ready to prepare the commit",
  awaiting_confirmation: "waiting for commit confirmation",
  review_failed: "review failed",
  max_rounds: "round limit reached",
  done: "done",
  aborted: "aborted"
});
var STOPPABLE_PHASES = new Set([
  "awaiting_confirmation",
  "review_failed",
  "max_rounds",
  "done",
  "aborted"
]);
var TERMINAL_PHASES = new Set([
  "done",
  "aborted"
]);
var RUN_ID_PATTERN = /^\d{4}-\d{2}-\d{2}\.\d{6}$/;
var OBJECT_NAME_PATTERN = /^[0-9a-f]{40}$/;
var ObjectNameSchema = pipe(string(), regex(OBJECT_NAME_PATTERN));
var migrateStoredState = (raw) => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return raw;
  const { reviewPid, ...record } = raw;
  return {
    ...record,
    reviewPids: "reviewPids" in record ? record.reviewPids : typeof reviewPid === "number" ? { codex: reviewPid } : {},
    config: migrateStoredConfig(record.config)
  };
};
var PidSchema = pipe(number(), integer(), minValue(1));
var RunStateObjectSchema = object({
  runId: pipe(string(), regex(RUN_ID_PATTERN)),
  task: string(),
  startedAt: pipe(string(), isoTimestamp()),
  updatedAt: pipe(string(), isoTimestamp()),
  baseCommit: ObjectNameSchema,
  phase: picklist(RUN_PHASES),
  round: pipe(number(), integer(), minValue(0)),
  snapshots: record(string(), ObjectNameSchema),
  config: ReviewLoopConfigSchema,
  paused: boolean(),
  sessionId: nullable(string()),
  reviewPids: record(picklist(REVIEWER_IDS), PidSchema),
  commitSha: nullable(ObjectNameSchema),
  lastError: nullable(string())
});
var RunStateSchema = pipe(unknown(), transform(migrateStoredState), RunStateObjectSchema);
var workspaceFor = (root) => ({
  root,
  workDir: join3(root, WORK_DIR_RELATIVE)
});
var buildRunId = (now, timeZone) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(now).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}.${parts.hour}${parts.minute}${parts.second}`;
};
var roundFileName = (round, kind) => `${round}.${kind}`;
var runFilePath = (workDir, runId, fileName) => join3(workDir, runId, fileName);
var runFileDisplayPath = (runId, fileName) => `${WORK_DIR_RELATIVE}/${runId}/${fileName}`;
var ensureWorkDir = async (workDir) => {
  const ignorePath = join3(workDir, ".gitignore");
  if (await readTextIfExists(ignorePath) === null) {
    await writeText(ignorePath, `*
`);
  }
};
var readRunState = async (runId, workDir) => {
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new Error(t(`Run ID \u306E\u5F62\u5F0F\u304C\u4E0D\u6B63\u3067\u3059\uFF08YYYY-MM-DD.HHmmss\uFF09: ${runId}`, `Invalid Run ID (expected YYYY-MM-DD.HHmmss): ${runId}`));
  }
  const text = await readTextIfExists(runFilePath(workDir, runId, STATE_FILE_NAME));
  const display = runFileDisplayPath(runId, STATE_FILE_NAME);
  if (text === null) {
    throw new Error(t(`Run ${runId} \u306E\u72B6\u614B\u30D5\u30A1\u30A4\u30EB\u304C\u3042\u308A\u307E\u305B\u3093: ${display}`, `Run ${runId} has no state file: ${display}`));
  }
  return parseJsonWith(RunStateSchema, text, display);
};
var writeState = async (state, workDir, now, paused) => {
  const next = { ...state, paused, updatedAt: now.toISOString() };
  await ensureWorkDir(workDir);
  await writeJson(runFilePath(workDir, state.runId, STATE_FILE_NAME), next);
  return next;
};
var writeRunState = (state, workDir, now = new Date) => writeState(state, workDir, now, false);
var writePausedRunState = (state, workDir, now = new Date) => writeState(state, workDir, now, true);
var listRunStates = async (workDir) => {
  let entries;
  try {
    entries = await readdir(workDir, { withFileTypes: true });
  } catch (error) {
    if (isNotFoundError(error))
      return { states: [], invalid: [] };
    throw error;
  }
  const listing = { states: [], invalid: [] };
  for (const entry of entries) {
    if (!entry.isDirectory() || !RUN_ID_PATTERN.test(entry.name))
      continue;
    const path = runFilePath(workDir, entry.name, STATE_FILE_NAME);
    const text = await readTextIfExists(path);
    if (text === null)
      continue;
    try {
      const state = parseJsonWith(RunStateSchema, text, path);
      if (state.runId !== entry.name)
        throw new Error(t("Run ID \u306E\u4E0D\u4E00\u81F4", "Run ID mismatch"));
      listing.states.push(state);
    } catch {
      listing.invalid.push(runFileDisplayPath(entry.name, STATE_FILE_NAME));
    }
  }
  listing.states.sort((a, b) => a.runId.localeCompare(b.runId));
  return listing;
};
var findActiveRuns = (states) => states.filter((state) => !TERMINAL_PHASES.has(state.phase));
var findRunState = async (runId, workDir) => {
  if (runId !== undefined) {
    return readRunState(runId, workDir);
  }
  const { states, invalid } = await listRunStates(workDir);
  if (invalid.length > 0) {
    throw new Error(t(`\u8AAD\u3081\u306A\u3044\u72B6\u614B\u30D5\u30A1\u30A4\u30EB\u304C\u3042\u308A\u307E\u3059\uFF08${invalid.join(", ")}\uFF09\u3002\u9032\u884C\u4E2D\u306E Run \u3092\u898B\u843D\u3068\u3055\u306A\u3044\u3088\u3046\u3001--run <run-id> \u3092\u660E\u793A\u3059\u308B\u304B\u3001\u30D5\u30A1\u30A4\u30EB\u3092\u76F4\u3059\u304B\u9000\u907F\u3057\u3066\u304F\u3060\u3055\u3044`, `Some state files cannot be read (${invalid.join(", ")}). To avoid missing a Run in progress, pass --run <run-id>, or fix or move the files`));
  }
  const active = findActiveRuns(states);
  const only = active[0];
  if (active.length === 1 && only) {
    return only;
  }
  if (active.length === 0) {
    throw new Error(t(`\u9032\u884C\u4E2D\u306E Run \u304C\u3042\u308A\u307E\u305B\u3093\u3002${scriptCommand("start-run")} \u3067\u958B\u59CB\u3059\u308B\u304B\u3001--run <run-id> \u3092\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044`, `No Run is in progress. Start one with ${scriptCommand("start-run")}, or pass --run <run-id>`));
  }
  throw new Error(t(`\u9032\u884C\u4E2D\u306E Run \u304C\u8907\u6570\u3042\u308A\u307E\u3059\uFF08${active.map((state) => state.runId).join(", ")}\uFF09\u3002--run <run-id> \u3067\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044`, `More than one Run is in progress (${active.map((state) => state.runId).join(", ")}). Choose one with --run <run-id>`));
};
var resolveRunState = async (runId, workDir) => {
  const state = await findRunState(runId, workDir);
  setLanguage(state.config.language);
  return state;
};
var parsePicklistFlag = (options, value, flag) => {
  if (value === undefined)
    return;
  if (!options.includes(value)) {
    throw new Error(t(`${flag} \u306F ${options.join(" | ")} \u306E\u3044\u305A\u308C\u304B\u3067\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044: ${value}`, `${flag} must be one of ${options.join(" | ")}: ${value}`));
  }
  return value;
};
var parseReasoningEffort = (value, flag = "--effort") => parsePicklistFlag(REASONING_EFFORTS, value, flag);
var parseAgyEffort = (value, flag = "--agy-effort") => parsePicklistFlag(AGY_EFFORTS, value, flag);
var parseLanguage = (value, flag = "--language") => parsePicklistFlag(LANGUAGES, value, flag);
var parseAgyAllowRules = (value, flag = "--agy-allow-rule") => {
  if (value === undefined)
    return;
  const rules = value.split(",").map((item) => item.trim()).filter((item) => item !== "");
  if (rules.length === 0)
    throw new Error(t(`${flag} \u304C\u7A7A\u3067\u3059`, `${flag} is empty`));
  for (const rule of rules) {
    const parsed = safeParse(AgyAllowRuleSchema, rule);
    if (!parsed.success) {
      throw new Error(t(`${flag} \u306E ${rule} \u304C\u4E0D\u6B63\u3067\u3059: ${formatIssues(parsed.issues)}`, `Invalid ${flag} value ${rule}: ${formatIssues(parsed.issues)}`));
    }
  }
  return rules;
};
var parseReviewerList = (value, flag = "--reviewers") => {
  if (value === undefined)
    return;
  return value.split(",").map((item) => item.trim()).filter((item) => item !== "").map((item) => {
    const id = parsePicklistFlag(REVIEWER_IDS, item, flag);
    if (id === undefined)
      throw new Error(t(`${flag} \u304C\u7A7A\u3067\u3059`, `${flag} is empty`));
    return id;
  });
};
var resolveWorkspace = async (cwd = process.cwd()) => {
  const root = await findRepoRoot(cwd);
  if (root === null) {
    throw new Error(t(`git \u30EA\u30DD\u30B8\u30C8\u30EA\u306E\u4E2D\u3067\u5B9F\u884C\u3057\u3066\u304F\u3060\u3055\u3044\uFF08\u73FE\u5728\u306E\u30C7\u30A3\u30EC\u30AF\u30C8\u30EA: ${cwd}\uFF09`, `Run this inside a git repository (current directory: ${cwd})`));
  }
  return workspaceFor(root);
};
var resolveRepoPath = (root, path) => isAbsolute(path) ? path : join3(root, path);

// src/lib/review-result.ts
var REVIEW_VERDICTS = ["approve", "needs_attention"];
var FINDING_SEVERITIES = ["critical", "important", "minor"];
var FINDING_SCOPES = ["change", "pre_existing"];
var EVIDENCE_KINDS = ["source", "measured", "inferred"];
var SCOPE_LABELS = localizedRecord({ change: "\u4ECA\u56DE\u306E\u5909\u66F4", pre_existing: "\u5909\u66F4\u524D\u304B\u3089\u306E\u554F\u984C" }, { change: "this change", pre_existing: "pre-existing problem" });
var EVIDENCE_LABELS = localizedRecord({ source: "\u30BD\u30FC\u30B9\u78BA\u8A8D", measured: "\u5B9F\u6E2C", inferred: "\u63A8\u6E2C" }, { source: "read in the source", measured: "measured", inferred: "inferred" });
var LineNumberSchema = pipe(number(), integer(), minValue(0));
var ReviewerFindingSchema = object({
  severity: picklist(FINDING_SEVERITIES),
  scope: picklist(FINDING_SCOPES),
  title: pipe(string(), minLength(1)),
  file: pipe(string(), minLength(1)),
  line_start: LineNumberSchema,
  line_end: LineNumberSchema,
  body: pipe(string(), minLength(1)),
  recommendation: string(),
  evidence: picklist(EVIDENCE_KINDS)
});
var ReviewerOutputSchema = object({
  verdict: picklist(REVIEW_VERDICTS),
  summary: string(),
  findings: array(ReviewerFindingSchema),
  tests_run: array(string()),
  unverified: array(string())
});
var ReviewerRunSchema = object({
  reviewer: picklist(REVIEWER_IDS),
  tree: ObjectNameSchema,
  previousTree: nullable(ObjectNameSchema),
  model: nullable(string()),
  effort: nullable(string()),
  reviewedAt: pipe(string(), isoTimestamp()),
  elapsedSeconds: pipe(number(), minValue(0)),
  output: ReviewerOutputSchema
});
var FINDING_ID_PATTERN = /^R\d+-\d+$/;
var ReviewFindingSchema = object({
  id: pipe(string(), regex(FINDING_ID_PATTERN)),
  reviewer: optional(picklist(REVIEWER_IDS), "codex"),
  ...ReviewerFindingSchema.entries
});
var ReviewerSummarySchema = object({
  reviewer: picklist(REVIEWER_IDS),
  model: nullable(string()),
  effort: nullable(string()),
  verdict: picklist(REVIEW_VERDICTS),
  summary: string(),
  testsRun: array(string()),
  unverified: array(string()),
  findingCount: pipe(number(), integer(), minValue(0))
});
var ReviewResultSchema = object({
  runId: string(),
  round: pipe(number(), integer(), minValue(1)),
  tree: ObjectNameSchema,
  previousTree: nullable(ObjectNameSchema),
  reviewedAt: pipe(string(), isoTimestamp()),
  verdict: picklist(REVIEW_VERDICTS),
  findings: array(ReviewFindingSchema),
  reviews: optional(array(ReviewerSummarySchema), [])
});
var buildFindingId = (round, index) => `R${round}-${index}`;
var mergeReviewerRuns = (runs, meta) => {
  const findings = runs.flatMap((run) => run.output.findings.map((finding) => ({
    reviewer: run.reviewer,
    ...finding
  })));
  return {
    ...meta,
    verdict: runs.some((run) => run.output.verdict === "needs_attention") ? "needs_attention" : "approve",
    findings: findings.map((finding, index) => ({
      id: buildFindingId(meta.round, index + 1),
      ...finding
    })),
    reviews: runs.map((run) => ({
      reviewer: run.reviewer,
      model: run.model,
      effort: run.effort,
      verdict: run.output.verdict,
      summary: run.output.summary,
      testsRun: run.output.tests_run,
      unverified: run.output.unverified,
      findingCount: run.output.findings.length
    }))
  };
};
var SAME_PLACE_LINE_DISTANCE = 2;
var isSamePlace = (a, b) => a.line_start > 0 && b.line_start > 0 && Math.abs(a.line_start - b.line_start) <= SAME_PLACE_LINE_DISTANCE && a.line_start <= Math.max(b.line_start, b.line_end) && b.line_start <= Math.max(a.line_start, a.line_end);
var findOverlappingFindings = (finding, findings) => findings.filter((other) => other.reviewer !== finding.reviewer && other.file === finding.file && isSamePlace(finding, other));
var countBySeverity = (findings) => ({
  critical: findings.filter((finding) => finding.severity === "critical").length,
  important: findings.filter((finding) => finding.severity === "important").length,
  minor: findings.filter((finding) => finding.severity === "minor").length
});
var listOrNone = (items) => items.length === 0 ? [t("- \u306A\u3057", "- none")] : items.map((item) => `- ${item}`);
var reviewerLabel = (id) => REVIEWER_LABELS[id];
var renderReviewResult = (result) => {
  const counts = countBySeverity(result.findings);
  const multiple = result.reviews.length > 1;
  const lines = [
    t(`## \u30EC\u30D3\u30E5\u30FC\u7D50\u679C\uFF08Run ${result.runId} / \u30E9\u30A6\u30F3\u30C9 ${result.round}\uFF09`, `## Review result (Run ${result.runId} / round ${result.round})`),
    t(`- \u5224\u5B9A: ${result.verdict}\uFF08\u6240\u898B ${result.findings.length} \u4EF6: critical ${counts.critical} / important ${counts.important} / minor ${counts.minor}\uFF09`, `- Verdict: ${result.verdict} (findings ${result.findings.length}: critical ${counts.critical} / important ${counts.important} / minor ${counts.minor})`)
  ];
  for (const review of result.reviews) {
    lines.push(t(`- ${reviewerLabel(review.reviewer)}: ${review.verdict}\uFF08\u6240\u898B ${review.findingCount} \u4EF6 / \u30E2\u30C7\u30EB ${review.model ?? "\u65E2\u5B9A"} / effort ${review.effort ?? "\u65E2\u5B9A"}\uFF09`, `- ${reviewerLabel(review.reviewer)}: ${review.verdict} (findings ${review.findingCount} / model ${review.model ?? "default"} / effort ${review.effort ?? "default"})`), t(`  - \u8981\u7D04: ${review.summary}`, `  - Summary: ${review.summary}`));
  }
  if (result.findings.length > 0) {
    lines.push("", t("### \u6240\u898B", "### Findings"));
    if (multiple) {
      lines.push("", t("\u8907\u6570\u306E\u30EC\u30D3\u30E5\u30A2\u30FC\u306E\u6240\u898B\u3092 1 \u3064\u306E\u4E00\u89A7\u306B\u3057\u3066\u3044\u308B\u3002\u300C\u540C\u3058\u7B87\u6240\u300D\u306F\u5225\u306E\u30EC\u30D3\u30E5\u30A2\u30FC\u304C\u540C\u3058\u30D5\u30A1\u30A4\u30EB\u306E\u307B\u307C\u540C\u3058\u884C\u306B\u51FA\u3057\u305F\u6240\u898B\u3067\u3001\u540C\u3058\u554F\u984C\u304B\u3069\u3046\u304B\u306F\u73FE\u7269\u3067\u5224\u65AD\u3059\u308B\uFF08\u540C\u3058\u554F\u984C\u306A\u3089\u540C\u3058\u5224\u5B9A\u306B\u3057\u3001\u30E1\u30E2\u306B\u76F8\u624B\u306E ID \u3092\u66F8\u304F\uFF09\u3002", 'Findings from all reviewers are in one list. "Same place" marks a finding that another reviewer reported on nearly the same lines of the same file. Check the actual code to decide whether it is the same problem (if so, give both the same disposition and put the other ID in the note).'));
    }
    for (const finding of result.findings) {
      const overlapping = findOverlappingFindings(finding, result.findings);
      lines.push("", t(`#### ${finding.id} [${finding.severity}] ${finding.title}${multiple ? `\uFF08${reviewerLabel(finding.reviewer)}\uFF09` : ""}`, `#### ${finding.id} [${finding.severity}] ${finding.title}${multiple ? ` (${reviewerLabel(finding.reviewer)})` : ""}`), t(`- \u5BFE\u8C61: ${finding.file}:${finding.line_start}-${finding.line_end}\uFF08${SCOPE_LABELS[finding.scope]}\uFF09`, `- Location: ${finding.file}:${finding.line_start}-${finding.line_end} (${SCOPE_LABELS[finding.scope]})`), t(`- \u5185\u5BB9: ${finding.body}`, `- Details: ${finding.body}`), t(`- \u63A8\u5968: ${finding.recommendation || "\u306A\u3057"}`, `- Recommendation: ${finding.recommendation || "none"}`), t(`- \u6839\u62E0\u306E\u51FA\u6240: ${EVIDENCE_LABELS[finding.evidence]}`, `- Evidence: ${EVIDENCE_LABELS[finding.evidence]}`));
      if (overlapping.length > 0) {
        lines.push(t(`- \u540C\u3058\u7B87\u6240: ${overlapping.map((other) => `${other.id}\uFF08${reviewerLabel(other.reviewer)}\uFF09`).join("\u3001")}`, `- Same place: ${overlapping.map((other) => `${other.id} (${reviewerLabel(other.reviewer)})`).join(", ")}`));
      }
    }
  }
  for (const review of result.reviews) {
    const label = reviewerLabel(review.reviewer);
    lines.push("", t(`### ${label} \u304C\u5B9F\u884C\u3057\u305F\u30C6\u30B9\u30C8`, `### Tests run by ${label}`), ...listOrNone(review.testsRun), "", t(`### ${label} \u304C\u78BA\u8A8D\u3067\u304D\u306A\u304B\u3063\u305F\u3053\u3068`, `### What ${label} could not verify`), ...listOrNone(review.unverified));
  }
  return lines.join(`
`);
};

// src/lib/dispositions.ts
var DISPOSITIONS = ["addressed", "rejected", "out_of_scope"];
var DISPOSITION_LABELS = {
  addressed: "addressed (fixed)",
  rejected: "rejected",
  out_of_scope: "recorded as out of scope"
};
var DispositionItemSchema = object({
  id: pipe(string(), regex(FINDING_ID_PATTERN)),
  disposition: picklist(DISPOSITIONS),
  note: string()
});
var DispositionsFileSchema = object({
  round: pipe(number(), integer(), minValue(1)),
  items: array(DispositionItemSchema)
});
var formatOutOfScopeSource = (runId, findingId) => `review-loop ${runId} ${findingId}`;
var OUT_OF_SCOPE_ROW_PATTERN = /^\|\s*OOS-\d+\s*\|/;
var escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
var hasOutOfScopeRecord = (todoText, runId, findingId) => {
  const source = new RegExp(`${escapeRegExp(formatOutOfScopeSource(runId, findingId))}(?![0-9])`);
  return todoText.split(`
`).some((line) => OUT_OF_SCOPE_ROW_PATTERN.test(line) && source.test(line));
};
var validateDispositions = (input) => {
  const problems = [];
  if (input.dispositions.round !== input.round) {
    problems.push(t(`round \u304C ${input.round} \u3067\u306F\u3042\u308A\u307E\u305B\u3093: ${input.dispositions.round}`, `round is not ${input.round}: ${input.dispositions.round}`));
  }
  const findingIds = new Set(input.findings.map((finding) => finding.id));
  const seen = new Set;
  for (const item of input.dispositions.items) {
    if (!findingIds.has(item.id)) {
      problems.push(t(`\u6240\u898B\u306B\u7121\u3044 ID \u3067\u3059: ${item.id}`, `No finding has this ID: ${item.id}`));
    }
    if (seen.has(item.id)) {
      problems.push(t(`ID \u304C\u91CD\u8907\u3057\u3066\u3044\u307E\u3059: ${item.id}`, `Duplicate ID: ${item.id}`));
    }
    seen.add(item.id);
    if (item.disposition !== "addressed" && item.note.trim() === "") {
      problems.push(t(`${item.id}: ${item.disposition} \u306B\u306F note\uFF08\u6839\u62E0\u307E\u305F\u306F\u8A18\u9332\u306E\u8981\u7D04\uFF09\u304C\u5FC5\u8981\u3067\u3059`, `${item.id}: ${item.disposition} needs a note (the evidence, or a summary of the record)`));
    }
    if (item.disposition === "out_of_scope" && !hasOutOfScopeRecord(input.outOfScopeTodoText, input.runId, item.id)) {
      problems.push(t(`${item.id}: out_of_scope \u306E\u6240\u898B\u306F\u5148\u306B ${input.outOfScopeFile} \u306E\u4E00\u89A7\u3078\u3001\u767A\u898B\u5143\u300C${formatOutOfScopeSource(input.runId, item.id)}\u300D\u306E\u884C\u3068\u3057\u3066\u8FFD\u8A18\u3057\u3066\u304F\u3060\u3055\u3044`, `${item.id}: before marking a finding out_of_scope, add a row to the list in ${input.outOfScopeFile} whose source column is "${formatOutOfScopeSource(input.runId, item.id)}"`));
    }
  }
  for (const id of findingIds) {
    if (!seen.has(id)) {
      problems.push(t(`\u5BFE\u5FDC\u304C\u66F8\u304B\u308C\u3066\u3044\u306A\u3044\u6240\u898B\u304C\u3042\u308A\u307E\u3059: ${id}`, `This finding has no disposition: ${id}`));
    }
  }
  return problems;
};
var countDispositions = (items) => ({
  addressed: items.filter((item) => item.disposition === "addressed").length,
  rejected: items.filter((item) => item.disposition === "rejected").length,
  out_of_scope: items.filter((item) => item.disposition === "out_of_scope").length
});
var checkNoneAllowed = (findingCount, dispositionsPath) => findingCount > 0 ? t(`\u6240\u898B\u304C ${findingCount} \u4EF6\u3042\u308B\u305F\u3081 --none \u306F\u4F7F\u3048\u307E\u305B\u3093\u3002\u5BFE\u5FDC\u8868\u3092 ${dispositionsPath} \u306B\u66F8\u3044\u3066\u304F\u3060\u3055\u3044`, `--none cannot be used because there are findings (${findingCount}). Write the disposition table to ${dispositionsPath}`) : null;
var decideNextPhase = (input) => {
  if (countDispositions(input.items).addressed === 0) {
    return "ready_to_finish";
  }
  return input.round >= input.maxRounds ? "max_rounds" : "fixing";
};
var outOfScopeTemplate = () => t(`# \u7BC4\u56F2\u5916\u306E\u554F\u984C\u306E\u8A18\u9332

\u4F5C\u696D\u306E\u9014\u4E2D\u3067\u898B\u3064\u3051\u305F\u3001\u4F9D\u983C\u306E\u5B8C\u4E86\u306B\u5FC5\u9808\u3067\u306A\u3044\u4E0D\u5177\u5408\u30FB\u6539\u5584\u6848\u306E\u8A18\u9332\u3002\u76F4\u3055\u305A\u306B\u3053\u3053\u3078\u66F8\u304D\u3001\u63A1\u5426\u306F\u5F8C\u3067\u6C7A\u3081\u308B\u3002

## \u8A18\u5165\u306E\u6C7A\u307E\u308A

- 1 \u4EF6\u3092 1 \u884C\u3067\u3001\u4E00\u89A7\u306E\u672B\u5C3E\u306B\u8FFD\u8A18\u3059\u308B\u3002\u65E2\u5B58\u306E\u884C\u306F\u66F8\u304D\u63DB\u3048\u306A\u3044\uFF08\u72B6\u614B\u306E\u66F4\u65B0\u306F\u5225\u306E\u30B3\u30DF\u30C3\u30C8\u3067\u884C\u3046\uFF09\u3002
- ID \u306F \`OOS-<\u9023\u756A>\`\u3002\u65E5\u4ED8\u306F\u8A18\u9332\u3057\u305F\u65E5\uFF08YYYY-MM-DD\uFF09\u3002
- \u767A\u898B\u5143: \u30EC\u30D3\u30E5\u30A2\u30FC\uFF08Codex\u30FBagy\uFF09\u306E\u6240\u898B\u306A\u3089 \`review-loop <Run ID> <\u6240\u898B ID>\`\u3001\u30EB\u30FC\u30D7\u4E2D\u306B\u81EA\u5206\u3067\u898B\u3064\u3051\u305F\u3082\u306E\u306F \`review-loop <Run ID> self\`\u3002
- \u5BFE\u8C61\u306F\u30D5\u30A1\u30A4\u30EB\u3068\u884C\uFF08\`path:line\`\uFF09\u3002\u72B6\u614B\u306F\u300C\u672A\u7740\u624B\u300D\u300C\u5BFE\u5FDC\u6E08\u307F\u300D\u300C\u898B\u9001\u308A\u300D\u306E\u3044\u305A\u308C\u304B\u3002

## \u4E00\u89A7

| ID | \u65E5\u4ED8 | \u767A\u898B\u5143 | \u5BFE\u8C61 | \u5185\u5BB9 | \u7BC4\u56F2\u5916\u3068\u3057\u305F\u7406\u7531 | \u72B6\u614B |
| --- | --- | --- | --- | --- | --- | --- |
`, `# Out-of-scope problems

A record of bugs and improvement ideas found along the way that are not required to complete the request. Write them here without fixing them, and decide later whether to act on them.

## How to fill this in

- One item per row, appended to the end of the list. Do not rewrite existing rows (update statuses in a separate commit).
- ID is \`OOS-<number>\`. Date is the day it was recorded (YYYY-MM-DD).
- Source: \`review-loop <Run ID> <finding ID>\` for a finding from a reviewer (Codex, agy), or \`review-loop <Run ID> self\` for something you found yourself during the loop.
- Location is the file and line (\`path:line\`). Status is one of "open", "done" or "declined".

## List

| ID | Date | Source | Location | Description | Why it is out of scope | Status |
| --- | --- | --- | --- | --- | --- | --- |
`);

// src/lib/reviewers/agy.ts
import { constants } from "fs";
import { cp, lstat, mkdir, realpath, rm as rm3 } from "fs/promises";
import { homedir } from "os";
import { dirname as dirname2, isAbsolute as isAbsolute2, join as join5, resolve } from "path";

// src/lib/review-copy.ts
import { mkdtemp as mkdtemp2, rm as rm2 } from "fs/promises";
import { tmpdir as tmpdir2 } from "os";
import { join as join4 } from "path";
var NO_HOOKS = ["-c", "core.hooksPath=/dev/null"];
var REVIEW_COPY_PREFIX = "review-loop-copy-";
var createReviewCopy = async (git, repoRoot, tree) => {
  const head = await revParse(git, "HEAD");
  const base = await mkdtemp2(join4(tmpdir2(), REVIEW_COPY_PREFIX));
  const dir = join4(base, "repo");
  const remove = async () => {
    await rm2(base, { recursive: true, force: true }).catch(() => {});
  };
  try {
    await runGitOrThrow(git, [
      ...NO_HOOKS,
      "clone",
      "--quiet",
      "--shared",
      "--no-checkout",
      repoRoot,
      dir
    ]);
    const copy = createGitRunner(dir);
    await runGitOrThrow(copy, ["remote", "remove", "origin"]);
    await runGitOrThrow(copy, ["update-ref", "--no-deref", "HEAD", head]);
    await runGitOrThrow(copy, [
      ...NO_HOOKS,
      "restore",
      `--source=${tree}`,
      "--worktree",
      "--staged",
      ":/"
    ]);
  } catch (error) {
    await remove();
    throw error;
  }
  return { dir, remove };
};

// src/lib/reviewers/agy.ts
var buildAgyArgs = (input) => [
  "--sandbox",
  "--disable-slash-commands",
  "--output-format",
  "stream-json",
  "--json-schema",
  input.schemaPath,
  "--print-timeout",
  `${input.timeoutMinutes}m`,
  ...input.model === null ? [] : ["--model", input.model],
  ...input.effort === null ? [] : ["--effort", input.effort],
  ...input.settingsPath === null ? [] : ["--settings", input.settingsPath],
  "-p"
];
var KILL_GRACE_MS = 60000;
var PRINT_TIMEOUT_EXIT_CODE = 3;
var AgyResultSchema = object({
  status: string(),
  response: optional(string()),
  error: optional(string()),
  finished_reason: optional(string()),
  structured_output: optional(unknown()),
  denied_actions: optional(array(object({
    action: optional(string()),
    display_name: optional(string())
  })))
});
var PERMISSION_DENIED_PATTERN = /permission check failed for (\w+) "([^"]+)"/;
var parseAgyStream = (stdout) => {
  let result = null;
  const commands = [];
  const deniedRules = new Set;
  for (const line of stdout.split(`
`)) {
    if (line.trim() === "")
      continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof event !== "object" || event === null)
      continue;
    const record = event;
    if (record.event === "result") {
      const parsed = safeParse(AgyResultSchema, record.result);
      if (parsed.success)
        result = parsed.output;
      continue;
    }
    const step = record.step_update;
    const command = step?.tool_info?.parameters?.CommandLine;
    if (step?.state === "DONE" && typeof command === "string") {
      commands.push(command);
    }
    const errorText = step?.tool_info?.error?.message;
    if (step?.state === "ERROR" && typeof errorText === "string") {
      const denied = PERMISSION_DENIED_PATTERN.exec(errorText);
      if (denied !== null)
        deniedRules.add(`${denied[1]}(${denied[2]})`);
    }
  }
  return { result, commands, deniedRules: [...deniedRules] };
};
var parseMcpRule = (rule) => {
  const target = /^mcp\((.*)\)$/s.exec(rule)?.[1];
  if (target === undefined)
    return null;
  if (target === "*")
    return { server: "*", tool: "*" };
  const slash = target.indexOf("/");
  return slash <= 0 ? null : { server: target.slice(0, slash), tool: target.slice(slash + 1) };
};
var mcpRulesOverlap = (a, b) => {
  const x = parseMcpRule(a);
  const y = parseMcpRule(b);
  if (x === null || y === null)
    return false;
  if (x.server === "*" || y.server === "*")
    return true;
  return x.server === y.server && (x.tool === "*" || y.tool === "*" || x.tool === y.tool);
};
var HINT_SAFE_MCP_RULE = /^mcp\([A-Za-z0-9_.-]+\/[A-Za-z0-9_.\/-]+\)$/;
var describeMcpDenial = (targets, allowRules) => {
  const missing = targets.filter((target) => !allowRules.some((rule) => mcpRulesOverlap(rule, target)));
  if (targets.length > 0 && missing.length === 0) {
    return t(`agy \u304C MCP \u306E\u30C4\u30FC\u30EB\uFF08${targets.join("\u3001")}\uFF09\u3092\u547C\u307C\u3046\u3068\u3057\u3066\u62D2\u5426\u3055\u308C\u3001\u30EC\u30D3\u30E5\u30FC\u304C\u9014\u4E2D\u3067\u6253\u3061\u5207\u3089\u308C\u307E\u3057\u305F\u3002\u8A31\u53EF\u30EB\u30FC\u30EB\uFF08${allowRules.join(", ")}\uFF09\u306F\u6E21\u3057\u3066\u3044\u307E\u3059\u3002\u5229\u7528\u8005\u306E agy \u306E\u8A2D\u5B9A\uFF08~/.gemini/antigravity-cli/settings.json \u306E permissions \u306E ask \u3084\u3001toolPermission \u306E strict\uFF09\u304C\u8A31\u53EF\u3088\u308A\u512A\u5148\u3055\u308C\u3066\u3044\u306A\u3044\u304B\u78BA\u304B\u3081\u3001\u4F9D\u983C\u8005\u306B\u5831\u544A\u3057\u3066\u304F\u3060\u3055\u3044`, `agy was denied when it tried to call MCP tools (${targets.join(", ")}), and the review was cut off. The permission rules (${allowRules.join(", ")}) were passed. Check whether the user's own agy settings (permissions.ask or a strict toolPermission in ~/.gemini/antigravity-cli/settings.json) take precedence over them, and report to the user`);
  }
  const [what, rule] = missing.length === 0 ? [
    t("MCP \u306E\u30C4\u30FC\u30EB", "MCP tool"),
    t("'mcp(<\u30B5\u30FC\u30D0\u30FC>/<\u30C4\u30FC\u30EB>)'\uFF08\u5BFE\u8C61\u306F\u30ED\u30B0\u306E\u300Cpermission check failed for mcp\u300D\u306E\u884C\u3067\u78BA\u304B\u3081\u308B\uFF09", `'mcp(<server>/<tool>)' (find the target in the "permission check failed for mcp" line of the log)`)
  ] : [t(`MCP \u306E\u30C4\u30FC\u30EB\uFF08${missing.join("\u3001")}\uFF09`, `MCP tool (${missing.join(", ")})`), `'${missing.join(",")}'`];
  return t(`agy \u304C\u3001\u8A31\u53EF\u3057\u3066\u3044\u306A\u3044 ${what}\u3092\u547C\u307C\u3046\u3068\u3057\u3066\u3001\u30EC\u30D3\u30E5\u30FC\u304C\u9014\u4E2D\u3067\u6253\u3061\u5207\u3089\u308C\u307E\u3057\u305F\u3002\u8A31\u53EF\u3057\u306A\u3044\u9650\u308A\u3001\u518D\u5B9F\u884C\u3057\u3066\u3082\u540C\u3058\u6240\u3067\u6B62\u307E\u308A\u307E\u3059\u3002\u4F9D\u983C\u8005\u306B\u5831\u544A\u3057\u3001\u8A31\u53EF\u3059\u308B\u304B\u3092\u6C7A\u3081\u3066\u3082\u3089\u3063\u3066\u304F\u3060\u3055\u3044\u3002\u8A31\u53EF\u3059\u308B\u3068\u304D\u306F\u3001request-review \u306B --agy-allow-rule ${rule} \u3092\u4ED8\u3051\u3066\u518D\u5B9F\u884C\u3057\u307E\u3059\uFF08\u3053\u306E Run \u306E\u6B8B\u308A\u306E\u30E9\u30A6\u30F3\u30C9\u306B\u3082\u52B9\u304F\u3002\u6B21\u306E Run \u304B\u3089\u3082\u4F7F\u3046\u306A\u3089 ${PROJECT_CONFIG_PATH} \u306E agy.allowRules \u306B\u8DB3\u3059\uFF09\u3002\u8A31\u53EF\u305B\u305A\u306B\u3001\u3053\u306E\u30E9\u30A6\u30F3\u30C9\u3092\u6B8B\u308A\u306E\u30EC\u30D3\u30E5\u30A2\u30FC\u3060\u3051\u3067\u9032\u3081\u308B\u306A\u3089 --skip-reviewer agy \u3092\u4F7F\u3044\u307E\u3059`, `agy tried to call an ${what} that is not permitted, and the review was cut off. Unless it is permitted, a rerun will stop at the same place. Report this to the user and let them decide whether to permit it. To permit it, rerun request-review with --agy-allow-rule ${rule} (this also applies to the remaining rounds of this Run; to use it in future Runs, add it to agy.allowRules in ${PROJECT_CONFIG_PATH}). To continue this round with only the other reviewers instead, use --skip-reviewer agy`);
};
var judgeAgyRun = (run, timeoutMinutes, allowRules = []) => {
  const { result, commands, deniedRules } = parseAgyStream(run.stdout);
  const deniedActions = result?.denied_actions ?? [];
  const denied = deniedActions.map((item) => item.display_name ?? item.action ?? t("\u4E0D\u660E", "unknown"));
  const notes = [
    t(`\u5B9F\u884C\u3057\u305F\u30B3\u30DE\u30F3\u30C9: ${commands.length === 0 ? "\u306A\u3057" : commands.join(" / ")}`, `Commands run: ${commands.length === 0 ? "none" : commands.join(" / ")}`),
    ...denied.length === 0 ? [] : [t(`\u62D2\u5426\u3055\u308C\u305F\u64CD\u4F5C: ${denied.join("\u3001")}`, `Denied actions: ${denied.join(", ")}`)],
    ...deniedRules.length === 0 ? [] : [t(`\u62D2\u5426\u3055\u308C\u305F\u5BFE\u8C61: ${deniedRules.join("\u3001")}`, `Denied targets: ${deniedRules.join(", ")}`)]
  ];
  const failed = (message) => ({
    notes,
    outcome: { ok: false, message }
  });
  if (run.timedOut || run.exitCode === PRINT_TIMEOUT_EXIT_CODE) {
    return failed(t(`agy \u306E\u30EC\u30D3\u30E5\u30FC\u3092 ${timeoutMinutes} \u5206\u3067\u6253\u3061\u5207\u308A\u307E\u3057\u305F`, `The agy review timed out after ${timeoutMinutes} min`));
  }
  if (run.exitCode !== 0) {
    return failed(t(`agy \u304C\u5931\u6557\u3057\u307E\u3057\u305F\uFF08exit ${run.exitCode}\uFF09`, `agy failed (exit ${run.exitCode})`));
  }
  if (result === null) {
    return failed(t("agy \u306E\u51FA\u529B\u306B\u7D50\u679C\uFF08result \u30A4\u30D9\u30F3\u30C8\uFF09\u304C\u3042\u308A\u307E\u305B\u3093", "agy's output has no result (result event)"));
  }
  if (result.status !== "SUCCESS" || result.finished_reason !== undefined) {
    return failed(t(`agy \u304C\u6700\u5F8C\u307E\u3067\u7D42\u308F\u308A\u307E\u305B\u3093\u3067\u3057\u305F\uFF08status ${result.status}${result.finished_reason === undefined ? "" : ` / ${result.finished_reason}`}${result.error ? `: ${result.error}` : ""}\uFF09`, `agy did not finish (status ${result.status}${result.finished_reason === undefined ? "" : ` / ${result.finished_reason}`}${result.error ? `: ${result.error}` : ""})`));
  }
  if (deniedActions.some((item) => item.action === "mcp")) {
    return failed(describeMcpDenial(deniedRules.filter((rule) => HINT_SAFE_MCP_RULE.test(rule)), allowRules));
  }
  if (denied.length > 0) {
    return failed(t(`agy \u304C\u8A31\u53EF\u3055\u308C\u3066\u3044\u306A\u3044\u64CD\u4F5C\uFF08${denied.join("\u3001")}\uFF09\u3092\u8A66\u307F\u3001\u30EC\u30D3\u30E5\u30FC\u304C\u9014\u4E2D\u3067\u7D42\u308F\u3063\u305F\u304A\u305D\u308C\u304C\u3042\u308A\u307E\u3059\u3002\u540C\u3058\u30B3\u30DE\u30F3\u30C9\u3067\u518D\u5B9F\u884C\u3059\u308B\u304B\u3001\u4F9D\u983C\u8005\u306B\u5831\u544A\u3057\u3066\u304F\u3060\u3055\u3044`, `agy attempted actions that are not permitted (${denied.join(", ")}), so the review may have ended early. Rerun the same command, or report to the user`));
  }
  if (result.structured_output === undefined) {
    return failed(t("agy \u306E\u5FDC\u7B54\u306B\u69CB\u9020\u5316\u3055\u308C\u305F\u6700\u7D42\u5FDC\u7B54\uFF08structured_output\uFF09\u304C\u3042\u308A\u307E\u305B\u3093", "agy's response has no structured final response (structured_output)"));
  }
  const parsed = safeParse(ReviewerOutputSchema, result.structured_output);
  if (!parsed.success) {
    return failed(t(`agy \u306E\u6700\u7D42\u5FDC\u7B54\u306E\u5F62\u5F0F\u304C\u4E0D\u6B63\u3067\u3059: ${formatIssues(parsed.issues)}`, `agy's final response is invalid: ${formatIssues(parsed.issues)}`));
  }
  return { notes, outcome: { ok: true, output: parsed.output } };
};
var expandHome = (path, home) => path === "~" ? home : path.startsWith("~/") ? join5(home, path.slice(2)) : path;
var realpathOrNull = (path) => realpath(path).catch(() => null);
var exists = (path) => lstat(path).then(() => true, () => false);
var cloneCommands = (platform, source, target) => {
  if (platform === "darwin")
    return [["cp", ["-c", "-R", source, target]]];
  if (platform === "linux")
    return [["cp", ["-R", "--reflink=auto", source, target]]];
  return [];
};
var copyInto = async (source, target, platform = process.platform) => {
  await mkdir(dirname2(target), { recursive: true });
  const failures = [];
  for (const [command, args] of cloneCommands(platform, source, target)) {
    const result = await runProcess(command, args, { cwd: dirname2(target) }).catch((error) => ({ exitCode: null, stderr: errorMessage(error) }));
    if (result.exitCode === 0)
      return [];
    failures.push(`${command} ${args.slice(0, -2).join(" ")}: ${result.stderr.trim() || t(`\u7D42\u4E86\u30B3\u30FC\u30C9 ${result.exitCode}`, `exit code ${result.exitCode}`)}`);
    await rm3(target, { recursive: true, force: true });
  }
  await cp(source, target, {
    recursive: true,
    verbatimSymlinks: true,
    errorOnExist: true,
    force: false,
    mode: constants.COPYFILE_FICLONE
  });
  return failures.map((failure) => t(`\u8907\u88FD\u306E\u30B3\u30DE\u30F3\u30C9\u304C\u4F7F\u3048\u305A\u3001fs.cp \u3067\u30B3\u30D4\u30FC\u3057\u307E\u3057\u305F\uFF08${failure}\uFF09`, `The clone command did not work, so the files were copied with fs.cp (${failure})`));
};
var findAlternateObjectDirs = async (objectsDir, seen = new Set) => {
  const text = await readTextIfExists(join5(objectsDir, "info", "alternates")).catch(() => null);
  if (text === null)
    return [];
  const found = [];
  for (const line of text.split(`
`)) {
    const entry = line.trim();
    if (entry === "" || entry.startsWith("#"))
      continue;
    const real = await realpathOrNull(isAbsolute2(entry) ? entry : resolve(objectsDir, entry));
    if (real === null || seen.has(real))
      continue;
    seen.add(real);
    found.push(real, ...await findAlternateObjectDirs(real, seen));
  }
  return found;
};
var prepareSandboxAccess = async (input) => {
  const rules = new Set;
  const notes = [];
  const allow = (...paths) => {
    for (const path of paths)
      rules.add(`read_file(${path})`);
  };
  for (const raw of input.readPaths) {
    const path = expandHome(raw, input.home);
    const real = await realpathOrNull(path);
    if (real === null) {
      notes.push(t(`agy.readPaths \u306E ${raw} \u304C\u7121\u3044\u306E\u3067\u3001\u8A31\u53EF\u3057\u3066\u3044\u307E\u305B\u3093`, `${raw} in agy.readPaths does not exist, so it was not permitted`));
      continue;
    }
    allow(path, real);
  }
  for (const path of input.linkPaths) {
    const source = join5(input.repoRoot, path);
    const real = await realpathOrNull(source);
    if (real === null) {
      notes.push(t(`agy.linkPaths \u306E ${path} \u304C\u30EA\u30DD\u30B8\u30C8\u30EA\u306B\u7121\u3044\u306E\u3067\u3001\u8907\u88FD\u3057\u3066\u3044\u307E\u305B\u3093`, `${path} in agy.linkPaths is not in the repository, so it was not duplicated`));
      continue;
    }
    const target = join5(input.copyDir, path);
    if (await exists(target)) {
      notes.push(t(`agy.linkPaths \u306E ${path} \u306F\u30EC\u30D3\u30E5\u30FC\u5BFE\u8C61\u306E\u30B9\u30CA\u30C3\u30D7\u30B7\u30E7\u30C3\u30C8\u306B\u3042\u308B\u306E\u3067\u3001\u8907\u88FD\u3057\u3066\u3044\u307E\u305B\u3093`, `${path} in agy.linkPaths is in the snapshot under review, so it was not duplicated`));
      continue;
    }
    for (const failure of await copyInto(real, target))
      notes.push(t(`agy.linkPaths \u306E ${path}: ${failure}`, `${path} in agy.linkPaths: ${failure}`));
    allow(real);
  }
  for (const dir of await findAlternateObjectDirs(join5(input.copyDir, ".git", "objects"))) {
    allow(dir);
  }
  return { rules: [...rules], notes };
};
var userAgySettingsPath = (home) => join5(home, ".gemini", "antigravity-cli", "settings.json");
var isRecord2 = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var buildAgySettings = (userSettings, rules) => {
  if (rules.length === 0)
    return null;
  const permissions = isRecord2(userSettings) && isRecord2(userSettings.permissions) ? userSettings.permissions : {};
  const allow = Array.isArray(permissions.allow) ? permissions.allow : [];
  return { permissions: { ...permissions, allow: [...allow, ...rules] } };
};
var userPermissionRules = (userSettings, list) => {
  const rules = isRecord2(userSettings) && isRecord2(userSettings.permissions) ? userSettings.permissions[list] : undefined;
  return Array.isArray(rules) ? rules.filter((rule) => typeof rule === "string") : [];
};
var readUserAgySettings = async (home) => {
  const text = await readTextIfExists(userAgySettingsPath(home)).catch(() => null);
  if (text === null)
    return {};
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return {};
  }
};
var agyReviewer = {
  id: "agy",
  run: async (invocation) => {
    const settingsPath = `${invocation.filePrefix}.agy-settings.json`;
    const describe = (args) => `agy ${args.join(" ")} "$(cat ${invocation.promptDisplayPath})"`;
    const argsFor = (withSettings) => buildAgyArgs({
      model: invocation.model,
      effort: invocation.effort,
      schemaPath: invocation.schemaPath,
      timeoutMinutes: invocation.timeoutMinutes,
      settingsPath: withSettings ? settingsPath : null
    });
    const notStarted = (message, notes = []) => ({
      commandLine: describe(argsFor(false)),
      process: null,
      notes,
      outcome: { ok: false, message }
    });
    let copy;
    try {
      copy = await createReviewCopy(invocation.git, invocation.repoRoot, invocation.tree);
    } catch (error) {
      return notStarted(t(`\u30EC\u30D3\u30E5\u30FC\u7528\u306E\u30B3\u30D4\u30FC\u3092\u4F5C\u308C\u307E\u305B\u3093: ${errorMessage(error)}`, `Cannot create the review copy: ${errorMessage(error)}`));
    }
    try {
      const home = homedir();
      const { allowRules } = invocation.agy;
      let access;
      let settings;
      try {
        access = await prepareSandboxAccess({
          copyDir: copy.dir,
          repoRoot: invocation.repoRoot,
          readPaths: invocation.agy.readPaths,
          linkPaths: invocation.agy.linkPaths,
          home
        });
        settings = buildAgySettings(await readUserAgySettings(home), [
          ...access.rules,
          ...allowRules
        ]);
        if (settings !== null)
          await writeJson(settingsPath, settings);
      } catch (error) {
        return notStarted(t(`agy \u306E\u30B5\u30F3\u30C9\u30DC\u30C3\u30AF\u30B9\u306B\u898B\u305B\u308B\u5834\u6240\u3092\u7528\u610F\u3067\u304D\u307E\u305B\u3093: ${errorMessage(error)}`, `Cannot prepare the locations exposed to agy's sandbox: ${errorMessage(error)}`));
      }
      const args = argsFor(settings !== null);
      const accessNotes = [
        ...access.rules.length === 0 ? [] : [t(`\u30B5\u30F3\u30C9\u30DC\u30C3\u30AF\u30B9\u306B\u8AAD\u307F\u53D6\u308A\u5C02\u7528\u3067\u898B\u305B\u308B\u5834\u6240: ${access.rules.join(" ")}`, `Locations exposed read-only to the sandbox: ${access.rules.join(" ")}`)],
        ...allowRules.length === 0 ? [] : [t(`MCP \u306E\u8A31\u53EF\u30EB\u30FC\u30EB\uFF08agy.allowRules\uFF09: ${allowRules.join(" ")}`, `MCP permission rules (agy.allowRules): ${allowRules.join(" ")}`)],
        ...access.notes
      ];
      let run;
      try {
        run = await runProcess("agy", [...args, invocation.prompt], {
          cwd: copy.dir,
          env: withoutGitLocalEnv(process.env),
          timeoutMs: invocation.timeoutMinutes * 60000 + KILL_GRACE_MS,
          onSpawn: invocation.onSpawn
        });
      } catch (error) {
        return notStarted(t(`agy \u3092\u8D77\u52D5\u3067\u304D\u307E\u305B\u3093: ${errorMessage(error)}`, `Cannot start agy: ${errorMessage(error)}`), accessNotes);
      }
      const judged = judgeAgyRun(run, invocation.timeoutMinutes, allowRules);
      return {
        commandLine: `(cd ${copy.dir}) ${describe(args)}`,
        process: run,
        notes: [...accessNotes, ...judged.notes],
        outcome: judged.outcome
      };
    } finally {
      await copy.remove();
    }
  }
};

// src/lib/reviewers/codex.ts
var buildCodexExecArgs = (input) => [
  "exec",
  "--ephemeral",
  "-s",
  "read-only",
  "-C",
  input.repoRoot,
  ...input.model === null ? [] : ["-m", input.model],
  ...input.reasoningEffort === null ? [] : ["-c", `model_reasoning_effort="${input.reasoningEffort}"`],
  "--output-schema",
  input.schemaPath,
  "-o",
  input.outputPath,
  "-"
];
var runCodexExec = (args, prompt, options) => runProcess("codex", args, {
  cwd: options.cwd,
  input: prompt,
  timeoutMs: options.timeoutMs,
  onSpawn: options.onSpawn
});
var codexReviewer = {
  id: "codex",
  run: async (invocation) => {
    const outputPath = `${invocation.filePrefix}.raw.json`;
    const args = buildCodexExecArgs({
      repoRoot: invocation.repoRoot,
      model: invocation.model,
      reasoningEffort: invocation.effort,
      schemaPath: invocation.schemaPath,
      outputPath
    });
    const commandLine = `codex ${args.join(" ")} < ${invocation.promptDisplayPath}`;
    let run;
    try {
      run = await runCodexExec(args, invocation.prompt, {
        cwd: invocation.repoRoot,
        timeoutMs: invocation.timeoutMinutes * 60000,
        onSpawn: invocation.onSpawn
      });
    } catch (error) {
      return {
        commandLine,
        process: null,
        notes: [],
        outcome: {
          ok: false,
          message: t(`codex \u3092\u8D77\u52D5\u3067\u304D\u307E\u305B\u3093: ${errorMessage(error)}`, `Cannot start codex: ${errorMessage(error)}`)
        }
      };
    }
    const failed = (message) => ({
      commandLine,
      process: run,
      notes: [],
      outcome: { ok: false, message }
    });
    if (run.timedOut) {
      return failed(t(`Codex \u306E\u30EC\u30D3\u30E5\u30FC\u3092 ${invocation.timeoutMinutes} \u5206\u3067\u6253\u3061\u5207\u308A\u307E\u3057\u305F`, `The Codex review timed out after ${invocation.timeoutMinutes} min`));
    }
    if (run.exitCode !== 0) {
      return failed(t(`codex exec \u304C\u5931\u6557\u3057\u307E\u3057\u305F\uFF08exit ${run.exitCode}\uFF09`, `codex exec failed (exit ${run.exitCode})`));
    }
    const text = await readTextIfExists(outputPath);
    if (text === null) {
      return failed(t("Codex \u306E\u6700\u7D42\u5FDC\u7B54\u30D5\u30A1\u30A4\u30EB\u304C\u3042\u308A\u307E\u305B\u3093", "Codex's final response file is missing"));
    }
    try {
      return {
        commandLine,
        process: run,
        notes: [],
        outcome: {
          ok: true,
          output: parseJsonWith(ReviewerOutputSchema, text, t("Codex \u306E\u6700\u7D42\u5FDC\u7B54", "Codex's final response"))
        }
      };
    } catch (error) {
      return failed(errorMessage(error));
    }
  }
};

// src/lib/reviewers/index.ts
var REVIEWERS = {
  codex: codexReviewer,
  agy: agyReviewer
};

// src/lib/reviewer-prompt.ts
var LANGUAGE_NAMES = { ja: "Japanese", en: "English" };
var PLACEHOLDER_PATTERN = /\{\{([A-Z_]+)\}\}/g;
var interpolateTemplate = (template, values) => template.replace(PLACEHOLDER_PATTERN, (placeholder, key) => {
  const value = values[key];
  if (value === undefined) {
    throw new Error(t(`\u96DB\u5F62\u306E\u5DEE\u3057\u8FBC\u307F\u5148\u306B\u5024\u304C\u3042\u308A\u307E\u305B\u3093: ${placeholder}`, `The template has a placeholder with no value: ${placeholder}`));
  }
  return value;
});
var renderScopeSection = (input) => {
  if (input.previousTree === null) {
    return [
      "First review. The target is every change in the working tree (including untracked files).",
      `- List of changed files: \`git diff --stat HEAD ${input.tree}\``,
      `- Changes: \`git diff HEAD ${input.tree}\``,
      `Tree \`${input.tree}\` is a snapshot of the working tree at the time of this request and is identical to the current working tree. You may read the files directly.`
    ].join(`
`);
  }
  return [
    `Review round ${input.round}. Look at the fixes made in response to the previous findings (the diff only).`,
    `- Diff for this round: \`git diff ${input.previousTree} ${input.tree}\` (from the snapshot at the previous review to now)`,
    `- All changes (for context): \`git diff HEAD ${input.tree}\``,
    'Limit findings in this round to this diff and to what the diff broke. Raise a previously rejected finding again only if you have evidence that refutes the reason for rejecting it. For findings marked "addressed (fixed)" in the previous round, check that the diff really fixes them, and raise them again if it does not.'
  ].join(`
`);
};
var renderProjectSection = (input) => {
  const lines = input.conventionFiles.length === 0 ? [
    "- No convention files (such as AGENTS.md or CLAUDE.md) were found. Treat the style of the existing code as the conventions."
  ] : [
    `- Convention files: ${input.conventionFiles.map((path) => `\`${path}\``).join(", ")}. Read them first and judge against them (also read the documents they refer to as needed).`
  ];
  lines.push(`- lint: ${input.lintCommand === null ? "not specified (follow the convention files if they say)" : `\`${input.lintCommand}\``}`, `- Tests: ${input.testCommand === null ? "not specified (follow the convention files if they say)" : `\`${input.testCommand}\``}`);
  return lines.join(`
`);
};
var stripFrontmatter = (markdown) => markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
var renderPreviousRoundSection = (entries) => {
  if (entries.length === 0) {
    return "There were no findings in the previous round.";
  }
  return entries.map(({ finding, disposition, note }) => {
    const location = `${finding.file}:${finding.line_start}-${finding.line_end}`;
    const noteText = note.trim() === "" ? "" : `: ${note.trim()}`;
    return `- ${finding.id} [${finding.severity}] ${finding.title} (${location} / reported by ${REVIEWER_LABELS[finding.reviewer]}) \u2192 ${DISPOSITION_LABELS[disposition]}${noteText}`;
  }).join(`
`);
};
var buildReviewerPrompt = (template, input) => interpolateTemplate(template, {
  RUN_ID: input.runId,
  ROUND: String(input.round),
  LANGUAGE: LANGUAGE_NAMES[input.language],
  REVIEWER_GUIDE: input.reviewerGuide.trim(),
  PROJECT: renderProjectSection(input),
  SCOPE: renderScopeSection(input),
  REQUEST: input.request.trim(),
  PREVIOUS: input.previousTree === null ? "None, because this is the first round." : renderPreviousRoundSection(input.previousRound)
});

// src/commands/request-review.ts
var usage = () => `Usage: ${scriptCommand("request-review")} [--run <run-id>] [--request <${t("\u4F9D\u983C\u66F8\u306E\u30D1\u30B9", "path to the review request")}>] [--model <model>] [--effort <none|minimal|low|medium|high|xhigh>] [--agy-model <model>] [--agy-effort <low|medium|high|xhigh|max>] [--agy-allow-rule <mcp(${t("\u30B5\u30FC\u30D0\u30FC/\u30C4\u30FC\u30EB", "server/tool")})>[,...]] [--skip-reviewer <${REVIEWER_IDS.join("|")}>[,...]] [--timeout-minutes <n>] [--max-rounds <n>]`;
var REVIEWABLE_PHASES = new Set([
  "implementing",
  "fixing",
  "review_failed",
  "ready_to_finish",
  "awaiting_confirmation"
]);
var isProcessAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
var alivePids = (pids, processAlive) => Object.entries(pids).filter((entry) => entry[1] !== undefined && processAlive(entry[1]));
var isStaleReviewing = (state, now, processAlive = isProcessAlive) => state.phase === "reviewing" && now.getTime() - Date.parse(state.updatedAt) > state.config.timeoutMinutes * 60000 && alivePids(state.reviewPids, processAlive).length === 0;
var minutesSince = (iso, now) => Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 60000));
var checkReviewRequest = (input) => {
  const { now, extendedMaxRounds, processAlive = isProcessAlive } = input;
  let state = input.state;
  if (extendedMaxRounds !== undefined) {
    if (extendedMaxRounds <= state.round)
      return {
        ok: false,
        message: t(`--max-rounds \u306F\u73FE\u5728\u306E\u30E9\u30A6\u30F3\u30C9 ${state.round} \u3088\u308A\u5927\u304D\u3044\u5024\u306B\u3057\u3066\u304F\u3060\u3055\u3044: ${extendedMaxRounds}`, `--max-rounds must be greater than the current round ${state.round}: ${extendedMaxRounds}`)
      };
    state = {
      ...state,
      config: { ...state.config, maxRounds: extendedMaxRounds }
    };
  }
  const resumable = state.phase === "max_rounds" && extendedMaxRounds !== undefined;
  const staleReviewing = isStaleReviewing(state, now, processAlive);
  if (!REVIEWABLE_PHASES.has(state.phase) && !resumable && !staleReviewing) {
    if (state.phase === "reviewing") {
      const alive = alivePids(state.reviewPids, processAlive);
      const pidNote = alive.length > 0 ? t(`${alive.map(([id, pid]) => `${id} \u306E pid ${pid}`).join("\u3001")} \u304C\u52D5\u3044\u3066\u3044\u307E\u3059\u3002`, `Still running: ${alive.map(([id, pid]) => `${id} (pid ${pid})`).join(", ")}. `) : "";
      return {
        ok: false,
        message: t(`Run ${state.runId} \u306F\u30EC\u30D3\u30E5\u30FC\u3092\u5B9F\u884C\u4E2D\u3067\u3059\uFF08\u958B\u59CB ${minutesSince(state.updatedAt, now)} \u5206\u524D\uFF09\u3002${pidNote}\u5B8C\u4E86\u3092\u5F85\u3063\u3066\u304F\u3060\u3055\u3044\u3002\u6253\u3061\u5207\u308A\u6642\u9593 ${state.config.timeoutMinutes} \u5206\u3092\u904E\u304E\u3001\u30EC\u30D3\u30E5\u30A2\u30FC\u304C\u3059\u3079\u3066\u7D42\u308F\u3063\u3066\u3044\u308C\u3070\u3001\u4E2D\u65AD\u3068\u307F\u306A\u3057\u3066\u540C\u3058\u30B3\u30DE\u30F3\u30C9\u3067\u518D\u5B9F\u884C\u3067\u304D\u307E\u3059`, `A review is running for Run ${state.runId} (started ${minutesSince(state.updatedAt, now)} min ago). ${pidNote}Wait for it to finish. Once the ${state.config.timeoutMinutes} min timeout has passed and every reviewer has exited, it is treated as interrupted and you can rerun the same command`)
      };
    }
    return {
      ok: false,
      message: t(`Run ${state.runId} \u306F\u300C${PHASE_LABELS[state.phase]}\u300D\uFF08${state.phase}\uFF09\u306E\u305F\u3081\u3001\u30EC\u30D3\u30E5\u30FC\u3092\u4F9D\u983C\u3067\u304D\u307E\u305B\u3093\u3002\u30E9\u30A6\u30F3\u30C9\u4E0A\u9650\u306B\u9054\u3057\u305F Run \u306F\u3001\u4F9D\u983C\u8005\u304C\u7D9A\u884C\u3092\u9078\u3093\u3060\u3068\u304D\u3060\u3051 --max-rounds <n> \u3067\u4E0A\u9650\u3092\u5897\u3084\u3057\u3066\u518D\u958B\u3067\u304D\u307E\u3059`, `A review cannot be requested for Run ${state.runId}: ${PHASE_LABELS[state.phase]} (${state.phase}). A Run that reached the round limit can be resumed by raising the limit with --max-rounds <n>, only when the user chose to continue`)
    };
  }
  const round = state.round + 1;
  if (round > state.config.maxRounds)
    return {
      ok: false,
      message: t(`\u6700\u5927\u30E9\u30A6\u30F3\u30C9\u6570 ${state.config.maxRounds} \u306B\u9054\u3057\u3066\u3044\u307E\u3059\u3002\u6B8B\u3063\u305F\u6240\u898B\u3068\u5BFE\u5FDC\u3092\u4F9D\u983C\u8005\u306B\u5831\u544A\u3057\u3066\u304F\u3060\u3055\u3044`, `The maximum of ${state.config.maxRounds} rounds has been reached. Report the remaining findings and their dispositions to the user`)
    };
  return { ok: true, state, round, staleReviewing };
};
var readRunText = async (workDir, runId, fileName) => {
  const text = await readTextIfExists(runFilePath(workDir, runId, fileName));
  if (text === null) {
    throw new Error(t(`\u30D5\u30A1\u30A4\u30EB\u304C\u3042\u308A\u307E\u305B\u3093: ${runFileDisplayPath(runId, fileName)}`, `File not found: ${runFileDisplayPath(runId, fileName)}`));
  }
  return text;
};
var loadPreviousRound = async (workDir, runId, round) => {
  const resultName = roundFileName(round, "result.json");
  const dispositionsName = roundFileName(round, "dispositions.json");
  const result = parseJsonWith(ReviewResultSchema, await readRunText(workDir, runId, resultName), runFileDisplayPath(runId, resultName));
  const dispositions = parseJsonWith(DispositionsFileSchema, await readRunText(workDir, runId, dispositionsName), runFileDisplayPath(runId, dispositionsName));
  const byId = new Map(dispositions.items.map((item) => [item.id, item]));
  return result.findings.map((finding) => {
    const item = byId.get(finding.id);
    if (!item) {
      throw new Error(t(`${runFileDisplayPath(runId, dispositionsName)} \u306B ${finding.id} \u306E\u5BFE\u5FDC\u304C\u3042\u308A\u307E\u305B\u3093`, `${runFileDisplayPath(runId, dispositionsName)} has no disposition for ${finding.id}`));
    }
    return { finding, disposition: item.disposition, note: item.note };
  });
};
var renderNextStep = (state, round) => [
  t("### \u6B21\u306E\u5DE5\u7A0B", "### Next step"),
  t("1. \u5404\u6240\u898B\u3092\u73FE\u7269\uFF08\u30B3\u30FC\u30C9\u30FBgit diff\u30FB\u30C6\u30B9\u30C8\u306E\u5B9F\u884C\uFF09\u3067\u691C\u8A3C\u3057\u3001addressed / rejected / out_of_scope \u306B\u5206\u3051\u308B\uFF08\u6240\u898B\u306E\u4E3B\u5F35\u3092\u305D\u306E\u307E\u307E\u4FE1\u3058\u305A\u3001\u5374\u4E0B\u3082\u63A8\u6E2C\u3067\u3057\u306A\u3044\uFF09", "1. Check each finding against the actual code, git diff and test runs, and classify it as addressed / rejected / out_of_scope (do not take its claims at face value, and do not reject on a guess)"),
  t(`2. out_of_scope \u306B\u3059\u308B\u6240\u898B\u306F\u3001\u5148\u306B ${state.config.outOfScopeFile} \u306E\u4E00\u89A7\u3078\u3001\u767A\u898B\u5143\u300Creview-loop ${state.runId} <\u6240\u898B ID>\u300D\u306E\u884C\u3092\u8FFD\u8A18\u3059\u308B\uFF08\u30D5\u30A1\u30A4\u30EB\u304C\u7121\u3051\u308C\u3070 record-dispositions \u304C\u96DB\u5F62\u3092\u4F5C\u308B\uFF09`, `2. For a finding you mark out_of_scope, first add a row to the list in ${state.config.outOfScopeFile} whose source column is "review-loop ${state.runId} <finding ID>" (if the file does not exist, record-dispositions creates it from a template)`),
  t(`3. \u5BFE\u5FDC\u8868\u3092 ${runFileDisplayPath(state.runId, roundFileName(round, "dispositions.json"))} \u306B\u66F8\u304D\u3001${scriptCommand("record-dispositions")} --run ${state.runId} \u3092\u5B9F\u884C\u3059\u308B\uFF08\u6240\u898B 0 \u4EF6\u306A\u3089 --none\uFF09\u3002note \u306F${LANGUAGE_LABELS[state.config.language]}\u3067\u66F8\u304F`, `3. Write the disposition table to ${runFileDisplayPath(state.runId, roundFileName(round, "dispositions.json"))} and run ${scriptCommand("record-dispositions")} --run ${state.runId} (with --none if there are no findings). Write the notes in ${LANGUAGE_LABELS[state.config.language]}`)
].join(`
`);
var fileExists = async (path) => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};
var resolveRoundReviewers = (configured, skipped) => {
  const unknown = skipped.filter((id) => !configured.includes(id));
  if (unknown.length > 0) {
    throw new Error(t(`--skip-reviewer \u306B\u3001\u3053\u306E Run \u306E\u30EC\u30D3\u30E5\u30A2\u30FC\uFF08${configured.join(", ")}\uFF09\u3067\u306A\u3044\u3082\u306E\u304C\u3042\u308A\u307E\u3059: ${unknown.join(", ")}`, `--skip-reviewer contains something that is not a reviewer of this Run (${configured.join(", ")}): ${unknown.join(", ")}`));
  }
  const reviewers = configured.filter((id) => !skipped.includes(id));
  if (reviewers.length === 0) {
    throw new Error(t("--skip-reviewer \u3067\u30EC\u30D3\u30E5\u30A2\u30FC\u3092\u5168\u54E1\u5916\u3059\u3053\u3068\u306F\u3067\u304D\u307E\u305B\u3093\u3002\u30EC\u30D3\u30E5\u30FC\u7121\u3057\u3067\u9032\u3081\u308B\u306A\u3089\u3001Run \u3092 --abort \u3057\u3066\u30EB\u30FC\u30D7\u306E\u5916\u3067\u30B3\u30DF\u30C3\u30C8\u3057\u3066\u304F\u3060\u3055\u3044", "--skip-reviewer cannot skip every reviewer. To go on without a review, abort the Run with --abort and commit outside the loop"));
  }
  return reviewers;
};
var addAgyAllowRules = (state, rules) => {
  if (rules === undefined)
    return state;
  if (!state.config.reviewers.includes("agy")) {
    throw new Error(t(`--agy-allow-rule \u306F agy \u304C\u30EC\u30D3\u30E5\u30A2\u30FC\u306E Run \u3067\u3060\u3051\u4F7F\u3048\u307E\u3059\uFF08\u3053\u306E Run \u306E\u30EC\u30D3\u30E5\u30A2\u30FC: ${state.config.reviewers.join(", ")}\uFF09`, `--agy-allow-rule can only be used in a Run that has agy as a reviewer (reviewers of this Run: ${state.config.reviewers.join(", ")})`));
  }
  const { agy } = state.config;
  return {
    ...state,
    config: {
      ...state.config,
      agy: { ...agy, allowRules: [...new Set([...agy.allowRules, ...rules])] }
    }
  };
};
var isReusableRun = (run, expected) => run.reviewer === expected.reviewer && run.tree === expected.tree && run.previousTree === expected.previousTree && run.model === expected.model && run.effort === expected.effort;
var readReusableRun = async (path, expected) => {
  const text = await readTextIfExists(path);
  if (text === null)
    return null;
  try {
    const run = parseJsonWith(ReviewerRunSchema, text, path);
    return isReusableRun(run, expected) ? run : null;
  } catch {
    return null;
  }
};
var renderLog = (attempt, elapsedSeconds) => [
  `$ ${attempt.commandLine}`,
  attempt.process === null ? t(`\u8D77\u52D5\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F elapsed=${elapsedSeconds}s`, `could not start elapsed=${elapsedSeconds}s`) : `exit=${attempt.process.exitCode} timedOut=${attempt.process.timedOut} elapsed=${elapsedSeconds}s`,
  t(`\u7D50\u679C: ${attempt.outcome.ok ? "\u6210\u529F" : `\u5931\u6557: ${attempt.outcome.message}`}`, `Result: ${attempt.outcome.ok ? "success" : `failure: ${attempt.outcome.message}`}`),
  ...attempt.notes,
  "",
  "--- stderr ---",
  attempt.process?.stderr ?? "",
  "--- stdout ---",
  attempt.process?.stdout ?? "",
  ""
].join(`
`);
var roundReviewerConfig = (config, values) => ({
  codex: {
    model: values.get("--model") ?? config.codex.model,
    reasoningEffort: parseReasoningEffort(values.get("--effort")) ?? config.codex.reasoningEffort
  },
  agy: {
    ...config.agy,
    model: values.get("--agy-model") ?? config.agy.model,
    effort: parseAgyEffort(values.get("--agy-effort")) ?? config.agy.effort
  }
});
var main = async (args) => {
  const { values } = parseFlags(args, {
    valueFlags: [
      "--run",
      "--request",
      "--model",
      "--effort",
      "--agy-model",
      "--agy-effort",
      "--agy-allow-rule",
      "--skip-reviewer",
      "--timeout-minutes",
      "--max-rounds"
    ],
    usage: usage()
  });
  const { root, workDir } = await resolveWorkspace();
  const now = new Date;
  const checked = checkReviewRequest({
    state: await resolveRunState(values.get("--run"), workDir),
    now,
    extendedMaxRounds: parsePositiveInteger(values.get("--max-rounds"), "--max-rounds")
  });
  if (!checked.ok)
    throw new Error(checked.message);
  let state = addAgyAllowRules(checked.state, parseAgyAllowRules(values.get("--agy-allow-rule")));
  const { round, staleReviewing } = checked;
  const reviewerIds = resolveRoundReviewers(state.config.reviewers, parseReviewerList(values.get("--skip-reviewer"), "--skip-reviewer") ?? []);
  const reviewerConfig = roundReviewerConfig(state.config, values);
  if (staleReviewing) {
    console.log(t(`\u6CE8\u610F: \u524D\u56DE\u306E\u30EC\u30D3\u30E5\u30FC\u304C reviewing \u306E\u307E\u307E\u6253\u3061\u5207\u308A\u6642\u9593\uFF08${state.config.timeoutMinutes} \u5206\uFF09\u3092\u904E\u304E\u3001\u30EC\u30D3\u30E5\u30A2\u30FC\u3082\u7D42\u308F\u3063\u3066\u3044\u307E\u3057\u305F\uFF08\u958B\u59CB ${minutesSince(state.updatedAt, now)} \u5206\u524D\uFF09\u3002\u4E2D\u65AD\u3068\u307F\u306A\u3057\u3066\u518D\u5B9F\u884C\u3057\u307E\u3059`, `Warning: the previous review was still marked as reviewing after the timeout (${state.config.timeoutMinutes} min), and its reviewers had exited (started ${minutesSince(state.updatedAt, now)} min ago). Treating it as interrupted and rerunning`));
  }
  const git = createGitRunner(root);
  const tree = await snapshotWorkingTree(git);
  if (!await hasDiff(git, "HEAD", tree)) {
    throw new Error(t("\u30EC\u30D3\u30E5\u30FC\u5BFE\u8C61\u306E\u5909\u66F4\u304C\u3042\u308A\u307E\u305B\u3093\uFF08HEAD \u3068\u4F5C\u696D\u30C4\u30EA\u30FC\u304C\u540C\u3058\u5185\u5BB9\u3067\u3059\uFF09", "There are no changes to review (the working tree is the same as HEAD)"));
  }
  const previousTree = round === 1 ? null : state.snapshots[String(state.round)] ?? null;
  if (round > 1 && previousTree === null) {
    throw new Error(t(`\u30E9\u30A6\u30F3\u30C9 ${state.round} \u306E\u30B9\u30CA\u30C3\u30D7\u30B7\u30E7\u30C3\u30C8\u304C\u72B6\u614B\u30D5\u30A1\u30A4\u30EB\u306B\u3042\u308A\u307E\u305B\u3093`, `The state file has no snapshot for round ${state.round}`));
  }
  if (previousTree !== null && !await hasDiff(git, previousTree, tree)) {
    throw new Error(t("\u524D\u56DE\u306E\u30EC\u30D3\u30E5\u30FC\u304B\u3089\u4F5C\u696D\u30C4\u30EA\u30FC\u306B\u5909\u66F4\u304C\u3042\u308A\u307E\u305B\u3093\u3002\u5BFE\u5FDC\u8868\u3067 addressed \u306B\u3057\u305F\u6240\u898B\u306E\u4FEE\u6B63\u304C\u5165\u3063\u3066\u3044\u308B\u304B\u78BA\u8A8D\u3057\u3066\u304F\u3060\u3055\u3044", "The working tree has not changed since the previous review. Check that the fixes for the findings marked addressed are in place"));
  }
  const defaultRequestName = roundFileName(1, "request.md");
  const requestArg = values.get("--request");
  const requestPath = requestArg === undefined ? runFilePath(workDir, state.runId, defaultRequestName) : resolveRepoPath(root, requestArg);
  const requestText = await readTextIfExists(requestPath);
  if (requestText === null) {
    throw new Error(t(`\u4F9D\u983C\u66F8\u304C\u3042\u308A\u307E\u305B\u3093: ${requestPath}\u3002write-review-request \u30B9\u30AD\u30EB\u3092 --out ${runFileDisplayPath(state.runId, defaultRequestName)} --language ${state.config.language} \u3067\u5B9F\u884C\u3057\u3066\u304F\u3060\u3055\u3044`, `The review request is missing: ${requestPath}. Run the write-review-request skill with --out ${runFileDisplayPath(state.runId, defaultRequestName)} --language ${state.config.language}`));
  }
  const request = requestText.trim();
  if (request === "") {
    throw new Error(t(`\u4F9D\u983C\u66F8\u304C\u7A7A\u3067\u3059: ${requestPath}`, `The review request is empty: ${requestPath}`));
  }
  const previousRound = previousTree === null ? [] : await loadPreviousRound(workDir, state.runId, state.round);
  const prompt = buildReviewerPrompt(reviewer_prompt_default, {
    runId: state.runId,
    round,
    tree,
    previousTree,
    request,
    previousRound,
    reviewerGuide: stripFrontmatter(SKILL_default),
    conventionFiles: await resolveConventionFiles(state.config, (path) => fileExists(join6(root, path))),
    language: state.config.language,
    lintCommand: state.config.lintCommand,
    testCommand: state.config.testCommand
  });
  const promptName = roundFileName(round, "prompt.md");
  await writeText(runFilePath(workDir, state.runId, promptName), prompt);
  const schemaPath = runFilePath(workDir, state.runId, "review-result.schema.json");
  await writeJson(schemaPath, review_result_schema_default);
  const timeoutMinutes = parsePositiveInteger(values.get("--timeout-minutes"), "--timeout-minutes") ?? state.config.timeoutMinutes;
  const outputName = (id) => roundFileName(round, `${id}.output.json`);
  const logName = (id) => roundFileName(round, `${id}.log`);
  const reused = new Map;
  for (const id of reviewerIds) {
    const run = await readReusableRun(runFilePath(workDir, state.runId, outputName(id)), { reviewer: id, tree, previousTree, ...reviewerSettings(reviewerConfig, id) });
    if (run !== null)
      reused.set(id, run);
  }
  const pending = reviewerIds.filter((id) => !reused.has(id));
  state = await writeRunState({
    ...state,
    phase: "reviewing",
    lastError: null,
    reviewPids: {},
    config: { ...state.config, timeoutMinutes }
  }, workDir);
  let stateWrites = Promise.resolve();
  const updateState = (update) => {
    const next = stateWrites.then(async () => {
      state = await writeRunState(update(state), workDir);
    });
    stateWrites = next.catch(() => {});
    return next;
  };
  const fail = async (message) => {
    await stateWrites;
    await writeRunState({ ...state, phase: "review_failed", lastError: message, reviewPids: {} }, workDir);
    throw new Error(t(`${message}
\u539F\u56E0\u3092\u78BA\u304B\u3081\u3066\u304B\u3089\u5BFE\u51E6\u3057\u3066\u304F\u3060\u3055\u3044\u3002\u4E0A\u306E\u7406\u7531\u306B\u5BFE\u51E6\u304C\u66F8\u304B\u308C\u3066\u3044\u306A\u3051\u308C\u3070\u3001\u540C\u3058\u30B3\u30DE\u30F3\u30C9\u3067\u518D\u5B9F\u884C\u3059\u308B\u304B\u3001\u4F9D\u983C\u8005\u306B\u5831\u544A\u3057\u307E\u3059\uFF08\u6210\u529F\u3057\u305F\u30EC\u30D3\u30E5\u30A2\u30FC\u306E\u7D50\u679C\u306F\u3001\u4F5C\u696D\u30C4\u30EA\u30FC\u3092\u5909\u3048\u306A\u3051\u308C\u3070\u518D\u5B9F\u884C\u3067\u4F7F\u3044\u56DE\u3057\u307E\u3059\uFF09`, `${message}
Find the cause before acting. If the reason above does not say what to do, rerun the same command or report to the user (results from reviewers that succeeded are reused in a rerun as long as the working tree does not change)`));
  };
  console.log(t(`\u30EC\u30D3\u30E5\u30FC\u3092\u4F9D\u983C\u3057\u307E\u3059\uFF08Run ${state.runId} / \u30E9\u30A6\u30F3\u30C9 ${round} / \u6253\u3061\u5207\u308A ${timeoutMinutes} \u5206\uFF09`, `Requesting a review (Run ${state.runId} / round ${round} / timeout ${timeoutMinutes} min)`));
  for (const id of reviewerIds) {
    console.log(`- ${describeReviewerConfig(reviewerConfig, id)}${reused.has(id) ? t(": \u524D\u56DE\u306E\u6210\u529F\u3057\u305F\u7D50\u679C\u3092\u4F7F\u3044\u56DE\u3059", ": reusing the previous successful result") : ""}`);
  }
  if (pending.includes("agy") && state.config.agy.allowRules.length > 0) {
    console.log(t(`- agy \u306B\u6E21\u3059\u8A31\u53EF\u30EB\u30FC\u30EB: ${state.config.agy.allowRules.join(", ")}`, `- Permission rules passed to agy: ${state.config.agy.allowRules.join(", ")}`));
  }
  const skipped = state.config.reviewers.filter((id) => !reviewerIds.includes(id));
  if (skipped.length > 0) {
    console.log(t(`- \u4ECA\u56DE\u306F\u5916\u3059: ${skipped.map((id) => REVIEWER_LABELS[id]).join("\u3001")}`, `- Skipped this time: ${skipped.map((id) => REVIEWER_LABELS[id]).join(", ")}`));
  }
  const attempts = await Promise.all(pending.map(async (id) => {
    const { model, effort } = reviewerSettings(reviewerConfig, id);
    const startedAt = Date.now();
    let attempt;
    try {
      attempt = await REVIEWERS[id].run({
        repoRoot: root,
        git,
        tree,
        prompt,
        promptDisplayPath: runFileDisplayPath(state.runId, promptName),
        schemaPath,
        filePrefix: runFilePath(workDir, state.runId, roundFileName(round, id)),
        model,
        effort,
        timeoutMinutes,
        agy: {
          readPaths: state.config.agy.readPaths,
          linkPaths: state.config.agy.linkPaths,
          allowRules: state.config.agy.allowRules
        },
        onSpawn: (pid) => updateState((current) => ({
          ...current,
          reviewPids: { ...current.reviewPids, [id]: pid }
        }))
      });
    } catch (error) {
      attempt = {
        commandLine: id,
        process: null,
        notes: [],
        outcome: { ok: false, message: errorMessage(error) }
      };
    }
    const elapsedSeconds = Math.round((Date.now() - startedAt) / 1000);
    let logError = null;
    try {
      await writeText(runFilePath(workDir, state.runId, logName(id)), renderLog(attempt, elapsedSeconds));
    } catch (error) {
      logError = t(`\u30ED\u30B0\u3092\u66F8\u3051\u307E\u305B\u3093: ${errorMessage(error)}`, `cannot write the log: ${errorMessage(error)}`);
    }
    if (!attempt.outcome.ok) {
      return { id, ok: false, message: attempt.outcome.message };
    }
    const run = {
      reviewer: id,
      tree,
      previousTree,
      model,
      effort,
      reviewedAt: new Date().toISOString(),
      elapsedSeconds,
      output: attempt.outcome.output
    };
    await writeJson(runFilePath(workDir, state.runId, outputName(id)), run);
    if (logError !== null)
      console.log(t(`\u6CE8\u610F: ${REVIEWER_LABELS[id]} \u306E${logError}`, `Warning: ${REVIEWER_LABELS[id]}: ${logError}`));
    return { id, ok: true, run };
  }));
  const failures = attempts.filter((attempt) => !attempt.ok);
  if (failures.length > 0) {
    return fail([
      t(`\u30EC\u30D3\u30E5\u30FC\u306B\u5931\u6557\u3057\u305F\u30EC\u30D3\u30E5\u30A2\u30FC\u304C\u3042\u308A\u307E\u3059\uFF08\u30E9\u30A6\u30F3\u30C9 ${round}\uFF09:`, `Some reviewers failed (round ${round}):`),
      ...failures.map((failure) => t(`- ${REVIEWER_LABELS[failure.id]}: ${failure.message}\uFF08\u30ED\u30B0: ${runFileDisplayPath(state.runId, logName(failure.id))}\uFF09`, `- ${REVIEWER_LABELS[failure.id]}: ${failure.message} (log: ${runFileDisplayPath(state.runId, logName(failure.id))})`))
    ].join(`
`));
  }
  if (await snapshotWorkingTree(git) !== tree) {
    return fail(t("\u30EC\u30D3\u30E5\u30FC\u4E2D\u306B\u4F5C\u696D\u30C4\u30EA\u30FC\u304C\u5909\u308F\u308A\u307E\u3057\u305F\u3002\u30EC\u30D3\u30E5\u30FC\u306E\u9593\u306F\u4F5C\u696D\u30C4\u30EA\u30FC\u3092\u5909\u3048\u305A\u306B\u3001\u540C\u3058\u30B3\u30DE\u30F3\u30C9\u3067\u518D\u5B9F\u884C\u3057\u3066\u304F\u3060\u3055\u3044", "The working tree changed during the review. Rerun the same command, and do not change the working tree while the review is running"));
  }
  const runs = reviewerIds.map((id) => {
    const run = reused.get(id) ?? attempts.find((attempt) => attempt.id === id && attempt.ok)?.run;
    if (run === undefined)
      throw new Error(t(`${id} \u306E\u7D50\u679C\u304C\u3042\u308A\u307E\u305B\u3093`, `No result for ${id}`));
    return run;
  });
  const result = mergeReviewerRuns(runs, {
    runId: state.runId,
    round,
    tree,
    previousTree,
    reviewedAt: new Date().toISOString()
  });
  await writeJson(runFilePath(workDir, state.runId, roundFileName(round, "result.json")), result);
  await stateWrites;
  await writeRunState({
    ...state,
    phase: "triaging",
    round,
    snapshots: { ...state.snapshots, [String(round)]: tree },
    reviewPids: {},
    lastError: null
  }, workDir);
  const elapsed = runs.map((run) => t(`${REVIEWER_LABELS[run.reviewer]} ${run.elapsedSeconds} \u79D2`, `${REVIEWER_LABELS[run.reviewer]} ${run.elapsedSeconds} s`)).join(" / ");
  console.log(t(`\u30EC\u30D3\u30E5\u30FC\u304C\u7D42\u308F\u308A\u307E\u3057\u305F\uFF08\u6240\u8981 ${elapsed}\uFF09`, `The review is done (took ${elapsed})`));
  console.log("");
  console.log(renderReviewResult(result));
  console.log("");
  console.log(renderNextStep(state, round));
};

// src/lib/run-main.ts
import { join as join7 } from "path";
var detectLanguage = async (args, cwd) => {
  const index = args.indexOf("--language");
  const fromArgs = index === -1 ? undefined : args[index + 1];
  if (isLanguage(fromArgs))
    return fromArgs;
  try {
    const root = await findRepoRoot(cwd);
    const text = root === null ? null : await readTextIfExists(join7(root, PROJECT_CONFIG_PATH));
    const language = text === null ? undefined : JSON.parse(text)?.language;
    return isLanguage(language) ? language : DEFAULT_LANGUAGE;
  } catch {
    return DEFAULT_LANGUAGE;
  }
};
var runMain = async (main) => {
  const args = process.argv.slice(2);
  try {
    setLanguage(await detectLanguage(args, process.cwd()));
    await main(args);
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 1;
  }
};

// src/bin/request-review.ts
await runMain(main);
