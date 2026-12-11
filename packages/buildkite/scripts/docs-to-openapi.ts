/**
 * docs-to-openapi — parse Buildkite's mirrored REST API v2 Markdown docs into
 * per-service OpenAPI 3.1 documents.
 *
 * Buildkite publishes no single OpenAPI document for REST API v2 (only for
 * Test Engine at `/v2/analytics/openapi.yaml`). The canonical reference is the
 * Markdown under `pages/apis/rest_api/` in `buildkite/docs`. Every endpoint
 * section contains a `bash` curl example (method, path, optional JSON body),
 * optional `json` response example, HTML tables of required/optional request
 * body and query parameters, and a `Success response:` line.
 */
import * as fs from "node:fs";
import * as path from "node:path";

interface Manifest {
  readonly restPages: ReadonlyArray<string>;
}

export interface ServiceSpec {
  readonly slug: string;
  readonly spec: Record<string, any>;
}

export interface DocsToOpenApiResult {
  readonly services: ReadonlyArray<ServiceSpec>;
  readonly warnings: ReadonlyArray<string>;
}

type HttpMethod = "get" | "post" | "put" | "patch" | "delete";

const HTTP_METHODS = new Set<string>(["GET", "POST", "PUT", "PATCH", "DELETE"]);

/** Map a mirrored REST doc path to its generated service module slug. */
const serviceSlugForPage = (relPath: string): string | undefined => {
  // Skip ERB partials and Test Engine docs (covered by analytics-openapi.yaml).
  const base = path.basename(relPath);
  if (base.startsWith("_")) return undefined;
  if (relPath.startsWith("rest_api/test_engine/")) return undefined;

  const trimmed = relPath.replace(/^rest_api\//, "").replace(/\.md$/, "");
  if (trimmed.startsWith("clusters/")) {
    return `cluster_${trimmed.slice("clusters/".length)}`;
  }
  if (trimmed.startsWith("organizations/")) {
    const sub = trimmed.slice("organizations/".length);
    return sub === "notification_services" || sub === "workload_identities"
      ? sub
      : `organization_${sub}`;
  }
  if (trimmed.startsWith("package_registries/")) {
    return trimmed.slice("package_registries/".length);
  }
  if (trimmed.startsWith("teams/")) {
    return `team_${trimmed.slice("teams/".length)}`;
  }
  return trimmed;
};

/** Inline `<%= render '...' %>` partials that live in the mirrored docs. */
const expandPartials = (specsRoot: string, markdown: string, depth = 0): string => {
  if (depth > 3) return markdown;
  return markdown.replace(/<%=\s*render\s+['"]([^'"]+)['"][^%]*%>/g, (_m, ref: string) => {
    const rel = ref.replace(/^apis\//, "");
    const parts = rel.split("/");
    const file = parts.pop()!;
    const candidates = [
      path.join(specsRoot, ...parts, `_${file}.md`),
      path.join(specsRoot, ...parts, `${file}.md`),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return expandPartials(specsRoot, fs.readFileSync(candidate, "utf8"), depth + 1);
      }
    }
    return "";
  });
};

/** Strip HTML tags and collapse whitespace into clean plain text. */
const cleanText = (html: string): string =>
  html
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

/** Normalize Buildkite path param names like `{org.slug}` -> `org_slug`. */
const normalizeParamName = (raw: string): string => {
  const cleaned = raw
    .trim()
    .replace(/^\$+/, "")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  return cleaned || "id";
};

/** Convert a Buildkite URL template into an OpenAPI path + extracted params. */
const normalizePath = (
  rawUrl: string,
): { readonly path: string; readonly pathParams: string[] } | undefined => {
  const withoutOrigin = rawUrl
    .replace(/^https?:\/\/api\.buildkite\.com/i, "")
    .replace(/\?.*$/, "")
    .replace(/#.*$/, "")
    .trim();
  if (!withoutOrigin.startsWith("/v2")) return undefined;

  const seen = new Set<string>();
  const pathParams: string[] = [];
  const normalized = withoutOrigin.replace(/\{([^}]+)\}/g, (_m, inner: string) => {
    let name = normalizeParamName(inner);
    if (seen.has(name)) {
      let i = 2;
      while (seen.has(`${name}_${i}`)) i++;
      name = `${name}_${i}`;
    }
    seen.add(name);
    pathParams.push(name);
    return `{${name}}`;
  });
  return { path: normalized, pathParams };
};

/** Clean Buildkite doc JSON snippets (trailing commas, stray escapes, comment lines). */
const parseDocJson = (raw: string): unknown | undefined => {
  const cleaned = raw
    .replace(/\\:/g, ":")
    .replace(/(^|\n)\s*\/\/[^\n]*/g, "$1")
    .replace(/,\s*([}\]])/g, "$1")
    .trim();
  if (!cleaned || (!cleaned.startsWith("{") && !cleaned.startsWith("["))) return undefined;
  try {
    return JSON.parse(cleaned);
  } catch {
    return undefined;
  }
};

/** Infer a lenient OpenAPI 3.1 JSON schema from an example JSON value. */
const inferSchema = (value: unknown, keyHint?: string): Record<string, any> => {
  if (value === null) {
    // Null in an example means nullable; check specific suffixes before boolean prefixes.
    if (keyHint && /_by$/i.test(keyHint)) {
      return {};
    }
    if (
      keyHint &&
      /(?:_at|_url|_id|_filter|uuid|slug|name|email|note|description|color|emoji|policy|branch|commit|message|reason|token|key)$/i.test(
        keyHint,
      )
    ) {
      return { type: ["string", "null"] };
    }
    if (
      keyHint &&
      /(?:_count|number|priority|size|exit_status|port|cpu|memory|timeout)$/i.test(keyHint)
    ) {
      return { type: ["number", "null"] };
    }
    if (
      keyHint &&
      /^(?:is_|has_|allow_|skip_|cancel_|enabled|public|default|blocked|hosted|dispatch_paused)$/i.test(
        keyHint,
      )
    ) {
      return { type: ["boolean", "null"] };
    }
    return {};
  }
  if (typeof value === "boolean") return { type: "boolean" };
  if (typeof value === "number") {
    return Number.isInteger(value) ? { type: "integer" } : { type: "number" };
  }
  if (typeof value === "string") return { type: "string" };
  if (Array.isArray(value)) {
    if (value.length === 0) return { type: "array", items: {} };
    let itemSchema = inferSchema(value[0]);
    for (let i = 1; i < value.length; i++) {
      itemSchema = mergeSchemas(itemSchema, inferSchema(value[i]));
    }
    return { type: "array", items: itemSchema };
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    // Maps like env, settings, provider_settings, meta_data, build_states are open objects.
    const openMapKey =
      keyHint !== undefined &&
      /^(?:env|meta_data|settings|provider_settings|build_states|delivery_settings|filter_settings|claims|headers|labels|tags|params|variables|job_state_counts)$/i.test(
        keyHint,
      );
    if (entries.length === 0 || openMapKey) {
      return { type: "object", additionalProperties: true };
    }
    const properties: Record<string, any> = {};
    for (const [k, v] of entries) {
      if (k === "...") continue;
      properties[k] = inferSchema(v, k);
    }
    return {
      type: "object",
      properties,
    };
  }
  return {};
};

const toTypeSet = (schema: Record<string, any>): Set<string> => {
  if (typeof schema.type === "string") return new Set([schema.type]);
  if (Array.isArray(schema.type)) return new Set(schema.type as string[]);
  return new Set();
};

/** Merge two inferred OpenAPI schemas without dropping fields or nullability. */
const mergeSchemas = (
  a: Record<string, any> | undefined,
  b: Record<string, any> | undefined,
): Record<string, any> => {
  if (!a || Object.keys(a).length === 0) return b ?? {};
  if (!b || Object.keys(b).length === 0) return a;

  const ta = toTypeSet(a);
  const tb = toTypeSet(b);
  const nullable = ta.has("null") || tb.has("null");
  const coreA = [...ta].filter((t) => t !== "null");
  const coreB = [...tb].filter((t) => t !== "null");

  if (coreA.length === 1 && coreB.length === 1 && coreA[0] === coreB[0]) {
    const kind = coreA[0]!;
    const mergedType = nullable ? [kind, "null"] : kind;
    if (kind === "object") {
      if (!a.properties && !b.properties) {
        return { type: mergedType, additionalProperties: true };
      }
      const props: Record<string, any> = { ...a.properties };
      for (const [k, v] of Object.entries<any>(b.properties ?? {})) {
        props[k] = k in props ? mergeSchemas(props[k], v) : v;
      }
      const required =
        Array.isArray(a.required) && Array.isArray(b.required)
          ? a.required.filter((r: string) => b.required.includes(r))
          : undefined;
      return {
        type: mergedType,
        ...(Object.keys(props).length > 0 ? { properties: props } : {}),
        ...(required && required.length > 0 ? { required } : {}),
        ...(a.additionalProperties === true || b.additionalProperties === true
          ? { additionalProperties: true }
          : {}),
      };
    }
    if (kind === "array") {
      return {
        type: mergedType,
        items: mergeSchemas(a.items, b.items),
      };
    }
    return {
      ...a,
      ...b,
      type: mergedType,
    };
  }

  // integer + number -> number
  if (
    (coreA[0] === "integer" && coreB[0] === "number") ||
    (coreA[0] === "number" && coreB[0] === "integer")
  ) {
    return { type: nullable ? ["number", "null"] : "number" };
  }

  // One side is only null -> keep the other side and mark nullable
  if (coreA.length === 0 && coreB.length === 1) {
    return { ...b, type: [coreB[0]!, "null"] };
  }
  if (coreB.length === 0 && coreA.length === 1) {
    return { ...a, type: [coreA[0]!, "null"] };
  }

  return {};
};

interface TableProp {
  readonly name: string;
  readonly description: string;
  readonly schema: Record<string, any>;
}

/** Infer a field schema from its name and prose description in an HTML table row. */
const schemaFromRow = (name: string, desc: string): Record<string, any> => {
  const lower = desc.toLowerCase();
  const nullable =
    /\bor\s+null\b|\bset(?:\s+it)?\s+to\s+null\b|\bnull\s+to\s+(?:remove|clear|unset|leave)\b/i.test(
      desc,
    );
  const hasQuotedStringExample =
    /example:\s*"[^"]+"/i.test(desc) && !/example:\s*"(?:true|false)"/i.test(desc);
  const hasNumericExample = /example:\s*\d+(?:\.\d+)?(?:\s|$|[.,;)])/i.test(desc);
  let base: Record<string, any>;
  if (
    /\barray\b|\blist of\b|\bcomma-separated\b/i.test(desc) &&
    /\barray\b|\[\s*["'{]/i.test(desc)
  ) {
    base = {
      type: "array",
      items: /\bhash|object|\{\s*"/i.test(desc)
        ? { type: "object", additionalProperties: true }
        : { type: "string" },
    };
  } else if (
    /\bboolean\b|\btrue\b.*\bfalse\b/i.test(lower) ||
    (/\bwhether\b/i.test(lower) && !hasQuotedStringExample)
  ) {
    base = { type: "boolean" };
  } else if (
    (/\binteger\b|\bnumber of\b|\bunix\b|\bin minutes\b|\bin seconds\b/i.test(lower) ||
      hasNumericExample) &&
    !/\bstring\b/i.test(lower) &&
    !hasQuotedStringExample
  ) {
    base = { type: "integer" };
  } else if (
    /\bhash\b|\bobject\b|\bkey-value\b|\bmap of\b/i.test(lower) &&
    !/\bstring\b/i.test(lower)
  ) {
    base = { type: "object", additionalProperties: true };
  } else if (
    /^(?:env|meta_data|settings|provider_settings|build_states|delivery_settings|filter_settings|hosted_agents|hostedAgents|author|claims)$/i.test(
      name,
    )
  ) {
    base = { type: "object", additionalProperties: true };
  } else if (
    /^(?:tags|steps|maintainers|scope_uuids|team_uuids|pipeline_uuids|allowed_ip_addresses|events)$/i.test(
      name,
    )
  ) {
    base = {
      type: "array",
      items:
        name === "steps" || name === "maintainers"
          ? { type: "object", additionalProperties: true }
          : { type: "string" },
    };
  } else if (
    /^(?:enabled|available|default|is_default_team|allow_rebuilds|skip_queued_branch_builds|cancel_running_branch_builds|public|strict|restrict_job_reprioritization|use_github_app_token|members_can_|ignore_branch_filters|clean_checkout|force|append)$/i.test(
      name,
    )
  ) {
    base = { type: "boolean" };
  } else if (/^(?:page|per_page|priority|limit|offset)$/i.test(name)) {
    base = { type: "integer" };
  } else {
    base = { type: "string" };
  }
  if (nullable && typeof base.type === "string") {
    base = { ...base, type: [base.type, "null"] };
  }
  return base;
};

/** Parse `<table ...>...</table>` rows where `<th><code>prop</code></th><td>desc</td>`. */
const parseHtmlTable = (tableHtml: string): TableProp[] => {
  const props: TableProp[] = [];
  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let match: RegExpExecArray | null;
  while ((match = rowRe.exec(tableHtml)) !== null) {
    const row = match[1]!;
    const thMatch = row.match(/<th\b[^>]*>([\s\S]*?)<\/th>/i);
    const tdMatch = row.match(/<td\b[^>]*>([\s\S]*?)<\/td>/i);
    if (!thMatch || !tdMatch) continue;
    const codeMatch = thMatch[1]!.match(/<code\b[^>]*>([^<]+)<\/code>/i);
    const rawName = (codeMatch ? codeMatch[1]! : cleanText(thMatch[1]!)).trim();
    // Skip table headers ("Property", "Parameter", "Field") and status-code rows ("422 Unprocessable Entity")
    if (
      !rawName ||
      /^\d{3}\b/.test(rawName) ||
      /^(property|parameter|field|name|header|status|scope)$/i.test(rawName)
    ) {
      continue;
    }
    // Strip array/bracket suffixes or nested dot notation into top-level wire names
    if (rawName.includes(" ") || rawName.includes(".") || rawName.startsWith("?")) continue;
    const name = rawName.replace(/\[\]$/, "");
    if (!/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(name)) continue;
    const description = cleanText(tdMatch[1]!);
    props.push({ name, description, schema: schemaFromRow(name, description) });
  }
  return props;
};

/** Parse a curl bash snippet into HTTP method, URL, and optional `-d` JSON body. */
const parseCurl = (
  bash: string,
):
  | {
      readonly method: HttpMethod;
      readonly url: string;
      readonly body: unknown | undefined;
    }
  | undefined => {
  const joined = bash.replace(/\\\r?\n\s*/g, " ");
  const urlMatch =
    joined.match(/["'](https?:\/\/api\.buildkite\.com\/v2[^"'\s]*)["']/) ??
    joined.match(/(https?:\/\/api\.buildkite\.com\/v2[^\s"'`]+)/);
  if (!urlMatch) return undefined;
  const url = urlMatch[1]!;

  const methodMatch = joined.match(/(?:-X|--request)\s+([A-Z]+)/);
  let methodStr = methodMatch?.[1]?.toUpperCase();

  // Extract -d '...' or --data '...'
  let body: unknown | undefined;
  const dataSingle = bash.match(/(?:-d|--data|--data-raw)\s+'([\s\S]*?)'/);
  const dataDouble = !dataSingle ? bash.match(/(?:-d|--data|--data-raw)\s+"(\{[\s\S]*?\})"/) : null;
  if (dataSingle) {
    body = parseDocJson(dataSingle[1]!);
  } else if (dataDouble) {
    body = parseDocJson(dataDouble[1]!.replace(/\\"/g, '"'));
  }

  if (!methodStr) {
    methodStr = body !== undefined || /(?:-d|--data|-F|--form)\b/.test(joined) ? "POST" : "GET";
  }
  if (!HTTP_METHODS.has(methodStr)) return undefined;

  return {
    method: methodStr.toLowerCase() as HttpMethod,
    url,
    body,
  };
};

/** Turn a heading like "Create a cluster" into a clean camelCase operationId. */
const headingToOpId = (heading: string): string => {
  const words = heading
    .replace(/['’]s\b/g, "")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0 && !/^(a|an|the|for|of|in|on|to|from|with|by)$/i.test(w));
  if (words.length === 0) return "operation";
  return words
    .map((w, i) =>
      i === 0 ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(),
    )
    .join("");
};

interface ParsedSection {
  readonly heading: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly pathParams: ReadonlyArray<string>;
  readonly queryParams: ReadonlyArray<TableProp>;
  readonly requiredBodyProps: ReadonlyArray<TableProp>;
  readonly optionalBodyProps: ReadonlyArray<TableProp>;
  readonly exampleBody: unknown | undefined;
  readonly exampleResponse: unknown | undefined;
  readonly successStatus: string;
  readonly isPaginated: boolean;
  readonly description: string;
}

const parseMarkdownPage = (specsRoot: string, relPath: string): ParsedSection[] => {
  const raw = fs.readFileSync(path.join(specsRoot, relPath), "utf8");
  const expanded = expandPartials(specsRoot, raw);

  // Split by ## or ### headings
  const sections: { heading: string; body: string }[] = [];
  const lines = expanded.split(/\r?\n/);
  let currentHeading = "";
  let currentLines: string[] = [];
  let inFence = false;

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      inFence = !inFence;
    }
    if (!inFence) {
      const hm = line.match(/^#{2,3}\s+(.+)$/);
      if (hm) {
        if (currentHeading) {
          sections.push({ heading: currentHeading, body: currentLines.join("\n") });
        }
        currentHeading = hm[1]!.replace(/\{:[^}]*\}/g, "").trim();
        currentLines = [];
        continue;
      }
    }
    currentLines.push(line);
  }
  if (currentHeading) {
    sections.push({ heading: currentHeading, body: currentLines.join("\n") });
  }

  const parsed: ParsedSection[] = [];
  for (const section of sections) {
    // Find first bash/sh code fence containing curl to api.buildkite.com/v2
    const fenceRe = /```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g;
    let curlInfo: ReturnType<typeof parseCurl> | undefined;
    let exampleResponse: unknown | undefined;
    let sawCurl = false;
    let fm: RegExpExecArray | null;
    while ((fm = fenceRe.exec(section.body)) !== null) {
      const lang = fm[1]!.toLowerCase();
      const content = fm[2]!;
      if (
        !sawCurl &&
        (lang === "bash" || lang === "sh" || lang === "shell" || lang === "") &&
        content.includes("curl")
      ) {
        const candidate = parseCurl(content);
        if (candidate) {
          curlInfo = candidate;
          sawCurl = true;
          continue;
        }
      }
      if (sawCurl && exampleResponse === undefined && (lang === "json" || lang === "")) {
        const maybe = parseDocJson(content);
        if (maybe !== undefined) {
          exampleResponse = maybe;
        }
      }
    }
    if (!curlInfo) continue;

    const norm = normalizePath(curlInfo.url);
    if (!norm) continue;

    // Extract tables by scanning every <table> and inspecting the nearest preceding label
    const queryParams: TableProp[] = [];
    const requiredBodyProps: TableProp[] = [];
    const optionalBodyProps: TableProp[] = [];
    const tableRe = /<table[\s\S]*?<\/table>/gi;
    let tm: RegExpExecArray | null;
    while ((tm = tableRe.exec(section.body)) !== null) {
      const before = section.body.slice(0, tm.index);
      const labelMatches = [
        ...before.matchAll(
          /^[^\n]*?(?:query string|request body|error response|response properties|http header|optional\s+\[?request|required\s+\[?request|optional\s+\[?query|required\s+\[?query)[^\n]*$/gim,
        ),
      ];
      const label = (labelMatches.at(-1)?.[0] ?? "").toLowerCase();
      if (
        label.includes("error response") ||
        label.includes("response properties") ||
        label.includes("http header")
      ) {
        continue;
      }
      const props = parseHtmlTable(tm[0]!);
      if (props.length === 0) continue;
      if (label.includes("query string") || label.includes("query")) {
        queryParams.push(...props);
      } else if (label.includes("required") && !label.includes("optional")) {
        requiredBodyProps.push(...props);
      } else if (
        label.includes("request body") ||
        label.includes("optional") ||
        curlInfo.method !== "get"
      ) {
        optionalBodyProps.push(...props);
      }
    }

    // Success status code
    const statusMatch = section.body.match(/Success response:\s*`?(\d{3})/i);
    const successStatus =
      statusMatch?.[1] ??
      (curlInfo.method === "delete" ? "204" : curlInfo.method === "post" ? "201" : "200");

    const isPaginated =
      curlInfo.method === "get" &&
      (/paginated list/i.test(section.body) || Array.isArray(exampleResponse));

    // Extract first prose paragraph as description
    const firstPara = section.body
      .split(/\r?\n\r?\n/)
      .map((p) => p.trim())
      .find(
        (p) =>
          p.length > 0 &&
          !p.startsWith("```") &&
          !p.startsWith("<") &&
          !p.startsWith(">") &&
          !/^Required scope:/i.test(p),
      );

    parsed.push({
      heading: section.heading,
      method: curlInfo.method,
      path: norm.path,
      pathParams: norm.pathParams,
      queryParams,
      requiredBodyProps,
      optionalBodyProps,
      exampleBody: curlInfo.body,
      exampleResponse,
      successStatus,
      isPaginated,
      description: firstPara ? cleanText(firstPara) : section.heading,
    });
  }

  return parsed;
};

/** Build or merge an OpenAPI operation from a parsed doc section. */
const buildOperation = (
  section: ParsedSection,
  existing?: Record<string, any>,
): Record<string, any> => {
  const paramMap = new Map<string, Record<string, any>>();
  for (const p of existing?.parameters ?? []) {
    paramMap.set(`${p.in}:${p.name}`, p);
  }
  for (const name of section.pathParams) {
    paramMap.set(`path:${name}`, {
      name,
      in: "path",
      required: true,
      schema: { type: "string" },
    });
  }
  for (const qp of section.queryParams) {
    if (!paramMap.has(`query:${qp.name}`)) {
      paramMap.set(`query:${qp.name}`, {
        name: qp.name,
        in: "query",
        required: false,
        description: qp.description,
        schema: qp.schema,
      });
    }
  }
  if (section.isPaginated) {
    if (!paramMap.has("query:page")) {
      paramMap.set("query:page", {
        name: "page",
        in: "query",
        required: false,
        description: "Page number for pagination.",
        schema: { type: "integer" },
      });
    }
    if (!paramMap.has("query:per_page")) {
      paramMap.set("query:per_page", {
        name: "per_page",
        in: "query",
        required: false,
        description: "Number of results per page (default 30, max 100).",
        schema: { type: "integer" },
      });
    }
  }

  // Request body schema
  let requestBody = existing?.requestBody;
  if (
    section.method === "post" ||
    section.method === "put" ||
    section.method === "patch" ||
    section.requiredBodyProps.length > 0 ||
    section.optionalBodyProps.length > 0 ||
    section.exampleBody !== undefined
  ) {
    const bodyProps: Record<string, any> = {};
    const exampleSchema =
      section.exampleBody !== undefined &&
      typeof section.exampleBody === "object" &&
      !Array.isArray(section.exampleBody)
        ? inferSchema(section.exampleBody)
        : undefined;
    if (exampleSchema?.properties) {
      for (const [k, v] of Object.entries<any>(exampleSchema.properties)) {
        bodyProps[k] = v;
      }
    }
    const reqNames: string[] = [];
    for (const p of section.requiredBodyProps) {
      reqNames.push(p.name);
      bodyProps[p.name] =
        p.name in bodyProps ? mergeSchemas(bodyProps[p.name], p.schema) : p.schema;
      if (p.description) bodyProps[p.name] = { ...bodyProps[p.name], description: p.description };
    }
    for (const p of section.optionalBodyProps) {
      bodyProps[p.name] =
        p.name in bodyProps ? mergeSchemas(bodyProps[p.name], p.schema) : p.schema;
      if (p.description) bodyProps[p.name] = { ...bodyProps[p.name], description: p.description };
    }

    const newBodySchema: Record<string, any> = {
      type: "object",
      ...(Object.keys(bodyProps).length > 0 ? { properties: bodyProps } : {}),
      ...(reqNames.length > 0 ? { required: [...new Set(reqNames)] } : {}),
      additionalProperties: true,
    };

    if (
      Object.keys(bodyProps).length > 0 ||
      section.exampleBody !== undefined ||
      existing?.requestBody !== undefined
    ) {
      const mergedBodySchema = existing?.requestBody?.content?.["application/json"]?.schema
        ? mergeSchemas(existing.requestBody.content["application/json"].schema, newBodySchema)
        : newBodySchema;
      requestBody = {
        required: (mergedBodySchema.required?.length ?? 0) > 0,
        content: {
          "application/json": {
            schema: mergedBodySchema,
          },
        },
      };
    }
  }

  // Response schema
  const existingResponses: Record<string, any> = { ...existing?.responses };
  if (section.successStatus === "204") {
    existingResponses["204"] = { description: "No Content" };
  } else {
    const inferredResp =
      section.exampleResponse !== undefined
        ? inferSchema(section.exampleResponse)
        : { type: "object", additionalProperties: true };
    const prevRespSchema =
      existingResponses[section.successStatus]?.content?.["application/json"]?.schema ??
      existingResponses["200"]?.content?.["application/json"]?.schema ??
      existingResponses["201"]?.content?.["application/json"]?.schema;
    const statusKey = existing
      ? (Object.keys(existingResponses)[0] ?? section.successStatus)
      : section.successStatus;
    existingResponses[statusKey] = {
      description: "Success",
      content: {
        "application/json": {
          schema: prevRespSchema ? mergeSchemas(prevRespSchema, inferredResp) : inferredResp,
        },
      },
    };
  }

  return {
    operationId: existing?.operationId ?? headingToOpId(section.heading),
    summary: existing?.summary ?? section.heading,
    description: existing?.description ?? section.description,
    parameters: [...paramMap.values()],
    ...(requestBody ? { requestBody } : {}),
    responses: existingResponses,
  };
};

const OPERATION_ID_OVERRIDES: Record<string, string> = {
  "post /v2/organizations/{org_slug}/pipelines": "createPipeline",
  "post /v2/organizations/{org_slug}/clusters/{cluster_id}/queues": "createQueue",
};

/** Parse every Buildkite REST Markdown page under `specsRoot` into per-service OpenAPI specs. */
export const docsToOpenApi = (specsRoot: string): DocsToOpenApiResult => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(specsRoot, "_manifest.json"), "utf8"),
  ) as Manifest;

  const warnings: string[] = [];
  const byService = new Map<string, Record<string, Record<string, any>>>();
  const usedOpIds = new Map<string, Set<string>>();

  for (const relPath of manifest.restPages) {
    const slug = serviceSlugForPage(relPath);
    if (!slug) continue;

    const sections = parseMarkdownPage(specsRoot, relPath);
    if (sections.length === 0) {
      warnings.push(`${relPath}: no REST endpoints parsed`);
      continue;
    }

    if (!byService.has(slug)) byService.set(slug, {});
    if (!usedOpIds.has(slug)) usedOpIds.set(slug, new Set());
    const paths = byService.get(slug)!;
    const opIds = usedOpIds.get(slug)!;

    for (const section of sections) {
      // Fix known Buildkite doc curl typo: Remove a cluster maintainer omits `/maintainers/{id}`
      let sectionPath = section.path;
      let pathParams = section.pathParams;
      if (
        slug === "cluster_maintainers" &&
        section.method === "delete" &&
        sectionPath === "/v2/organizations/{org_slug}/clusters/{id}"
      ) {
        sectionPath = "/v2/organizations/{org_slug}/clusters/{cluster_id}/maintainers/{id}";
        pathParams = ["org_slug", "cluster_id", "id"];
      }
      const fixedSection: ParsedSection =
        sectionPath === section.path ? section : { ...section, path: sectionPath, pathParams };

      paths[fixedSection.path] ??= {};
      const existing = paths[fixedSection.path]![fixedSection.method];
      const built = buildOperation(fixedSection, existing);
      // Upstream doc fixups for merged/incomplete tables in buildkite/docs:
      if (slug === "cluster_maintainers" && fixedSection.method === "post") {
        const schema = built.requestBody?.content?.["application/json"]?.schema;
        if (schema?.properties && !("user" in schema.properties)) {
          schema.properties.user = {
            type: "string",
            description: "The UUID of the user to assign as a cluster maintainer.",
          };
        }
      }
      if (
        slug === "pipelines" &&
        fixedSection.method === "post" &&
        fixedSection.path === "/v2/organizations/{org_slug}/pipelines"
      ) {
        const schema = built.requestBody?.content?.["application/json"]?.schema;
        if (schema) {
          schema.required = ["name", "repository"];
        }
      }
      const overrideId = OPERATION_ID_OVERRIDES[`${fixedSection.method} ${fixedSection.path}`];
      if (overrideId) {
        built.operationId = overrideId;
      }
      if (!existing) {
        let opId = built.operationId as string;
        if (opIds.has(opId)) {
          let i = 2;
          while (opIds.has(`${opId}${i}`)) i++;
          opId = `${opId}${i}`;
          built.operationId = opId;
        }
        opIds.add(opId);
      }
      paths[fixedSection.path]![fixedSection.method] = built;
    }
  }

  const services: ServiceSpec[] = [];
  for (const [slug, paths] of [...byService.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (Object.keys(paths).length === 0) continue;
    services.push({
      slug,
      spec: {
        openapi: "3.1.0",
        info: {
          title: `Buildkite ${slug} API`,
          version: "2",
        },
        paths,
      },
    });
  }

  return { services, warnings };
};
