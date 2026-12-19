// @bun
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

// src/lib/git.ts
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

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
  const dir = await mkdtemp(join(tmpdir(), "review-loop-index-"));
  const env = { GIT_INDEX_FILE: join(dir, "index") };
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
import { readdir } from "fs/promises";
import { isAbsolute, join as join3 } from "path";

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

// src/lib/config.ts
import { join as join2 } from "path";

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
  const text = await readTextIfExists(join2(repoRoot, PROJECT_CONFIG_PATH));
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

// src/commands/finish-run.ts
var usage = () => `Usage: ${scriptCommand("finish-run")} [--run <run-id>] [--message-file <path>] [--commit] [--abort]`;
var SUBJECT_MAX_LENGTH = 72;
var validateCommitMessage = (message) => {
  const problems = [];
  const lines = message.replace(/\r\n/g, `
`).split(`
`);
  const subject = lines[0]?.trim() ?? "";
  if (subject === "") {
    problems.push(t("\u4EF6\u540D\uFF081 \u884C\u76EE\uFF09\u304C\u7A7A\u3067\u3059", "The subject (first line) is empty"));
  }
  if (subject.length > SUBJECT_MAX_LENGTH) {
    problems.push(t(`\u4EF6\u540D\u304C ${SUBJECT_MAX_LENGTH} \u6587\u5B57\u3092\u8D85\u3048\u3066\u3044\u307E\u3059\uFF08${subject.length} \u6587\u5B57\uFF09`, `The subject is longer than ${SUBJECT_MAX_LENGTH} characters (${subject.length})`));
  }
  if (lines.length > 1 && lines[1]?.trim() !== "") {
    problems.push(t("\u4EF6\u540D\u3068\u672C\u6587\u306E\u9593\u306B\u7A7A\u884C\u304C\u5FC5\u8981\u3067\u3059", "A blank line is required between the subject and the body"));
  }
  return problems;
};
var isOnlyOutOfScopeRecordChange = (changedPaths, outOfScopeFile) => changedPaths.length > 0 && changedPaths.every((path) => path === outOfScopeFile);
var isAppendOnlyChange = (before, after) => after.length > before.length && after.startsWith(before);
var checkFinishable = (input) => {
  const canFinish = input.phase === "ready_to_finish" || input.phase === "awaiting_confirmation" && input.commit;
  if (!canFinish)
    return t(`Run ${input.runId} \u306F\u300C${PHASE_LABELS[input.phase]}\u300D\uFF08${input.phase}\uFF09\u306E\u305F\u3081\u7DE0\u3081\u3089\u308C\u307E\u305B\u3093\u3002\u5BFE\u5FDC\u3059\u3079\u304D\u6240\u898B\u304C\u7121\u304F\u306A\u3063\u305F\uFF08ready_to_finish\uFF09\u5F8C\u306B\u5B9F\u884C\u3057\u3066\u304F\u3060\u3055\u3044`, `Run ${input.runId} cannot be finished yet: ${PHASE_LABELS[input.phase]} (${input.phase}). Run this after no findings need action (ready_to_finish)`);
  if (input.commit && !input.autoCommit && input.phase !== "awaiting_confirmation")
    return t("autoCommit=false \u306E Run \u306F\u78BA\u8A8D\u5F85\u3061\u3092\u7D4C\u305A\u306B\u30B3\u30DF\u30C3\u30C8\u3067\u304D\u307E\u305B\u3093\u3002\u5148\u306B --commit \u7121\u3057\u3067\u5B9F\u884C\u3057\u3001\u4F9D\u983C\u8005\u306E\u627F\u8A8D\u3092\u5F97\u3066\u304F\u3060\u3055\u3044", "A Run with autoCommit=false cannot commit without waiting for confirmation. Run this without --commit first and get the user's approval");
  return null;
};
var stageReviewedTree = async (git, tree) => {
  await runGitOrThrow(git, ["add", "-A"]);
  const stagedTree = await writeIndexTree(git);
  if (stagedTree !== tree) {
    throw new Error(t(`\u30B9\u30C6\u30FC\u30B8\u3057\u305F\u5185\u5BB9\uFF08${stagedTree.slice(0, 12)}\uFF09\u304C\u30EC\u30D3\u30E5\u30FC\u6E08\u307F\u306E\u30C4\u30EA\u30FC\uFF08${tree.slice(0, 12)}\uFF09\u3068\u4E00\u81F4\u3057\u306A\u3044\u305F\u3081\u3001\u30B3\u30DF\u30C3\u30C8\u3092\u4E2D\u6B62\u3057\u307E\u3057\u305F\u3002git add -f \u3067\u8FFD\u52A0\u3055\u308C\u305F\u7121\u8996\u30D5\u30A1\u30A4\u30EB\u306A\u3069\u3001\u30B9\u30CA\u30C3\u30D7\u30B7\u30E7\u30C3\u30C8\u306B\u542B\u307E\u308C\u306A\u3044\u5185\u5BB9\u304C index \u306B\u3042\u308A\u307E\u3059\u3002git status \u3067\u78BA\u304B\u3081\u3066 index \u304B\u3089\u5916\u3057\u3001\u518D\u5B9F\u884C\u3057\u3066\u304F\u3060\u3055\u3044\uFF08git add -A \u306F\u5B9F\u884C\u6E08\u307F\u3067\u3059\uFF09`, `The commit was cancelled because the staged content (${stagedTree.slice(0, 12)}) does not match the reviewed tree (${tree.slice(0, 12)}). The index contains something that is not in the snapshot, such as an ignored file added with git add -f. Check with git status, remove it from the index, and run this again (git add -A has already been run)`));
  }
};
var describePushState = (upstream, headAfter) => upstream.exitCode !== 0 ? t("upstream \u304C\u672A\u8A2D\u5B9A\u306E\u305F\u3081 push \u306E\u78BA\u8A8D\u306F\u3067\u304D\u307E\u305B\u3093", "cannot check, because no upstream is set") : upstream.stdout.trim() === headAfter ? t("push \u6E08\u307F\uFF08upstream \u304C HEAD \u3068\u4E00\u81F4\uFF09", "pushed (upstream matches HEAD)") : t(`upstream\uFF08${upstream.stdout.trim().slice(0, 12)}\uFF09\u304C HEAD \u3068\u4E00\u81F4\u3057\u307E\u305B\u3093\u3002push \u3055\u308C\u3066\u3044\u306A\u3044\u53EF\u80FD\u6027\u304C\u3042\u308A\u307E\u3059\u3002git status -sb \u3067\u78BA\u304B\u3081\u3066\u304F\u3060\u3055\u3044`, `upstream (${upstream.stdout.trim().slice(0, 12)}) does not match HEAD. The commit may not have been pushed. Check with git status -sb`);
var main = async (args) => {
  const { values, switches } = parseFlags(args, {
    valueFlags: ["--run", "--message-file"],
    switchFlags: ["--commit", "--abort"],
    usage: usage()
  });
  const { root, workDir } = await resolveWorkspace();
  const state = await resolveRunState(values.get("--run"), workDir);
  if (switches.has("--abort")) {
    if (switches.has("--commit"))
      throw new Error(usage());
    if (TERMINAL_PHASES.has(state.phase)) {
      throw new Error(t(`Run ${state.runId} \u306F\u65E2\u306B\u300C${PHASE_LABELS[state.phase]}\u300D\u3067\u3059`, `Run ${state.runId} is already ${PHASE_LABELS[state.phase]}`));
    }
    await writeRunState({ ...state, phase: "aborted" }, workDir);
    console.log(t(`Run ${state.runId} \u3092\u4E2D\u6B62\u3057\u307E\u3057\u305F\u3002\u4F5C\u696D\u30C4\u30EA\u30FC\u306F\u305D\u306E\u307E\u307E\u3067\u3059\uFF08${runFileDisplayPath(state.runId, "")} \u306E\u8A3C\u8DE1\u3082\u6B8B\u308A\u307E\u3059\uFF09`, `Aborted Run ${state.runId}. The working tree is unchanged (the records in ${runFileDisplayPath(state.runId, "")} are kept too)`));
    return;
  }
  const commit = switches.has("--commit");
  const notFinishable = checkFinishable({
    runId: state.runId,
    phase: state.phase,
    commit,
    autoCommit: state.config.autoCommit
  });
  if (notFinishable !== null)
    throw new Error(notFinishable);
  const messageName = "commit-message.txt";
  const messageArg = values.get("--message-file");
  const messagePath = messageArg === undefined ? runFilePath(workDir, state.runId, messageName) : resolveRepoPath(root, messageArg);
  const message = await readTextIfExists(messagePath);
  if (message === null) {
    throw new Error(t(`\u30B3\u30DF\u30C3\u30C8\u30E1\u30C3\u30BB\u30FC\u30B8\u304C\u3042\u308A\u307E\u305B\u3093: ${messagePath}\u3002review-loop \u30B9\u30AD\u30EB\u306E\u300C\u30B3\u30DF\u30C3\u30C8\u30E1\u30C3\u30BB\u30FC\u30B8\u306E\u66F8\u304D\u65B9\u300D\u306B\u5F93\u3063\u3066\u66F8\u304D\u3001${runFileDisplayPath(state.runId, messageName)} \u306B\u4FDD\u5B58\u3057\u3066\u304F\u3060\u3055\u3044`, `The commit message is missing: ${messagePath}. Write it following the "\u30B3\u30DF\u30C3\u30C8\u30E1\u30C3\u30BB\u30FC\u30B8\u306E\u66F8\u304D\u65B9" (how to write commit messages) section of the review-loop skill and save it to ${runFileDisplayPath(state.runId, messageName)}`));
  }
  const problems = validateCommitMessage(message);
  if (problems.length > 0) {
    throw new Error([
      t("\u30B3\u30DF\u30C3\u30C8\u30E1\u30C3\u30BB\u30FC\u30B8\u306B\u554F\u984C\u304C\u3042\u308A\u307E\u3059:", "The commit message has problems:"),
      ...problems.map((p) => `- ${p}`)
    ].join(`
`));
  }
  const outOfScopeFile = state.config.outOfScopeFile;
  const git = createGitRunner(root);
  const reviewedTree = state.snapshots[String(state.round)];
  if (!reviewedTree) {
    throw new Error(t(`\u30E9\u30A6\u30F3\u30C9 ${state.round} \u306E\u30B9\u30CA\u30C3\u30D7\u30B7\u30E7\u30C3\u30C8\u304C\u72B6\u614B\u30D5\u30A1\u30A4\u30EB\u306B\u3042\u308A\u307E\u305B\u3093`, `The state file has no snapshot for round ${state.round}`));
  }
  const tree = await snapshotWorkingTree(git);
  let reviewNote;
  if (tree === reviewedTree) {
    reviewNote = t("\u30EC\u30D3\u30E5\u30FC\u6E08\u307F\u306E\u5185\u5BB9\u3068\u4F5C\u696D\u30C4\u30EA\u30FC\u306F\u4E00\u81F4\u3057\u3066\u3044\u307E\u3059\u3002", "The working tree matches the reviewed content. ");
  } else {
    const changedPaths = await listChangedPaths(git, reviewedTree, tree);
    if (!isOnlyOutOfScopeRecordChange(changedPaths, outOfScopeFile)) {
      throw new Error(t(`\u30EC\u30D3\u30E5\u30FC\u5F8C\u306B\u4F5C\u696D\u30C4\u30EA\u30FC\u304C\u5909\u308F\u3063\u3066\u3044\u307E\u3059\uFF08${changedPaths.join(", ")}\uFF09\u3002${scriptCommand("request-review")} --run ${state.runId} \u3067\u5909\u66F4\u5206\u3092\u518D\u30EC\u30D3\u30E5\u30FC\u3057\u3066\u304F\u3060\u3055\u3044`, `The working tree changed after the review (${changedPaths.join(", ")}). Have the changes reviewed again with ${scriptCommand("request-review")} --run ${state.runId}`));
    }
    const before = await readTreeFile(git, reviewedTree, outOfScopeFile) ?? "";
    const after = await readTreeFile(git, tree, outOfScopeFile);
    if (after === null || !isAppendOnlyChange(before, after)) {
      throw new Error(t(`${outOfScopeFile} \u304C\u30EC\u30D3\u30E5\u30FC\u5F8C\u306B\u8FFD\u8A18\u4EE5\u5916\u306E\u5F62\u3067\u5909\u308F\u3063\u3066\u3044\u307E\u3059\uFF08\u524A\u9664\u3001\u307E\u305F\u306F\u65E2\u5B58\u306E\u5185\u5BB9\u306E\u66F8\u304D\u63DB\u3048\uFF09\u3002${scriptCommand("request-review")} --run ${state.runId} \u3067\u5909\u66F4\u5206\u3092\u518D\u30EC\u30D3\u30E5\u30FC\u3057\u3066\u304F\u3060\u3055\u3044`, `${outOfScopeFile} changed after the review in a way other than appending (it was deleted, or existing content was rewritten). Have the changes reviewed again with ${scriptCommand("request-review")} --run ${state.runId}`));
    }
    reviewNote = t(`\u30EC\u30D3\u30E5\u30FC\u5F8C\u306E\u5909\u66F4\u306F ${outOfScopeFile} \u306E\u672B\u5C3E\u3078\u306E\u8FFD\u8A18\u3060\u3051\u306A\u306E\u3067\u3001\u30EC\u30D3\u30E5\u30FC\u6E08\u307F\u3068\u3057\u3066\u6271\u3044\u307E\u3059\u3002`, `The only change after the review is content appended to ${outOfScopeFile}, so it is treated as reviewed. `);
  }
  if (!commit) {
    await writeRunState({ ...state, phase: "awaiting_confirmation" }, workDir);
    console.log([
      t(`Run ${state.runId}: ${reviewNote}\u30B3\u30DF\u30C3\u30C8\u306E\u78BA\u8A8D\u5F85\u3061\u306B\u3057\u307E\u3057\u305F\u3002`, `Run ${state.runId}: ${reviewNote}Now waiting for commit confirmation.`),
      "",
      t("### \u30B3\u30DF\u30C3\u30C8\u30E1\u30C3\u30BB\u30FC\u30B8", "### Commit message"),
      "```",
      message.trimEnd(),
      "```",
      "",
      t("### \u5909\u66F4\u30D5\u30A1\u30A4\u30EB\uFF08git status --short\uFF09", "### Changed files (git status --short)"),
      await getStatusShort(git),
      "",
      t("### \u5DEE\u5206\u306E\u7D71\u8A08\uFF08HEAD \u3068\u306E\u6BD4\u8F03\uFF09", "### Diff statistics (compared with HEAD)"),
      await getDiffStat(git, "HEAD", tree),
      "",
      state.config.autoCommit ? t(`autoCommit=true \u306E\u305F\u3081\u3001\u7D9A\u3051\u3066 ${scriptCommand("finish-run")} --run ${state.runId} --commit \u3092\u5B9F\u884C\u3057\u3066\u304F\u3060\u3055\u3044\u3002`, `autoCommit=true, so go on to run ${scriptCommand("finish-run")} --run ${state.runId} --commit.`) : t(`\u4E0A\u306E\u5185\u5BB9\u3092\u5FDC\u7B54\u306E\u672C\u6587\u3067\u4F9D\u983C\u8005\u306B\u898B\u305B\u3001\u627F\u8A8D\u3092\u9078\u629E\u80A2\uFF08AskUserQuestion \u306E\u300C\u30B3\u30DF\u30C3\u30C8\u3059\u308B\u300D\u300C\u30B3\u30DF\u30C3\u30C8\u3057\u306A\u3044\u300D\uFF09\u3067\u53D6\u3063\u3066\u304B\u3089\u3001${scriptCommand("finish-run")} --run ${state.runId} --commit \u3092\u5B9F\u884C\u3057\u3066\u304F\u3060\u3055\u3044\uFF08\u9078\u629E\u80A2\u3092\u51FA\u305B\u306A\u3044\u74B0\u5883\u3067\u306F\u6587\u7AE0\u3067\u5C0B\u306D\u3001\u627F\u8A8D\u5F85\u3061\u3067\u30BF\u30FC\u30F3\u3092\u7D42\u3048\u3066\u3088\u3044\u3067\u3059\uFF09\u3002`, `Show the content above to the user in the body of your reply, get their approval with a choice (AskUserQuestion with "Commit" and "Don't commit"), then run ${scriptCommand("finish-run")} --run ${state.runId} --commit (where choices cannot be shown, ask in text; you may end the turn while waiting for approval).`)
    ].join(`
`));
    return;
  }
  const headBefore = await revParse(git, "HEAD");
  await stageReviewedTree(git, tree);
  const commitResult = await git(["commit", "-F", messagePath]);
  const hookOutput = `${commitResult.stdout}${commitResult.stderr}`.trim();
  if (commitResult.exitCode !== 0) {
    await writeRunState({
      ...state,
      lastError: t(`git commit \u304C\u5931\u6557\u3057\u307E\u3057\u305F\uFF08exit ${commitResult.exitCode}\uFF09`, `git commit failed (exit ${commitResult.exitCode})`)
    }, workDir);
    throw new Error(t(`git commit \u304C\u5931\u6557\u3057\u307E\u3057\u305F\uFF08exit ${commitResult.exitCode}\uFF09\u3002pre-commit \u30D5\u30C3\u30AF\u7B49\u306E\u51FA\u529B:
${hookOutput}`, `git commit failed (exit ${commitResult.exitCode}). Output from the pre-commit hook and so on:
${hookOutput}`));
  }
  const headAfter = await revParse(git, "HEAD");
  if (headAfter === headBefore) {
    throw new Error(t("git commit \u306F\u7D42\u4E86\u3057\u307E\u3057\u305F\u304C\u3001\u65B0\u3057\u3044\u30B3\u30DF\u30C3\u30C8\u304C\u4F5C\u3089\u308C\u3066\u3044\u307E\u305B\u3093", "git commit finished, but no new commit was created"));
  }
  const pushNote = state.config.checkPushAfterCommit ? describePushState(await git(["rev-parse", "--verify", "--quiet", "@{u}"]), headAfter) : null;
  await writeRunState({ ...state, phase: "done", commitSha: headAfter, lastError: null }, workDir);
  console.log([
    t(`Run ${state.runId} \u3092\u5B8C\u4E86\u3057\u307E\u3057\u305F\u3002\u30B3\u30DF\u30C3\u30C8 ${headAfter.slice(0, 12)}`, `Finished Run ${state.runId}. Commit ${headAfter.slice(0, 12)}`),
    ...pushNote === null ? [] : [`- push: ${pushNote}`],
    t("- git commit \u306E\u51FA\u529B:", "- Output of git commit:"),
    ...hookOutput.split(`
`).map((line) => `    ${line}`)
  ].join(`
`));
};

// src/lib/run-main.ts
import { join as join4 } from "path";
var detectLanguage = async (args, cwd) => {
  const index = args.indexOf("--language");
  const fromArgs = index === -1 ? undefined : args[index + 1];
  if (isLanguage(fromArgs))
    return fromArgs;
  try {
    const root = await findRepoRoot(cwd);
    const text = root === null ? null : await readTextIfExists(join4(root, PROJECT_CONFIG_PATH));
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

// src/bin/finish-run.ts
await runMain(main);
