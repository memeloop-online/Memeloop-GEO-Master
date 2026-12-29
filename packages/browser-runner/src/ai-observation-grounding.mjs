import { createHash } from "node:crypto";
import { projectDeepseekSource } from "./deepseek-source-projection.mjs";
import { groundMentions } from "./observation-mentions.mjs";

const MAX_ANSWER_BYTES = 100_000;
const MAX_AUDIT_BYTES = 512;
const MAX_SEGMENTS = 32_768;
const MAX_CITATIONS = 50;
const entityKinds = ["product", "restaurant", "brand", "service", "other"];

const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function pointer(document, path) {
  // Audit metadata must never become provider answer/search/completion evidence.
  if (
    typeof path !== "string" ||
    !/^\/(?:messages|rendered_text)(?:\/|$)/u.test(path) ||
    path.length > 2048
  )
    return null;
  let current = document;
  for (const escaped of path.slice(1).split("/")) {
    if (/~(?![01])/u.test(escaped)) return null;
    const key = escaped.replaceAll("~1", "/").replaceAll("~0", "~");
    if (["__proto__", "prototype", "constructor"].includes(key)) return null;
    if (Array.isArray(current)) {
      if (!/^(?:0|[1-9]\d*)$/u.test(key)) return null;
      const index = Number(key);
      if (!Number.isSafeInteger(index) || index >= current.length) return null;
      current = current[index];
    } else if (object(current) && Object.hasOwn(current, key)) {
      current = current[key];
    } else {
      return null;
    }
  }
  return { path, value: current };
}

function nonempty(value) {
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "number") return Number.isFinite(value) && value !== 0;
  if (typeof value === "boolean") return value === true;
  if (Array.isArray(value)) return value.length > 0;
  return object(value) && Object.keys(value).length > 0;
}

function publicUrl(value) {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > 2048)
    return false;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (
      !["http:", "https:"].includes(url.protocol) ||
      !host ||
      url.username ||
      url.password ||
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.startsWith("[") ||
      !host.includes(".") ||
      host.endsWith(".local") ||
      host.endsWith(".test") ||
      host.endsWith(".invalid")
    )
      return false;
    const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u);
    if (ipv4) {
      const parts = ipv4.slice(1).map(Number);
      if (
        parts.some((part) => part > 255) ||
        parts[0] === 0 ||
        parts[0] === 10 ||
        parts[0] === 127 ||
        parts[0] >= 224 ||
        (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) ||
        (parts[0] === 169 && parts[1] === 254) ||
        (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
        (parts[0] === 192 && (parts[1] === 0 || parts[1] === 168)) ||
        (parts[0] === 198 && [18, 19, 51].includes(parts[1])) ||
        (parts[0] === 203 && parts[1] === 0 && parts[2] === 113)
      )
        return false;
    }
    return true;
  } catch {
    return false;
  }
}

function auditValue(value) {
  let encoded;
  try {
    encoded = JSON.stringify(value);
  } catch {
    return null;
  }
  if (encoded === undefined) return null;
  const bytes = Buffer.byteLength(encoded, "utf8");
  if (bytes <= MAX_AUDIT_BYTES) return { value };
  let preview = "";
  for (const character of encoded) {
    if (Buffer.byteLength(preview + character, "utf8") > MAX_AUDIT_BYTES) break;
    preview += character;
  }
  return {
    preview,
    byte_length: bytes,
    sha256: createHash("sha256").update(encoded, "utf8").digest("hex"),
  };
}

function groundRecommendations(value, answer, citations) {
  const unverified = {
    version: "geo.recommendations.v2",
    status: "unverified",
    items: [],
  };
  if (!Array.isArray(value) || value.length > 100) return unverified;
  const names = new Set();
  const items = [];
  const keys = [
    "name",
    "kind",
    "mention_order",
    "rank",
    "reason",
    "evidence_quote",
    "citation_urls",
    "brand_attribution",
  ];
  for (const item of value) {
    if (
      !object(item) ||
      Object.keys(item).length !== keys.length ||
      keys.some((key) => !Object.hasOwn(item, key)) ||
      typeof item.name !== "string" ||
      !item.name.trim() ||
      item.name.length > 500 ||
      names.has(item.name) ||
      !entityKinds.includes(item.kind) ||
      item.mention_order !== items.length + 1 ||
      !(
        item.rank === null ||
        (Number.isSafeInteger(item.rank) && item.rank > 0)
      ) ||
      typeof item.evidence_quote !== "string" ||
      item.evidence_quote.length > 8000 ||
      !item.evidence_quote.includes(item.name) ||
      !answer.includes(item.evidence_quote) ||
      !(
        item.brand_attribution === null ||
        (item.kind === "product" &&
          object(item.brand_attribution) &&
          Object.keys(item.brand_attribution).length === 2 &&
          Object.hasOwn(item.brand_attribution, "name") &&
          Object.hasOwn(item.brand_attribution, "evidence_quote") &&
          typeof item.brand_attribution.name === "string" &&
          item.brand_attribution.name.trim().length > 0 &&
          item.brand_attribution.name.length <= 500 &&
          typeof item.brand_attribution.evidence_quote === "string" &&
          item.brand_attribution.evidence_quote.length <= 8000 &&
          item.brand_attribution.evidence_quote.includes(item.name) &&
          item.brand_attribution.evidence_quote.includes(
            item.brand_attribution.name,
          ) &&
          answer.includes(item.brand_attribution.evidence_quote))
      ) ||
      !(
        item.reason === null ||
        (typeof item.reason === "string" &&
          item.reason.length > 0 &&
          item.reason.length <= 4000 &&
          answer.includes(item.reason))
      ) ||
      !Array.isArray(item.citation_urls) ||
      item.citation_urls.length > MAX_CITATIONS ||
      item.citation_urls.some((url) => !citations.includes(url))
    )
      return unverified;
    names.add(item.name);
    items.push(Object.fromEntries(keys.map((key) => [key, item[key]])));
  }
  return { ...unverified, status: "verified", items };
}

/**
 * Fixed-vocabulary explanation of a rejected candidate. This is diagnostic
 * only: the validator below remains the sole authority for acceptance.
 */
export function observationRejectionReason(document, extracted) {
  let reason;
  validateObservation(document, extracted, (code) => {
    reason ??= code;
    return null;
  });
  return reason ?? "grounding_rejected";
}

/**
 * Ground a model's proposed observation in the original framed response and,
 * optionally, read-only page text. This proves source paths and exact bytes,
 * not the model's semantic judgment that those fields mean official search.
 */
export function validateAiObservation(document, extracted, question) {
  const result = validateObservation(document, extracted, () => null);
  if (!result || typeof question !== "string" || !question.trim())
    return result;
  // A partial list could misclassify a named question as open for another target.
  const subjects = extracted.named_entities;
  if (
    Array.isArray(subjects) &&
    subjects.every(
      (item) =>
        object(item) &&
        Object.keys(item).length === 2 &&
        typeof item.name === "string" &&
        item.name.trim() &&
        question.includes(item.name) &&
        entityKinds.includes(item.kind),
    )
  )
    result.audit.named_entities = subjects;
  return result;
}

function queryArray(document, path, updates) {
  if (!Array.isArray(pointer(document, path)?.value)) return false;
  const container = pointer(
    document,
    path.slice(0, path.lastIndexOf("/")),
  )?.value;
  if (path.endsWith("/v")) return updates.has(path);
  if (path.endsWith("/search/keywords")) return true;
  return (
    path.endsWith("/queries") &&
    (container?.type === "SEARCH" ||
      container?.type === "TOOL_SEARCH" ||
      path.endsWith("/tool/queries") ||
      path.endsWith("/search/queries"))
  );
}

// The model selects terms; only copy strings from its cited search arrays.
function groundSearchQueries(document, extracted, answerSegments) {
  if (!Array.isArray(extracted.search_queries)) return [];
  const arrays = new Set(extracted.search_evidence.map(({ path }) => path));
  const updates = new Set();
  if (extracted.search_evidence.some(({ path }) => path.endsWith("/v")))
    projectDeepseekSource(document, undefined, updates);
  const terms = new Set();
  for (const selection of extracted.search_queries.slice(0, 20)) {
    if (!object(selection) || Object.keys(selection).length !== 1) continue;
    const path = selection.path;
    if (typeof path !== "string" || !path.startsWith("/messages/")) continue;
    const parent = path.slice(0, path.lastIndexOf("/"));
    if (!arrays.has(parent) || !queryArray(document, parent, updates)) continue;
    if (answerSegments.some((segment) => segment.path === path)) continue;
    const term = pointer(document, path)?.value;
    if (
      typeof term !== "string" ||
      !term.trim() ||
      Buffer.byteLength(term, "utf8") > 512 ||
      /\p{Cc}|https?:\/\/|[\w.+-]+@[\w.-]+\.|\bbearer\s+\S+|(?:password|token|api[_-]?key)\s*[=:]|\bsk-[\w-]{16,}/iu.test(
        term,
      )
    )
      continue;
    terms.add(term);
  }
  return [...terms];
}

// Acceptance and diagnostics share the exact checks; the callback receives
// fixed vocabulary only, never source values, paths, quotes or identifiers.
function validateObservation(document, extracted, reject) {
  if (
    !object(document) ||
    !Array.isArray(document.messages) ||
    !object(extracted) ||
    !Array.isArray(extracted.answer_segments) ||
    extracted.answer_segments.length > MAX_SEGMENTS ||
    !Array.isArray(extracted.citations) ||
    extracted.citations.length > MAX_CITATIONS
  )
    return reject("shape_rejected");
  const keys = new Set([
    "completion",
    "completion_evidence",
    "search_used",
    "search_evidence",
    "search_queries",
    "named_entities",
    "answer_segments",
    "citations",
    "recommendations",
    "mentions",
  ]);
  if (
    Object.keys(extracted).some((key) => !keys.has(key)) ||
    !["complete", "incomplete", "unknown"].includes(extracted.completion) ||
    !["yes", "no", "unknown"].includes(extracted.search_used) ||
    !Array.isArray(extracted.completion_evidence) ||
    !Array.isArray(extracted.search_evidence) ||
    extracted.completion_evidence.length > 256 ||
    extracted.search_evidence.length > 256
  )
    return reject("shape_rejected");
  if (extracted.completion !== "complete" || extracted.search_used !== "yes")
    return reject("model_unverified");
  if (
    !extracted.completion_evidence.length ||
    !extracted.search_evidence.length
  )
    return reject("evidence_empty");

  const refs = [];
  // Scalars including false/0 can be exact evidence; interpreting their meaning
  // belongs to the model, not a provider-field/status allowlist.
  const selectedEvidence = (value) =>
    typeof value === "number"
      ? Number.isFinite(value)
      : typeof value === "boolean"
        ? true
        : nonempty(value);
  const resolve = (
    candidate,
    role,
    valid = nonempty,
    allowQuote = false,
    invalidReason = "evidence_empty",
  ) => {
    if (!object(candidate) || typeof candidate.path !== "string")
      return reject("path_rejected");
    if (Object.keys(candidate).some((key) => !["path", "quote"].includes(key)))
      return reject("shape_rejected");
    const found = pointer(document, candidate.path);
    if (!found) return reject("path_rejected");
    let selected = found.value;
    if (allowQuote && Object.hasOwn(candidate, "quote")) {
      if (
        typeof selected !== "string" ||
        typeof candidate.quote !== "string" ||
        !candidate.quote ||
        !selected.includes(candidate.quote) ||
        selected.indexOf(candidate.quote) !==
          selected.lastIndexOf(candidate.quote)
      )
        return reject(
          role === "citation_url" ? "citation_rejected" : "quote_rejected",
        );
      selected = candidate.quote;
    }
    if (!valid(selected)) return reject(invalidReason);
    const value = auditValue(selected);
    if (!value) return reject("shape_rejected");
    refs.push({
      role,
      path: found.path,
      ...(allowQuote && candidate.quote !== undefined
        ? { quote: candidate.quote }
        : {}),
      ...value,
    });
    return selected;
  };
  for (const [entries, role] of [
    [extracted.completion_evidence, "completion"],
    [extracted.search_evidence, "search_activity"],
  ]) {
    for (const entry of entries)
      if (resolve(entry, role, selectedEvidence, true) === null) return null;
  }

  const expanded = [];
  for (const segment of extracted.answer_segments) {
    if (object(segment) && Object.hasOwn(segment, "array_path")) {
      if (
        Object.keys(segment).length !== 4 ||
        !["array_path", "start_index", "end_index", "item_path"].every((key) =>
          Object.hasOwn(segment, key),
        )
      )
        return reject("shape_rejected");
      const array = pointer(document, segment.array_path)?.value;
      if (!Array.isArray(array)) return reject("path_rejected");
      if (
        !Number.isSafeInteger(segment.start_index) ||
        !Number.isSafeInteger(segment.end_index) ||
        segment.start_index < 0 ||
        segment.start_index >= segment.end_index ||
        segment.end_index > array.length
      )
        return reject("answer_bounds_rejected");
      if (
        typeof segment.item_path !== "string" ||
        segment.item_path.length > 2048 ||
        (segment.item_path !== "" && !segment.item_path.startsWith("/"))
      )
        return reject("path_rejected");
      if (
        expanded.length + segment.end_index - segment.start_index >
        MAX_SEGMENTS
      )
        return reject("shape_rejected");
      for (let index = segment.start_index; index < segment.end_index; index++)
        expanded.push({
          path: `${segment.array_path}/${index}${segment.item_path}`,
        });
    } else {
      if (expanded.length >= MAX_SEGMENTS) return reject("shape_rejected");
      expanded.push(segment);
    }
  }
  const segments = [];
  let answerBytes = 0;
  for (const segment of expanded) {
    if (!object(segment)) return reject("shape_rejected");
    const source = resolve(
      segment,
      "answer_source",
      (value) => typeof value === "string" && value.length > 0,
      false,
      "answer_type_rejected",
    );
    if (source === null) return null;
    const hasQuote = Object.hasOwn(segment, "quote");
    let start = 0;
    let end = source.length;
    if (hasQuote) {
      if (typeof segment.quote !== "string" || !segment.quote)
        return reject("quote_rejected");
      start = source.indexOf(segment.quote);
      if (start < 0 || source.lastIndexOf(segment.quote) !== start)
        return reject("quote_rejected");
      end = start + segment.quote.length;
    }
    const exact = source.slice(start, end);
    if (
      !exact.length ||
      /[\uD800-\uDBFF]$/u.test(source.slice(0, start)) ||
      /^[\uDC00-\uDFFF]/u.test(source.slice(start)) ||
      /[\uD800-\uDBFF]$/u.test(exact)
    )
      return reject("unicode_rejected");
    answerBytes += Buffer.byteLength(exact, "utf8");
    if (answerBytes > MAX_ANSWER_BYTES) return reject("answer_too_large");
    segments.push(exact);
    refs.push({
      role: "answer_segment",
      path: segment.path,
      start,
      end,
      ...auditValue(exact),
    });
  }
  const rawAnswer = segments.join("");
  if (!rawAnswer.trim()) return reject("answer_empty");
  if (Buffer.byteLength(rawAnswer, "utf8") > MAX_ANSWER_BYTES)
    return reject("answer_too_large");

  const citations = [];
  for (const citation of extracted.citations) {
    if (!object(citation)) return reject("shape_rejected");
    if (Object.keys(citation).some((key) => !["url", "usage"].includes(key)))
      return reject("shape_rejected");
    const url = resolve(
      citation.url,
      "citation_url",
      publicUrl,
      true,
      "citation_rejected",
    );
    const usage = resolve(
      citation.usage,
      "citation_usage",
      selectedEvidence,
      true,
    );
    if (!url || usage === null) return null;
    if (!citations.includes(url)) citations.push(url);
  }
  const recommendations = groundRecommendations(
    extracted.recommendations,
    rawAnswer,
    citations,
  );
  const queries = groundSearchQueries(document, extracted, expanded);
  return {
    raw_answer: rawAnswer,
    citations,
    completion: "complete",
    search_used: "yes",
    audit: {
      method: "llm_grounded",
      refs,
      ...(queries.length && { search_queries: queries }),
      mentions: groundMentions(
        extracted.mentions,
        rawAnswer,
        citations,
        recommendations,
      ),
      recommendations,
    },
  };
}
