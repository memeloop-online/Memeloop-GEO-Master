import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { groundMentions } from "../src/observation-mentions.mjs";
import { validateAiObservation } from "../src/ai-observation-grounding.mjs";
import { interpretObservation } from "../src/ai-observation-parser.mjs";
import { groundSavedObservation } from "../src/saved-observation-grounding.mjs";

const quotes = [
  "Example A is recommended for its quiet operation.",
  "Example B is not recommended because its filter is unreliable.",
  "Example C is compact but noisy.",
  "Example D is a desktop purifier.",
  "Example E has an unclear assessment.",
];
const items = quotes.map((description_quote, index) => ({
  name: `Example ${String.fromCharCode(65 + index)}`,
  kind: "product",
  description_quote,
  stance: ["positive", "negative", "mixed", "neutral", null][index],
  citation_urls: index === 0 ? ["https://example.org/review"] : [],
}));
const answer = quotes.join("\n");
const document = {
  messages: [
    {
      finished: true,
      searched: true,
      answer,
      url: "https://example.org/review",
      used: true,
      search_candidates: [{ name: "Candidate only" }],
      question: "What about Question only?",
    },
  ],
};
const recommendation = {
  name: "Example A",
  kind: "product",
  mention_order: 1,
  rank: null,
  reason: "quiet operation",
  evidence_quote: quotes[0],
  citation_urls: ["https://example.org/review"],
  brand_attribution: null,
};
const proposal = {
  completion: "complete",
  completion_evidence: [{ path: "/messages/0/finished" }],
  search_used: "yes",
  search_evidence: [{ path: "/messages/0/searched" }],
  answer_segments: [{ path: "/messages/0/answer" }],
  citations: [
    { url: { path: "/messages/0/url" }, usage: { path: "/messages/0/used" } },
  ],
  recommendations: [recommendation],
  mentions: { coverage: "complete", items },
};
const saved = (candidate = proposal, source = document) => {
  const source_json = JSON.stringify(source);
  return {
    source_json,
    source_sha256: createHash("sha256").update(source_json).digest("hex"),
    candidate_json: JSON.stringify(candidate),
    prompt_version: "geo.observation.extract.v8",
    parser_version: "geo.observation.extract.v10",
    protocol: { model: "synthetic", search_mode: "official_search" },
  };
};

test("independent mentions retain model-assigned negative, mixed, neutral and unknown attitudes", () => {
  const result = validateAiObservation(document, proposal);
  assert.equal(result.raw_answer, answer);
  assert.deepEqual(result.audit.mentions, {
    version: "geo.mentions.v1",
    status: "verified",
    coverage: "complete",
    items,
  });
  assert.deepEqual(result.audit.recommendations.items, [recommendation]);
  // This boundary does not override the model's semantic judgment with words.
  const changed = structuredClone(proposal);
  changed.mentions.items[1].stance = "positive";
  assert.equal(
    validateAiObservation(document, changed).audit.mentions.items[1].stance,
    "positive",
  );
});

test("complete empty, partial empty and missing mention analysis are distinct", () => {
  for (const coverage of ["complete", "partial"]) {
    const candidate = {
      ...proposal,
      recommendations: [],
      mentions: { coverage, items: [] },
    };
    const result = groundSavedObservation(saved(candidate));
    assert.equal(result.outcome.status, "grounded");
    assert.deepEqual(result.outcome.audit.mentions, {
      version: "geo.mentions.v1",
      status: "verified",
      coverage,
      items: [],
    });
  }
  const { mentions: _, ...candidate } = proposal;
  const result = groundSavedObservation(saved(candidate));
  assert.equal(result.outcome.raw_answer, answer);
  assert.equal(result.outcome.audit.mentions.status, "unverified");
  assert.equal(result.outcome.audit.mentions.coverage, "partial");
});

test("invalid mention structure, quotes or citations cannot erase answer or recommendations", () => {
  const invalid = [
    null,
    [],
    { coverage: "complete" },
    { coverage: "unknown", items: [] },
    { ...proposal.mentions, extra: true },
    ...[
      { name: "Invented" },
      { name: " " },
      { name: "x".repeat(501) },
      { kind: "store" },
      { description_quote: "A paraphrased evaluation." },
      { description_quote: quotes[0] + "x".repeat(8001) },
      { description_quote: quotes[1] },
      { description_quote: "Candidate only" },
      { name: "Candidate only", description_quote: "Candidate only" },
      { name: "Question only", description_quote: "What about Question only?" },
      { stance: "recommended" },
      { stance: undefined },
      { citation_urls: ["https://example.org/unused"] },
      { citation_urls: ["https://example.org/review#invented"] },
      { citation_urls: "https://example.org/review" },
      { citation_urls: Array(51).fill("https://example.org/review") },
      { extra: true },
    ].map((patch) => ({
      coverage: "complete",
      items: [{ ...items[0], ...patch }],
    })),
    { coverage: "complete", items: [items[0], items[0]] },
  ];
  for (const mentions of invalid) {
    const result = groundSavedObservation(saved({ ...proposal, mentions }));
    assert.equal(result.outcome.status, "grounded");
    assert.equal(result.outcome.raw_answer, answer);
    assert.deepEqual(result.outcome.citations, ["https://example.org/review"]);
    assert.deepEqual(result.outcome.audit.recommendations.items, [
      recommendation,
    ]);
    assert.deepEqual(result.outcome.audit.mentions, {
      version: "geo.mentions.v1",
      status: "unverified",
      coverage: "partial",
      items: [],
    });
  }
});

test("verified recommendation absent from a complete inventory downgrades coverage without fabricating a mention", () => {
  for (const mentions of [
    { coverage: "complete", items: [] },
    { coverage: "complete", items: [{ ...items[0], kind: "brand" }] },
    { coverage: "complete", items: [{ ...items[0], name: "Example" }] },
  ]) {
    const result = validateAiObservation(document, { ...proposal, mentions });
    assert.equal(result.audit.mentions.status, "verified");
    assert.equal(result.audit.mentions.coverage, "partial");
    assert.deepEqual(result.audit.mentions.items, mentions.items);
  }
  const withBrand = {
    ...proposal,
    recommendations: [
      {
        ...recommendation,
        brand_attribution: { name: "Example", evidence_quote: quotes[0] },
      },
    ],
  };
  assert.equal(
    validateAiObservation(document, withBrand).audit.mentions.coverage,
    "complete",
  );
});

test("valid mention count and byte limits produce partial retained evidence without changing other projections", () => {
  const many = Array.from({ length: 101 }, (_, index) => ({
    name: `Item ${index}`,
    kind: "service",
    description_quote: `Item ${index} exists.`,
    stance: "neutral",
    citation_urls: [],
  }));
  const result = groundMentions(
    { coverage: "complete", items: many },
    many.map((item) => item.description_quote).join("\n"),
    [],
  );
  assert.equal(result.status, "verified");
  assert.equal(result.coverage, "partial");
  assert.deepEqual(result.items, many.slice(0, 100));
  const longAnswer = answer + "\n" + "x".repeat(7500);
  const large = items.map((item) => ({
    ...item,
    description_quote: longAnswer,
    citation_urls: [],
  }));
  const more = [
    ...large,
    ...large.map((item) => ({ ...item, kind: "service" })),
  ];
  const source = {
    messages: [{ ...document.messages[0], answer: longAnswer }],
  };
  const grounded = groundSavedObservation(
    saved(
      { ...proposal, mentions: { coverage: "complete", items: more } },
      source,
    ),
  );
  assert.equal(grounded.outcome.status, "grounded");
  assert.equal(grounded.outcome.raw_answer, longAnswer);
  assert.deepEqual(grounded.outcome.audit.recommendations.items, [
    recommendation,
  ]);
  assert.equal(grounded.outcome.audit.mentions.coverage, "partial");
  assert.ok(grounded.outcome.audit.mentions.items.length < more.length);
  assert.ok(grounded.outcome.audit.mentions.items.length > 0);
  assert.ok(
    Buffer.byteLength(JSON.stringify(grounded.outcome.audit.mentions)) <= 64000,
  );
});

test("saved audit pressure drops optional mentions before recommendations or answer provenance", () => {
  const longAnswer = answer + "\n" + "x".repeat(7500);
  const source = {
    messages: [
      {
        ...document.messages[0],
        answer: longAnswer,
        fragments: Array.from({ length: 2800 }, () => ({ text: "x" })),
      },
    ],
  };
  const candidate = {
    ...proposal,
    answer_segments: [
      ...proposal.answer_segments,
      {
        array_path: "/messages/0/fragments",
        start_index: 0,
        end_index: 2800,
        item_path: "/text",
      },
    ],
    mentions: {
      coverage: "complete",
      items: items.map((item) => ({ ...item, description_quote: longAnswer })),
    },
  };
  const result = groundSavedObservation(saved(candidate, source));
  const { mentions: _candidateMentions, ...withoutMentions } = candidate;
  const baseline = groundSavedObservation(saved(withoutMentions, source));
  assert.equal(result.outcome.status, "grounded");
  assert.equal(result.candidate_json, JSON.stringify(candidate));
  assert.equal(result.outcome.raw_answer, longAnswer + "x".repeat(2800));
  assert.equal(result.outcome.audit.mentions, undefined);
  assert.deepEqual(
    result.outcome.audit.recommendations,
    baseline.outcome.audit.recommendations,
  );
  const { mentions: _baselineMentions, ...baseAudit } = baseline.outcome.audit;
  assert.deepEqual(result.outcome.audit, baseAudit);
  assert.ok(Buffer.byteLength(JSON.stringify(result.outcome.audit)) <= 512000);
});

test("same live extraction saves source and extracts mentions once for arbitrary provider schemas", async () => {
  for (const provider of ["kimi", "deepseek", "synthetic-new-provider"]) {
    let calls = 0;
    const evidence = [];
    const result = await interpretObservation(document, {
      provider,
      onEvidence: (record) => {
        evidence.push(record);
      },
      browserExtract: async (prompt) => {
        calls++;
        assert.equal(evidence[0].phase, "source");
        assert.match(prompt, /Independently extract mentions/u);
        assert.match(prompt, /negative-only mention belongs in mentions/u);
        assert.match(
          prompt,
          /question echoes, thinking, tool\/search candidate lists/u,
        );
        assert.match(
          prompt,
          /Neutral means descriptive without evaluation; null means uncertain/u,
        );
        return {
          extracted: proposal,
          model: "synthetic-parser",
          surface: "consumer_web",
        };
      },
      apiExtract: async () => {
        throw Error("unexpected second extraction");
      },
    });
    assert.equal(calls, 1);
    assert.equal(result.raw_answer, answer);
    assert.deepEqual(result.audit.mentions.items, items);
    assert.equal(result.audit.prompt_version, "geo.observation.extract.v8");
    assert.equal(
      JSON.parse(evidence[0].source_json).messages[0].answer,
      answer,
    );
    assert.deepEqual(
      evidence.map((item) => item.phase),
      ["source", "candidate"],
    );
  }
});

test("invalid optional mentions do not trigger another live extraction route", async () => {
  let browserCalls = 0;
  let apiCalls = 0;
  const result = await interpretObservation(document, {
    browserExtract: async () => {
      browserCalls++;
      return {
        extracted: {
          ...proposal,
          mentions: {
            coverage: "complete",
            items: [{ ...items[0], description_quote: "Invented" }],
          },
        },
        model: "synthetic-parser",
        surface: "consumer_web",
      };
    },
    apiExtract: async () => {
      apiCalls++;
      return null;
    },
  });
  assert.equal(browserCalls, 1);
  assert.equal(apiCalls, 0);
  assert.equal(result.raw_answer, answer);
  assert.deepEqual(result.audit.recommendations.items, [recommendation]);
  assert.equal(result.audit.mentions.status, "unverified");
});

test("previous prompt and parser versions do not replay into mention coverage", () => {
  const input = saved();
  for (const versions of [
    {
      prompt_version: "geo.observation.extract.v5",
      parser_version: "geo.observation.extract.v7",
    },
    {
      prompt_version: "geo.observation.extract.v5",
      parser_version: input.parser_version,
    },
    {
      prompt_version: input.prompt_version,
      parser_version: "geo.observation.extract.v7",
    },
  ]) {
    const result = groundSavedObservation({ ...input, ...versions });
    assert.equal(result.outcome.status, "unverified");
    assert.equal(result.outcome.reason, "version_rejected");
  }
});
