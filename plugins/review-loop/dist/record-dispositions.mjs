// @bun
// src/commands/record-dispositions.ts
import { join as join4 } from "path";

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
import { join } from "path";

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
  addressed: "\u5BFE\u5FDC\uFF08\u4FEE\u6B63\uFF09",
  rejected: "\u5374\u4E0B",
  out_of_scope: "\u7BC4\u56F2\u5916\u3068\u3057\u3066\u8A18\u9332"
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
      problems.push(t(`${item.id}: ${DISPOSITION_LABELS[item.disposition]} \u306B\u306F note\uFF08\u6839\u62E0\u307E\u305F\u306F\u8A18\u9332\u306E\u8981\u7D04\uFF09\u304C\u5FC5\u8981\u3067\u3059`, `${item.id}: ${item.disposition} needs a note (the evidence, or a summary of the record)`));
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

// src/commands/record-dispositions.ts
var usage = () => `Usage: ${scriptCommand("record-dispositions")} [--run <run-id>] [--file <${t("\u5BFE\u5FDC\u8868\u306E\u30D1\u30B9", "path to the disposition table")}>] [--none]`;
var describeChecks = (state) => {
  const commands = [state.config.testCommand, state.config.lintCommand].filter((command) => command !== null);
  return commands.length === 0 ? t("\u5F71\u97FF\u3059\u308B\u30C6\u30B9\u30C8\u3068 lint\uFF08\u898F\u7D04\u30D5\u30A1\u30A4\u30EB\u306E\u6C7A\u307E\u308A\u306B\u5F93\u3046\uFF09", "the affected tests and lint (follow the convention files)") : commands.map((command) => `\`${command}\``).join(t(" \u3068 ", " and "));
};
var renderNextStepAfterTriage = (phase, state) => {
  switch (phase) {
    case "fixing":
      return t(`\u6B21\u306E\u5DE5\u7A0B: addressed \u306E\u6240\u898B\u3092\u4FEE\u6B63\u3057\u3001${describeChecks(state)}\u3092\u901A\u3057\u3066\u304B\u3089 ${scriptCommand("request-review")} --run ${state.runId} \u3092\u518D\u5B9F\u884C\u3059\u308B\uFF08\u30E9\u30A6\u30F3\u30C9 ${state.round + 1}\u3002\u4F9D\u983C\u66F8\u306F\u4F5C\u308A\u76F4\u3055\u306A\u3044\uFF09`, `Next step: fix the addressed findings, get ${describeChecks(state)} to pass, then rerun ${scriptCommand("request-review")} --run ${state.runId} (round ${state.round + 1}; do not rewrite the review request)`);
    case "ready_to_finish":
      return t(`\u5BFE\u5FDC\u3059\u3079\u304D\u6240\u898B\u306F\u3042\u308A\u307E\u305B\u3093\u3002\u6B21\u306E\u5DE5\u7A0B: review-loop \u30B9\u30AD\u30EB\u306E\u300C\u30B3\u30DF\u30C3\u30C8\u30E1\u30C3\u30BB\u30FC\u30B8\u306E\u66F8\u304D\u65B9\u300D\u306B\u5F93\u3063\u3066\u30E1\u30C3\u30BB\u30FC\u30B8\u3092\u66F8\u3044\u3066 ${runFileDisplayPath(state.runId, "commit-message.txt")} \u306B\u4FDD\u5B58\u3057\u3001${scriptCommand("finish-run")} --run ${state.runId} \u3092\u5B9F\u884C\u3059\u308B`, `No findings need action. Next step: write a commit message following the "\u30B3\u30DF\u30C3\u30C8\u30E1\u30C3\u30BB\u30FC\u30B8\u306E\u66F8\u304D\u65B9" (how to write commit messages) section of the review-loop skill, save it to ${runFileDisplayPath(state.runId, "commit-message.txt")}, and run ${scriptCommand("finish-run")} --run ${state.runId}`);
    case "max_rounds":
      return t(`\u6700\u5927\u30E9\u30A6\u30F3\u30C9\u6570 ${state.config.maxRounds} \u306B\u9054\u3057\u307E\u3057\u305F\u3002addressed \u306E\u6240\u898B\u306F\u4FEE\u6B63\u3057\u307E\u3059\u304C\u30EC\u30D3\u30E5\u30FC\u306F\u51FA\u3055\u305A\u3001\u6B8B\u3063\u305F\u6240\u898B\u3068\u5BFE\u5FDC\u3092\u4F9D\u983C\u8005\u306B\u5831\u544A\u3057\u3066\u5224\u65AD\u3092\u4EF0\u3044\u3067\u304F\u3060\u3055\u3044\uFF08\u30BF\u30FC\u30F3\u3092\u7D42\u3048\u3066\u3088\u3044\u3067\u3059\uFF09`, `Reached the maximum of ${state.config.maxRounds} rounds. Fix the addressed findings but do not request another review. Report the remaining findings and their dispositions to the user and ask them to decide (you may end the turn)`);
  }
};
var main = async (args) => {
  const { values, switches } = parseFlags(args, {
    valueFlags: ["--run", "--file"],
    switchFlags: ["--none"],
    usage: usage()
  });
  const { root, workDir } = await resolveWorkspace();
  const state = await resolveRunState(values.get("--run"), workDir);
  if (state.phase !== "triaging") {
    throw new Error(t(`Run ${state.runId} \u306F\u300C${PHASE_LABELS[state.phase]}\u300D\uFF08${state.phase}\uFF09\u306E\u305F\u3081\u3001\u5BFE\u5FDC\u8868\u3092\u8A18\u9332\u3067\u304D\u307E\u305B\u3093\u3002\u6240\u898B\u306E\u7CBE\u67FB\u5F85\u3061\u306E\u3068\u304D\u3060\u3051\u8A18\u9332\u3067\u304D\u307E\u3059`, `The disposition table cannot be recorded for Run ${state.runId}: ${PHASE_LABELS[state.phase]} (${state.phase}). It can only be recorded while the findings are waiting for triage`));
  }
  const round = state.round;
  const resultName = roundFileName(round, "result.json");
  const resultText = await readTextIfExists(runFilePath(workDir, state.runId, resultName));
  if (resultText === null) {
    throw new Error(t(`\u30EC\u30D3\u30E5\u30FC\u7D50\u679C\u304C\u3042\u308A\u307E\u305B\u3093: ${runFileDisplayPath(state.runId, resultName)}`, `The review result is missing: ${runFileDisplayPath(state.runId, resultName)}`));
  }
  const result = parseJsonWith(ReviewResultSchema, resultText, runFileDisplayPath(state.runId, resultName));
  const dispositionsName = roundFileName(round, "dispositions.json");
  const dispositionsDisplay = runFileDisplayPath(state.runId, dispositionsName);
  let dispositions;
  if (switches.has("--none")) {
    if (values.has("--file"))
      throw new Error(usage());
    const noneRejected = checkNoneAllowed(result.findings.length, dispositionsDisplay);
    if (noneRejected !== null)
      throw new Error(noneRejected);
    dispositions = { round, items: [] };
  } else {
    const fileArg = values.get("--file");
    const path = fileArg === undefined ? runFilePath(workDir, state.runId, dispositionsName) : resolveRepoPath(root, fileArg);
    const text = await readTextIfExists(path);
    if (text === null) {
      throw new Error(t(`\u5BFE\u5FDC\u8868\u304C\u3042\u308A\u307E\u305B\u3093: ${path}\u3002\u6240\u898B 0 \u4EF6\u306A\u3089 --none \u3092\u4ED8\u3051\u3066\u304F\u3060\u3055\u3044`, `The disposition table is missing: ${path}. If there are no findings, pass --none`));
    }
    dispositions = parseJsonWith(DispositionsFileSchema, text, path);
  }
  const outOfScopeFile = state.config.outOfScopeFile;
  const outOfScopePath = join4(root, outOfScopeFile);
  let outOfScopeTodoText = await readTextIfExists(outOfScopePath);
  let createdTemplate = false;
  if (outOfScopeTodoText === null && dispositions.items.some((item) => item.disposition === "out_of_scope")) {
    outOfScopeTodoText = outOfScopeTemplate();
    await writeText(outOfScopePath, outOfScopeTodoText);
    createdTemplate = true;
  }
  const problems = validateDispositions({
    runId: state.runId,
    round,
    findings: result.findings,
    dispositions,
    outOfScopeFile,
    outOfScopeTodoText: outOfScopeTodoText ?? ""
  });
  if (problems.length > 0) {
    throw new Error([
      ...createdTemplate ? [
        t(`\u7BC4\u56F2\u5916\u306E\u8A18\u9332\u30D5\u30A1\u30A4\u30EB\u304C\u7121\u304B\u3063\u305F\u306E\u3067\u3001\u96DB\u5F62\u304B\u3089 ${outOfScopeFile} \u3092\u4F5C\u308A\u307E\u3057\u305F\u3002\u8A18\u5165\u306E\u6C7A\u307E\u308A\u306B\u5F93\u3063\u3066\u4E00\u89A7\u3078\u884C\u3092\u8FFD\u8A18\u3057\u3066\u304B\u3089\u518D\u5B9F\u884C\u3057\u3066\u304F\u3060\u3055\u3044\u3002`, `The out-of-scope file did not exist, so ${outOfScopeFile} was created from the template. Add rows to the list following its rules, then run this again.`)
      ] : [],
      t("\u5BFE\u5FDC\u8868\u306B\u554F\u984C\u304C\u3042\u308A\u307E\u3059:", "The disposition table has problems:"),
      ...problems.map((problem) => `- ${problem}`)
    ].join(`
`));
  }
  await writeJson(runFilePath(workDir, state.runId, dispositionsName), dispositions);
  const nextPhase = decideNextPhase({
    items: dispositions.items,
    round,
    maxRounds: state.config.maxRounds
  });
  const next = await writeRunState({ ...state, phase: nextPhase }, workDir);
  const counts = countDispositions(dispositions.items);
  console.log(t(`\u5BFE\u5FDC\u8868\u3092\u8A18\u9332\u3057\u307E\u3057\u305F\uFF08Run ${state.runId} / \u30E9\u30A6\u30F3\u30C9 ${round} / ${dispositionsDisplay}\uFF09: \u5BFE\u5FDC ${counts.addressed} / \u5374\u4E0B ${counts.rejected} / \u7BC4\u56F2\u5916 ${counts.out_of_scope}`, `Recorded the disposition table (Run ${state.runId} / round ${round} / ${dispositionsDisplay}): addressed ${counts.addressed} / rejected ${counts.rejected} / out of scope ${counts.out_of_scope}`));
  console.log(renderNextStepAfterTriage(nextPhase, next));
};

// src/lib/run-main.ts
import { join as join5 } from "path";
var detectLanguage = async (args, cwd) => {
  const index = args.indexOf("--language");
  const fromArgs = index === -1 ? undefined : args[index + 1];
  if (isLanguage(fromArgs))
    return fromArgs;
  try {
    const root = await findRepoRoot(cwd);
    const text = root === null ? null : await readTextIfExists(join5(root, PROJECT_CONFIG_PATH));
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

// src/bin/record-dispositions.ts
await runMain(main);
