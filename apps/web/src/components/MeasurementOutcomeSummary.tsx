import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button, Spinner } from "@fluentui/react-components";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import type { MeasurementSource } from "../api/agent";
import "../i18n/measurementPlanChat";
import {
  getChannelTarget,
  type ChannelAttempt,
  type ChannelTarget,
  type StandaloneMeasurementPlan,
} from "../api/channelJobs";
import {
  classifyBrandRecommendation,
  isMeasurementFocus,
  measurementFocusTargets,
} from "../api/measurementFocus";
import {
  isExtractionActive,
  listObservationAnalyses,
} from "../api/observationAnalysis";
import { useProjectQuery, type MeasurementTarget } from "../api/projects";
import { decodeVerifiedMentions, type VerifiedMentions } from "../api/mentions";
import {
  decodeVerifiedRecommendations,
  type RecommendationItem,
} from "../api/recommendations";
import { useAuth } from "../auth/AuthProvider";
import {
  analysisRevisions,
  availableAnalysis,
  observationAnalysisKey,
} from "../pages/observationAnalysisResult";
import {
  answerSources,
  recommendationFocus,
  type SourcePage,
} from "./answerSources";
import { MeasurementQuestionSource } from "./MeasurementQuestionSource";
import { ObservationAnswer } from "./ObservationAnswer";
import { RetestQuestion } from "./RetestQuestion";
import { RetestCitations, type RetestBaseline } from "./RetestCitations";
import { recommendationFrequency } from "./recommendationComparison";
import { ObservedQueries } from "./ObservedQueries";
import {
  ChannelStatusLabel,
  matchSourceChannel,
  useSourceChannels,
} from "./SourceChannelStatus";
import "../i18n/measurementOutcome";
import "../pages/measurementMessages";
import "./MeasurementOutcomeSummary.css";

function RecommendationEvidence({ item }: { item: RecommendationItem }) {
  const { t } = useTranslation("measurementOutcome");
  return (
    <>
      <p>{item.reason || t("reasonMissing")}</p>
      <details>
        <summary>{t("evidence")}</summary>
        <blockquote>{item.evidence_quote}</blockquote>
        {item.brand_attribution && (
          <>
            <strong>{t("brandEvidence")}</strong>
            <p>{item.brand_attribution.name}</p>
            <blockquote>{item.brand_attribution.evidence_quote}</blockquote>
          </>
        )}
      </details>
    </>
  );
}

function Recommendation({ item }: { item: RecommendationItem }) {
  const { t } = useTranslation("measurementOutcome");
  return (
    <article className="measurement-outcome-item" aria-label={item.name}>
      <div className="measurement-outcome-item-heading">
        <strong>{item.name}</strong>
        <span>{t(`kind_${item.kind}`)}</span>
        <span>
          {item.rank === null
            ? t("unranked")
            : t("ranked", { rank: item.rank })}
        </span>
      </div>
      <RecommendationEvidence item={item} />
    </article>
  );
}

function Recommendations({ items }: { items: RecommendationItem[] }) {
  const { t } = useTranslation("measurementOutcome");
  const card = (item: RecommendationItem, index: number) => (
    <Recommendation
      key={`${item.kind}-${item.mention_order}-${index}`}
      item={item}
    />
  );
  return (
    <div className="measurement-outcome-items">
      {items.slice(0, 3).map(card)}
      {items.length > 3 && (
        <details>
          <summary>{t("more", { count: items.length - 3 })}</summary>
          <div className="measurement-outcome-items">
            {items.slice(3).map(card)}
          </div>
        </details>
      )}
    </div>
  );
}

function MentionDescription({ quote }: { quote: string }) {
  const { t } = useTranslation("measurementOutcome");
  const id = useId();
  const preview = useRef<HTMLQuoteElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const element = preview.current;
    if (!element || expanded) return;
    const measure = () =>
      setOverflows(element.scrollHeight > element.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [quote, expanded]);
  return (
    <div>
      <blockquote
        id={id}
        ref={preview}
        className={expanded ? undefined : "measurement-mention-preview"}
      >
        {quote}
      </blockquote>
      {(overflows || expanded) && (
        <Button
          size="small"
          appearance="subtle"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded((value) => !value)}
        >
          {t(
            expanded
              ? "collapseMentionDescription"
              : "expandMentionDescription",
          )}
        </Button>
      )}
    </div>
  );
}

function FocusMentions({
  focus,
  mentions,
  recommendedAs,
}: {
  focus: MeasurementTarget;
  mentions: VerifiedMentions | null;
  recommendedAs?: string;
}) {
  const { t } = useTranslation("measurementOutcome");
  const matches =
    mentions?.items.filter((item) => isMeasurementFocus(item, [focus])) ?? [];
  const description = (
    item: VerifiedMentions["items"][number],
    index: number,
  ) => (
    <div
      className="measurement-mention-description"
      key={`${item.kind}:${item.name}:${index}`}
    >
      {item.name !== focus.name && item.name !== recommendedAs && (
        <strong>{item.name}</strong>
      )}
      <p>
        {t(item.stance === null ? "stanceUnknown" : `stance_${item.stance}`)}
      </p>
      <MentionDescription quote={item.description_quote} />
    </div>
  );
  return (
    <div className="measurement-outcome-mentions">
      <p>
        {t(
          !mentions
            ? "mentionUnknown"
            : matches.length
              ? "mentioned"
              : mentions.coverage === "complete"
                ? "notMentioned"
                : "mentionPartial",
        )}
      </p>
      {matches.slice(0, 1).map(description)}
      {matches.length > 1 && (
        <details>
          <summary>{t("moreMentions", { count: matches.length - 1 })}</summary>
          <div className="measurement-outcome-column">
            {matches.slice(1).map(description)}
          </div>
        </details>
      )}
    </div>
  );
}

function ChannelStatus({
  tenantId,
  projectId,
  url,
}: {
  tenantId: string;
  projectId: string;
  url: string;
}) {
  const catalog = useSourceChannels(tenantId, projectId);
  return (
    <ChannelStatusLabel
      channel={catalog.data && matchSourceChannel(url, catalog.data)}
      pending={catalog.isPending}
      error={catalog.isError}
    />
  );
}

function CitationSources({
  sites,
  hasRecommendations,
  showContentClues,
}: {
  sites: ReturnType<typeof answerSources>["sites"];
  hasRecommendations: boolean;
  showContentClues: boolean;
}) {
  const { t } = useTranslation("measurementOutcome");
  const association = (item: RecommendationItem, index: number) => (
    <div
      key={`${item.kind}-${item.mention_order}-${index}`}
      className="measurement-citation-recommendation"
    >
      <strong>{item.name}</strong>
      <p>{item.reason || t("reasonMissing")}</p>
      {item.evidence_quote && (
        <details>
          <summary>{t("evidence")}</summary>
          <blockquote>{item.evidence_quote}</blockquote>
        </details>
      )}
    </div>
  );
  const page = ({
    url,
    recommendations: matches,
    focus,
    mentions,
  }: SourcePage) => {
    return (
      <li key={url} className="measurement-citation-page">
        <a href={url} target="_blank" rel="noopener noreferrer">
          {url}
        </a>
        {focus.size > 0 && (
          <p className="measurement-outcome-scope">
            {t("citationFocus", { name: [...focus].join(", ") })}
          </p>
        )}
        {mentions.map((mention, index) => (
          <div key={index} className="measurement-citation-recommendation">
            <strong>{mention.name}</strong>
            <p>
              {t(mention.stance ? `stance_${mention.stance}` : "stanceUnknown")}
            </p>
            {!matches.some(
              (item) => item.evidence_quote === mention.description_quote,
            ) && <blockquote>{mention.description_quote}</blockquote>}
          </div>
        ))}
        {showContentClues &&
          (matches.length ? (
            <div className="measurement-citation-associations">
              <p className="measurement-outcome-scope">
                {t("citationReasons")}
              </p>
              {matches.slice(0, 2).map(association)}
              {matches.length > 2 && (
                <details>
                  <summary>
                    {t("moreCitationReasons", { count: matches.length - 2 })}
                  </summary>
                  {matches.slice(2).map(association)}
                </details>
              )}
            </div>
          ) : !focus.size ? (
            <p className="measurement-outcome-scope">
              {t(
                !hasRecommendations
                  ? "citationAssociationUnknown"
                  : "citationUnlinked",
              )}
            </p>
          ) : null)}
      </li>
    );
  };
  const entries = [...sites];
  const source = ([host, urls]: [string, SourcePage[]]) => (
    <section
      key={host}
      className="measurement-citation-source"
      aria-label={host}
    >
      <h5>{host}</h5>
      <ul>{urls.slice(0, 2).map(page)}</ul>
      {urls.length > 2 && (
        <details>
          <summary>
            {t("moreCitationPages", { count: urls.length - 2 })}
          </summary>
          <ul>{urls.slice(2).map(page)}</ul>
        </details>
      )}
    </section>
  );
  return (
    <div className="measurement-outcome-column">
      {showContentClues && <p>{t("citationCluesHint")}</p>}
      {entries.slice(0, 3).map(source)}
      {entries.length > 3 && (
        <details>
          <summary>
            {t("moreCitationSources", { count: entries.length - 3 })}
          </summary>
          <div className="measurement-outcome-column">
            {entries.slice(3).map(source)}
          </div>
        </details>
      )}
    </div>
  );
}

export type SourceSelection = { host: string; reference: MeasurementSource };
type AskSource = (host: string, source: MeasurementSource) => void;

function AttemptSummary({
  planId,
  baseline,
  retest,
  askSource,
  inChat,
  tenantId,
  projectId,
  targetId,
  attempt,
  focusTargets,
  active,
  evaluationOnly,
  canSuggestContent,
}: {
  planId: string;
  baseline?: RetestBaseline;
  retest?: (answer: RetestBaseline) => ReactNode;
  tenantId: string;
  projectId: string;
  targetId: string;
  attempt: ChannelAttempt;
  focusTargets: readonly MeasurementTarget[];
  active: boolean;
  evaluationOnly: boolean;
  canSuggestContent: boolean;
  askSource: AskSource;
  inChat: boolean;
}) {
  const { session } = useAuth();
  const { t, i18n } = useTranslation("measurementOutcome");
  const { t: planT } = useTranslation("measurementPlanChat");
  const [params] = useSearchParams();
  const requestedRevision =
    params.get("target") === targetId &&
    params.get("attempt") === attempt.attempt_id
      ? params.get("analysisRevision")
      : null;
  const history = useInfiniteQuery({
    queryKey: observationAnalysisKey(
      session,
      tenantId,
      projectId,
      targetId,
      attempt.attempt_id,
    ),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      listObservationAnalyses(
        tenantId,
        projectId,
        targetId,
        attempt.attempt_id,
        pageParam,
        signal,
      ),
    getNextPageParam: (last) => last.next_after ?? undefined,
    enabled:
      active &&
      Boolean(session) &&
      Boolean(attempt.outcome) &&
      !attempt.outcome?.fixture,
    retry: false,
    refetchInterval: (query) =>
      active &&
      (isExtractionActive(query.state.data?.pages[0]?.extraction) ||
        query.state.data?.pages.some((page) =>
          page.items.some((item) => item.state !== "completed"),
        ))
        ? 3000
        : false,
  });
  const revisions = analysisRevisions(history.data);
  const primary = requestedRevision
    ? revisions.find(
        (revision) => revision.request.revision_id === requestedRevision,
      )
    : availableAnalysis(revisions);
  const { fetchNextPage, hasNextPage, isFetching, isError } = history;
  useEffect(() => {
    if (active && !primary && hasNextPage && !isFetching && !isError)
      void fetchNextPage();
  }, [active, primary, hasNextPage, isFetching, isError, fetchNextPage]);
  const savedAnswer =
    primary?.state === "completed" &&
    primary.result?.outcome.status === "grounded"
      ? primary.result.outcome
      : null;
  const grounded =
    savedAnswer ??
    (!requestedRevision &&
    attempt.outcome?.status === "observed" &&
    attempt.outcome.raw_answer?.trim()
      ? {
          raw_answer: attempt.outcome.raw_answer,
          citations: attempt.outcome.citations,
          audit: {} as Record<string, unknown>,
        }
      : null);
  const items = decodeVerifiedRecommendations(grounded?.audit.recommendations);
  const mentions = decodeVerifiedMentions(grounded?.audit.mentions);
  const pending =
    !attempt.outcome ||
    isExtractionActive(history.data?.pages[0]?.extraction) ||
    revisions.some((revision) => revision.state !== "completed");
  if (attempt.outcome?.fixture) return <p>{t("fixture")}</p>;
  if (history.isPending && attempt.outcome && !grounded)
    return <Spinner size="tiny" label={t("loading")} />;
  if (!grounded) {
    const status = attempt.outcome?.status;
    return (
      <div className="measurement-outcome-column">
        <p role="status">
          {t(
            requestedRevision
              ? "revisionMissing"
              : pending
                ? "pending"
                : status === "refused"
                  ? "refused"
                  : status &&
                      [
                        "failed",
                        "missing",
                        "login_required",
                        "unsupported",
                      ].includes(status)
                    ? "failed"
                    : "unknown",
          )}
        </p>
        {history.isError && (
          <>
            <p role="alert">{t("loadFailed")}</p>
            <Button onClick={() => void history.refetch()}>{t("retry")}</Button>
          </>
        )}
      </div>
    );
  }
  const ordered = [...(items ?? [])].sort(
    (a, b) => a.mention_order - b.mention_order,
  );
  const alternatives = ordered.filter(
    (item) => !recommendationFocus(item, focusTargets),
  );
  const { pages, sites, priorities } = answerSources(
    grounded.citations,
    canSuggestContent ? ordered : null,
    canSuggestContent ? mentions : null,
    focusTargets,
  );
  const foldEvidence =
    (inChat && priorities.length > 0) || baseline !== undefined;
  const Evidence = foldEvidence ? "details" : "div";
  return (
    <div className="measurement-outcome-column">
      {history.isError && (
        <>
          <p role="alert">{t("updateFailed")}</p>
          <Button onClick={() => void history.refetch()}>{t("retry")}</Button>
        </>
      )}
      {retest?.({ items, pages })}
      <p className="measurement-outcome-scope">
        {t("observed", {
          value: new Date(
            primary?.request.observed_at ?? attempt.outcome!.occurred_at,
          ).toLocaleString(i18n.resolvedLanguage),
        })}
      </p>
      <div className="measurement-outcome-grid">
        <section
          className="measurement-outcome-column measurement-verdict"
          aria-label={t(
            focusTargets.length ? "focusedTitle" : "recommendedTitle",
          )}
        >
          <h4>
            {t(focusTargets.length ? "focusedTitle" : "recommendedTitle")}
          </h4>
          {focusTargets.length ? (
            focusTargets.map((focus) => {
              const matches = ordered.filter((item) =>
                isMeasurementFocus(item, [focus]),
              );
              const affiliates = ordered.filter(
                (item) =>
                  classifyBrandRecommendation([item], focus) === "positive",
              );
              return (
                <section
                  className="measurement-outcome-column measurement-focus-result"
                  key={JSON.stringify([focus.kind, focus.name])}
                  aria-label={focus.name}
                >
                  <div className="measurement-outcome-item-heading">
                    <h5>{focus.name}</h5>
                    {matches.length === 1 && matches[0].name !== focus.name && (
                      <span>{t("matchedName", { name: matches[0].name })}</span>
                    )}
                    <span>
                      {t(
                        focus.kind === "brand"
                          ? "directBrand"
                          : `kind_${focus.kind}`,
                      )}
                    </span>
                    {baseline !== undefined ? (
                      <RetestRank
                        focus={focus}
                        before={baseline.items}
                        after={items}
                      />
                    ) : (
                      <>
                        <strong>
                          {items === null
                            ? t("noConclusion")
                            : matches.length
                              ? t("recommended")
                              : t("absent", { name: focus.name })}
                        </strong>
                        {matches.length === 1 && (
                          <span className="measurement-rank">
                            {matches[0].rank === null
                              ? t("unranked")
                              : t("ranked", { rank: matches[0].rank })}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                  <FocusMentions
                    focus={focus}
                    mentions={mentions}
                    recommendedAs={
                      matches.length === 1 ? matches[0].name : undefined
                    }
                  />
                  {matches.length === 1 ? (
                    <RecommendationEvidence item={matches[0]} />
                  ) : (
                    <Recommendations items={matches} />
                  )}
                  {focus.kind === "brand" && items !== null && (
                    <>
                      <strong>{t("affiliates")}</strong>
                      {affiliates.length ? (
                        <Recommendations items={affiliates} />
                      ) : (
                        <p>
                          {t(
                            classifyBrandRecommendation(ordered, focus) ===
                              "unknown"
                              ? "affiliatesUnknown"
                              : "affiliatesAbsent",
                          )}
                        </p>
                      )}
                    </>
                  )}
                </section>
              );
            })
          ) : items === null ? (
            <p>{t("noConclusion")}</p>
          ) : ordered.length ? (
            <Recommendations items={ordered} />
          ) : (
            <p>{t("noRecommendations")}</p>
          )}
          <div className="measurement-answer-evidence">
            {canSuggestContent && (
              <ObservedQueries queries={grounded.audit.search_queries} />
            )}
            <details>
              <summary>{t("answer")}</summary>
              <ObservationAnswer text={grounded.raw_answer} />
            </details>
          </div>
        </section>
        <div className="measurement-outcome-column">
          {baseline && (
            <RetestCitations before={baseline.pages} after={pages} />
          )}
          {priorities.length > 0 && (
            <section
              className="measurement-priorities"
              aria-label={t("priorityTitle")}
            >
              <h4>{t("priorityTitle")}</h4>
              <ol>
                {priorities.map(({ host, example, linked }) => (
                  <li key={host}>
                    <div className="measurement-source-actions">
                      <a
                        href={example.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {host}
                      </a>
                      {primary && (
                        <Button
                          size="small"
                          appearance="transparent"
                          aria-label={planT("askAbout", { host })}
                          onClick={() =>
                            askSource(host, {
                              plan_id: planId,
                              target_id: targetId,
                              revision_id: primary.request.revision_id,
                              citation_index: example.citationIndex,
                            })
                          }
                        >
                          {planT("askSource")}
                        </Button>
                      )}
                    </div>
                    <span>{t("priorityPages", { count: linked })}</span>
                    <ChannelStatus
                      tenantId={tenantId}
                      projectId={projectId}
                      url={example.url}
                    />
                    <p>
                      {example.focus.size
                        ? t("priorityFocus", { name: [...example.focus][0] })
                        : t(
                            example.recommendations[0].reason
                              ? "priorityCompare"
                              : "priorityExplore",
                            {
                              name: example.recommendations[0].name,
                            },
                          )}
                    </p>
                  </li>
                ))}
              </ol>
            </section>
          )}
          <Evidence className="measurement-breakdown">
            {foldEvidence && (
              <summary>
                {t(
                  focusTargets.length && alternatives.length
                    ? "breakdown"
                    : "allCitations",
                )}
              </summary>
            )}
            <div className="measurement-outcome-column">
              {focusTargets.length > 0 && items !== null && (
                <section
                  className="measurement-outcome-column"
                  aria-label={t("alternativesTitle")}
                >
                  <h4>{t("alternativesTitle")}</h4>
                  {alternatives.length ? (
                    <Recommendations items={alternatives} />
                  ) : (
                    <p>{t("noAlternatives")}</p>
                  )}
                </section>
              )}
              <section
                className="measurement-outcome-column"
                aria-label={t(
                  canSuggestContent && sites.size
                    ? "citationCluesTitle"
                    : "citationsTitle",
                )}
              >
                <h4>
                  {t(
                    canSuggestContent && sites.size
                      ? "citationCluesTitle"
                      : "citationsTitle",
                  )}
                </h4>
                {sites.size ? (
                  <CitationSources
                    sites={sites}
                    hasRecommendations={items !== null}
                    showContentClues={canSuggestContent}
                  />
                ) : (
                  <p>{t("sourceMissing")}</p>
                )}
              </section>
              <section
                className="measurement-outcome-column"
                aria-label={t(canSuggestContent ? "nextTitle" : "evidence")}
              >
                <h4>{t(canSuggestContent ? "nextTitle" : "evidence")}</h4>
                <p>
                  {t(
                    evaluationOnly
                      ? "evaluationOnly"
                      : !canSuggestContent
                        ? "unclassifiedOnly"
                        : sites.size
                          ? "nextWithSources"
                          : "nextWithoutSources",
                  )}
                </p>
              </section>
            </div>
          </Evidence>
        </div>
      </div>
    </div>
  );
}

function RetestRank({
  focus,
  before,
  after,
}: {
  focus: MeasurementTarget;
  before: RecommendationItem[] | null;
  after: RecommendationItem[] | null;
}) {
  const { t } = useTranslation("measurementOutcome");
  function result(items: RecommendationItem[] | null) {
    const sample = recommendationFrequency([{ items }], focus);
    if (!sample.valid) return t("unknownRank");
    if (!sample.recommended) return t("outsideList");
    const [rank] = sample.ranks.keys();
    return rank ? t("ranked", { rank }) : t("recommended");
  }
  return (
    <strong className="measurement-rank">
      {t("previousResult", { value: result(before) })} →{" "}
      <span>{result(after)}</span>
    </strong>
  );
}

function TargetSummary({
  planId,
  baseline,
  canRetest = false,
  askSource,
  inChat,
  tenantId,
  projectId,
  target,
  focusTargets,
  active,
}: {
  planId: string;
  baseline?: RetestBaseline;
  canRetest?: boolean;
  tenantId: string;
  projectId: string;
  target: ChannelTarget;
  askSource: AskSource;
  inChat: boolean;
  focusTargets: readonly MeasurementTarget[];
  active: boolean;
}) {
  const { session } = useAuth();
  const { t } = useTranslation("measurementOutcome");
  const { t: measurementT } = useTranslation("measurement");
  const [params] = useSearchParams();
  const detail = useQuery({
    queryKey: [
      "channel-target",
      session?.user.id,
      session?.operator.id,
      tenantId,
      projectId,
      target.target_id,
    ],
    queryFn: () => getChannelTarget(tenantId, projectId, target.target_id),
    enabled: active && Boolean(session),
    retry: false,
    refetchInterval: (query) =>
      !active || query.state.data?.attempts.at(-1)?.outcome ? false : 3000,
  });
  if (target.input.kind !== "measure") return null;
  const input = target.input;
  const requestedAttempt =
    params.get("target") === target.target_id ? params.get("attempt") : null;
  const attempts =
    detail.data?.attempts.filter(
      (attempt) => !requestedAttempt || attempt.attempt_id === requestedAttempt,
    ) ?? [];
  const canSuggestContent = input.question_binding
    ? input.question_binding.purpose === "optimization"
    : input.question_set_version === "ad_hoc.v1";
  const context = {
    tenantId,
    projectId,
    focusTargets,
    active,
    askSource,
    inChat,
  };
  return (
    <section
      className={
        baseline === undefined
          ? "measurement-outcome-target"
          : "measurement-outcome-column"
      }
      aria-label={baseline === undefined ? input.question : t("retestResult")}
    >
      {baseline === undefined && (
        <>
          <h3>{input.question}</h3>
          <div className="measurement-outcome-conditions">
            {input.question_binding?.purpose === "optimization" && (
              <MeasurementQuestionSource
                tenantId={tenantId}
                projectId={projectId}
                binding={input.question_binding}
                active={active}
              />
            )}
            <strong>{input.provider}</strong>
            <span>{t("model", { value: input.model })}</span>
            <span>
              {t("search", {
                value:
                  input.search_mode === "web_search"
                    ? measurementT("resultWebSearch")
                    : input.search_mode,
              })}
            </span>
            <span>
              {t("surface", {
                value:
                  input.surface === "consumer_web"
                    ? measurementT("resultConsumerWeb")
                    : input.surface,
              })}
            </span>
            <span>{t("market", { value: input.market })}</span>
            <span>{t("language", { value: input.language })}</span>
          </div>
        </>
      )}
      {detail.isError && (
        <>
          <p role="alert">{t(detail.data ? "updateFailed" : "loadFailed")}</p>
          <Button onClick={() => void detail.refetch()}>{t("retry")}</Button>
        </>
      )}
      {detail.isPending ? (
        <Spinner size="tiny" label={t("loading")} />
      ) : !detail.data ? null : !attempts.length ? (
        <p role="status">
          {t(requestedAttempt ? "revisionMissing" : "queued")}
        </p>
      ) : (
        attempts.map((attempt) => (
          <AttemptSummary
            key={attempt.attempt_id}
            {...context}
            planId={planId}
            baseline={baseline}
            targetId={target.target_id}
            attempt={attempt}
            evaluationOnly={
              input.question_binding?.purpose === "frozen_evaluation"
            }
            canSuggestContent={canSuggestContent}
            retest={(answer) =>
              canRetest &&
              canSuggestContent &&
              attempt === attempts.at(-1) && (
                <RetestQuestion
                  tenantId={tenantId}
                  projectId={projectId}
                  targetId={target.target_id}
                  input={input}
                >
                  {(plan) => (
                    <TargetSummary
                      {...context}
                      baseline={answer}
                      planId={plan.plan_id}
                      target={plan.targets[0]}
                    />
                  )}
                </RetestQuestion>
              )
            }
          />
        ))
      )}
    </section>
  );
}

/** Exact-plan evidence only: never infer recommendations from answer text or historical insights. */
export function MeasurementOutcomeSummary({
  tenantId,
  projectId,
  plan,
  active = true,
  discussionAction,
  onSelectSource,
}: {
  tenantId: string;
  projectId: string;
  plan: StandaloneMeasurementPlan;
  active?: boolean;
  discussionAction?: ReactNode;
  onSelectSource?: (selection: SourceSelection) => void;
}) {
  const navigate = useNavigate();
  const { session } = useAuth();
  const canRetest = session?.memberships?.some(
    (membership) =>
      membership.tenant_id === tenantId &&
      ["tenant_admin", "member"].includes(membership.role),
  );
  const chatPath = (measurementPlan: string) =>
    `/app/${encodeURIComponent(tenantId)}/${encodeURIComponent(projectId)}/chat?${new URLSearchParams({ measurementPlan })}`;
  const askSource: AskSource = (host, source) => {
    const selection = { host, reference: source };
    if (onSelectSource) onSelectSource(selection);
    else
      navigate(chatPath(source.plan_id), {
        state: { measurementSource: selection },
      });
  };
  const { t } = useTranslation("measurementOutcome");
  const project = useProjectQuery(tenantId, projectId);
  const [params] = useSearchParams();
  const focusTargets = measurementFocusTargets(project.data?.settings);
  const selectedTarget = params.get("target");
  return (
    <section className="measurement-outcome" aria-label={t("title")}>
      <div className="measurement-outcome-heading">
        <h3>{t("title")}</h3>
        {discussionAction ?? (
          <Link
            className="measurement-outcome-discuss"
            to={chatPath(plan.plan_id)}
          >
            {t("discuss")}
          </Link>
        )}
      </div>
      {project.isPending && <p role="status">{t("focusLoading")}</p>}
      {project.isError && <p role="alert">{t("focusFailed")}</p>}
      {plan.targets
        .filter(
          (target) =>
            target.input.kind === "measure" &&
            (!selectedTarget || target.target_id === selectedTarget),
        )
        .map((target) => (
          <TargetSummary
            key={target.target_id}
            planId={plan.plan_id}
            canRetest={canRetest}
            inChat={Boolean(discussionAction)}
            {...{
              tenantId,
              projectId,
              target,
              focusTargets,
              active,
              askSource,
            }}
          />
        ))}
    </section>
  );
}
