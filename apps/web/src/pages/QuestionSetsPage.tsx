import { useEffect, useState } from "react";
import {
  Badge,
  Button,
  Card,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Select,
  Textarea,
} from "@fluentui/react-components";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useAuth } from "../auth/AuthProvider";
import { membershipForTenant, queryScopeFor } from "../auth/types";
import { ApiError } from "../api/client";
import { formatUiDate } from "../i18n";
import { intentLabel } from "../i18n/measurementImpact";
import {
  createIdempotencyKey,
  createQuestionSet,
  getQuestionSetVersion,
  listAllQuestionSets,
  listAllQuestionSetVersions,
  reviseQuestionSet,
  type QuestionDraft,
  type QuestionSetVersion,
} from "../api/questions";
import { EmptyState, ErrorState, LoadingState } from "../components/AsyncState";
import { QuestionSubjects, subjectKinds } from "../components/QuestionSubjects";
import { CitationInsightsPanel } from "./CitationInsightsPanel";
import { StandaloneMeasurementPanel } from "./StandaloneMeasurementPanel";
import { SerpMeasurementPanel } from "./SerpMeasurementPanel";
import { TopicQuestionGenerator } from "./TopicQuestionGenerator";
import { MeasurementFocusPanel } from "../components/MeasurementFocusPanel";
import { sourceLabelKey } from "./measurementMessages";
import "./QuestionSetsPage.css";

type EditableQuestion = QuestionDraft & { localId: string };
type RevisionDraft = {
  baseVersionId: string;
  name: string;
  questions: EditableQuestion[];
  key: string;
};
type StoredDrafts = {
  name: string;
  lines: string;
  creating: boolean;
  createKey: string;
  drafts: Record<string, RevisionDraft>;
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isKey = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const isEditableQuestion = (value: unknown): value is EditableQuestion =>
  isRecord(value) &&
  typeof value.localId === "string" &&
  (value.question_id === undefined || typeof value.question_id === "string") &&
  typeof value.text === "string" &&
  typeof value.intent === "string" &&
  (value.named_entities === undefined ||
    (Array.isArray(value.named_entities) &&
      value.named_entities.every(
        (subject) =>
          isRecord(subject) &&
          typeof subject.name === "string" &&
          subjectKinds.some((kind) => kind === subject.kind),
      ))) &&
  typeof value.market === "string" &&
  typeof value.language === "string" &&
  Array.isArray(value.product_refs) &&
  value.product_refs.every((item) => typeof item === "string") &&
  isRecord(value.source) &&
  [
    "user_provided",
    "sales_consultation",
    "product",
    "faq",
    "generated",
  ].includes(String(value.source.kind)) &&
  (value.source.reference_id === undefined ||
    typeof value.source.reference_id === "string") &&
  typeof value.weight === "number" &&
  Number.isFinite(value.weight);
const isRevisionDraft = (value: unknown): value is RevisionDraft =>
  isRecord(value) &&
  typeof value.baseVersionId === "string" &&
  typeof value.name === "string" &&
  isKey(value.key) &&
  Array.isArray(value.questions) &&
  value.questions.every(isEditableQuestion);
const readStoredDrafts = (value: unknown): StoredDrafts | null => {
  if (!isRecord(value)) return null;
  if (value.name !== undefined && typeof value.name !== "string") return null;
  if (value.lines !== undefined && typeof value.lines !== "string") return null;
  if (value.creating !== undefined && typeof value.creating !== "boolean")
    return null;
  if (value.drafts !== undefined && !isRecord(value.drafts)) return null;
  const drafts = value.drafts ?? {};
  if (!Object.values(drafts).every(isRevisionDraft)) return null;
  return {
    name: value.name ?? "",
    lines: value.lines ?? "",
    creating: value.creating ?? false,
    createKey: isKey(value.createKey) ? value.createKey : newId(),
    drafts: drafts as Record<string, RevisionDraft>,
  };
};
const tabs = ["measure", "search", "records", "insights", "sets"] as const;
type MeasurementTab = (typeof tabs)[number];
const toDraft = (text: string, localId: string): EditableQuestion => ({
  localId,
  text,
  intent: "general",
  product_refs: [],
  market: "CN",
  language: "zh-CN",
  source: { kind: "user_provided" },
  weight: 1,
});
const editableFrom = (version: QuestionSetVersion): EditableQuestion[] =>
  version.questions.map((question) => ({
    question_id: question.question_id,
    localId: question.question_id,
    text: question.text,
    intent: question.intent,
    named_entities: question.named_entities,
    product_refs: question.product_refs,
    market: question.market,
    language: question.language,
    source: question.source,
    weight: question.weight,
  }));
const newId = () => createIdempotencyKey();
const validDraft = (entry: EditableQuestion) =>
  Boolean(
    entry.text.trim() &&
    entry.intent.trim() &&
    entry.market.trim() &&
    entry.language.trim(),
  ) &&
  entry.weight >= 1 &&
  Number.isSafeInteger(entry.weight);
const serverDraft = ({
  localId: _localId,
  ...item
}: EditableQuestion): QuestionDraft => ({
  ...item,
  text: item.text.trim(),
  intent: item.intent.trim(),
  market: item.market.trim(),
  language: item.language.trim(),
});

export function QuestionSetsPage() {
  const { t } = useTranslation("measurement");
  const [params, setParams] = useSearchParams();
  const hasRecord = params.has("record") || params.has("planId");
  const tab: MeasurementTab = tabs.includes(params.get("tab") as MeasurementTab)
    ? (params.get("tab") as MeasurementTab)
    : hasRecord
      ? "records"
      : params.has("set") || params.has("questionSetId")
        ? "sets"
        : "measure";
  const [visitedTabs, setVisitedTabs] = useState(
    () => new Set<MeasurementTab>([tab]),
  );
  useEffect(() => {
    setVisitedTabs((visited) =>
      visited.has(tab) ? visited : new Set(visited).add(tab),
    );
  }, [tab]);
  const wasVisited = (entry: MeasurementTab) =>
    tab === entry || visitedTabs.has(entry);
  const setId = params.get("set") ?? params.get("questionSetId") ?? "";
  const requestedVersionId =
    params.get("version") ?? params.get("versionId") ?? "";
  const updateSelection = (values: Record<string, string | null>) => {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if ("set" in values || "version" in values) {
        next.delete("record");
        next.delete("planId");
        next.delete("folder");
        next.delete("target");
        next.delete("attempt");
        next.delete("analysisRevision");
        next.delete("rankReport");
      }
      for (const [key, value] of Object.entries(values)) {
        if (key === "set") next.delete("questionSetId");
        if (key === "version") next.delete("versionId");
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    });
  };
  const { tenantId, projectId } = useParams();
  const { session } = useAuth();
  const client = useQueryClient();
  const membership = membershipForTenant(session, tenantId);
  const canWrite = Boolean(
    membership && ["tenant_admin", "member"].includes(membership.role),
  );
  const scope =
    session && tenantId && projectId
      ? queryScopeFor(session, tenantId, projectId)
      : undefined;
  const baseKey = [
    "question-sets",
    scope?.userId,
    scope?.operatorId,
    tenantId,
    projectId,
  ];
  const draftStorageKey = `measurement-drafts:${scope?.userId}:${scope?.operatorId}:${tenantId}:${projectId}`;
  const sets = useQuery({
    queryKey: baseKey,
    queryFn: () => listAllQuestionSets(tenantId!, projectId!),
    enabled: Boolean(scope && wasVisited("sets")),
    retry: false,
  });
  const versions = useQuery({
    queryKey: [...baseKey, "versions", setId],
    queryFn: () => listAllQuestionSetVersions(tenantId!, projectId!, setId),
    enabled: Boolean(scope && setId && wasVisited("sets")),
    retry: false,
  });
  const selectedSet = sets.data?.items.find((item) => item.id === setId);
  const versionId = requestedVersionId || selectedSet?.current_version_id || "";
  const version = useQuery({
    queryKey: [...baseKey, "version", setId, versionId],
    queryFn: () =>
      getQuestionSetVersion(tenantId!, projectId!, setId, versionId),
    enabled: Boolean(scope && setId && versionId && wasVisited("sets")),
    retry: false,
  });
  const [name, setName] = useState("");
  const [lines, setLines] = useState("");
  const [drafts, setDrafts] = useState<Record<string, RevisionDraft>>({});
  const activeDraft = drafts[setId];
  const [creating, setCreating] = useState(false);
  const [createKey, setCreateKey] = useState(newId);
  const [loadedDraftScope, setLoadedDraftScope] = useState("");
  useEffect(() => {
    if (!scope || loadedDraftScope === draftStorageKey) return;
    try {
      const saved = readStoredDrafts(
        JSON.parse(sessionStorage.getItem(draftStorageKey) ?? "{}"),
      );
      setName(saved?.name ?? "");
      setLines(saved?.lines ?? "");
      setCreating(saved?.creating ?? false);
      setCreateKey(saved?.createKey ?? newId());
      setDrafts(saved?.drafts ?? {});
    } catch {
      setName("");
      setLines("");
      setCreating(false);
      setCreateKey(newId());
      setDrafts({});
    }
    setLoadedDraftScope(draftStorageKey);
  }, [scope, draftStorageKey, loadedDraftScope]);
  useEffect(() => {
    if (loadedDraftScope !== draftStorageKey) return;
    try {
      sessionStorage.setItem(
        draftStorageKey,
        JSON.stringify({ name, lines, creating, createKey, drafts }),
      );
    } catch {
      // Private browsing and storage quotas must not prevent editing.
    }
  }, [
    draftStorageKey,
    loadedDraftScope,
    name,
    lines,
    creating,
    createKey,
    drafts,
  ]);
  const createLines = lines
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const create = useMutation({
    mutationFn: () =>
      createQuestionSet(tenantId!, projectId!, {
        idempotency_key: createKey,
        name: name.trim(),
        questions: createLines.map((line) =>
          serverDraft(toDraft(line, newId())),
        ),
      }),
    onSuccess: (saved) => {
      setName("");
      setLines("");
      setCreateKey(newId());
      setCreating(false);
      updateSelection({
        tab: "sets",
        set: saved.question_set_id,
        version: saved.id,
      });
      void client.invalidateQueries({ queryKey: baseKey });
    },
  });
  const revise = useMutation({
    mutationFn: () =>
      reviseQuestionSet(tenantId!, projectId!, setId, {
        idempotency_key: activeDraft.key,
        base_version_id: activeDraft.baseVersionId,
        name: activeDraft.name.trim(),
        questions: activeDraft.questions.map(serverDraft),
      }),
    onSuccess: (saved) => {
      updateSelection({ version: saved.id });
      setDrafts((items) => {
        const next = { ...items };
        delete next[setId];
        return next;
      });
      void client.invalidateQueries({ queryKey: baseKey });
    },
  });
  const startEdit = () => {
    if (!version.data || version.data.id !== selectedSet?.current_version_id)
      return;
    setDrafts((items) => ({
      ...items,
      [setId]: {
        baseVersionId: version.data!.id,
        name: version.data!.name,
        questions: editableFrom(version.data!),
        key: newId(),
      },
    }));
  };
  const patchRevision = (update: (previous: RevisionDraft) => RevisionDraft) =>
    setDrafts((items) => ({
      ...items,
      [setId]: update(items[setId]),
    }));
  const patchDraft = (localId: string, update: Partial<EditableQuestion>) => {
    patchRevision((previous) => ({
      ...previous,
      key: newId(),
      questions: previous.questions.map((item) =>
        item.localId === localId ? { ...item, ...update } : item,
      ),
    }));
  };
  if (!tenantId || !projectId)
    return (
      <ErrorState title={t("missingProject")} detail={t("openInProject")} />
    );
  return (
    <main className="workbench-page question-sets-page">
      <section className="page-hero">
        <div>
          <h1>{t("pageTitle")}</h1>
          {tab === "measure" && !hasRecord && <p>{t("pageIntro")}</p>}
        </div>
      </section>
      <nav aria-label={t("pageNavigation")} className="measurement-actions">
        <Button
          appearance={tab === "measure" ? "primary" : "secondary"}
          aria-current={tab === "measure" ? "page" : undefined}
          onClick={() =>
            updateSelection({
              tab: "measure",
              record: null,
              planId: null,
              target: null,
              attempt: null,
              analysisRevision: null,
              rankReport: null,
              folder: null,
            })
          }
        >
          {t("measure")}
        </Button>
        <Button
          appearance="subtle"
          aria-current={tab === "records" ? "page" : undefined}
          onClick={() => updateSelection({ tab: "records" })}
        >
          {t("records")}
        </Button>
        <details className="measurement-more-actions">
          <summary>{t("moreActions")}</summary>
          <div>
            {(["sets", "insights", "search"] as const).map((entry) => (
              <Button
                key={entry}
                appearance="subtle"
                aria-current={tab === entry ? "page" : undefined}
                onClick={(event) => {
                  updateSelection({ tab: entry });
                  const menu = event.currentTarget.closest("details");
                  if (menu) {
                    menu.open = false;
                    menu.querySelector("summary")?.focus();
                  }
                }}
              >
                {t(entry)}
              </Button>
            ))}
          </div>
        </details>
      </nav>
      <section hidden={tab !== "measure"} aria-label={t("measure")}>
        {wasVisited("measure") && (
          <>
            <details className="measurement-prediction" hidden={hasRecord}>
              <summary>{t("prediction")}</summary>
              <TopicQuestionGenerator
                tenantId={tenantId}
                projectId={projectId}
                canWrite={canWrite}
              />
            </details>
            <StandaloneMeasurementPanel
              key={`${tenantId}/${projectId}`}
              tenantId={tenantId}
              projectId={projectId}
              canWrite={canWrite}
              active={tab === "measure"}
            />
          </>
        )}
      </section>
      <section hidden={tab !== "search"} aria-label={t("search")}>
        {wasVisited("search") && (
          <SerpMeasurementPanel tenantId={tenantId} projectId={projectId} />
        )}
      </section>
      <section hidden={tab !== "records"} aria-label={t("records")}>
        {wasVisited("records") && (
          <StandaloneMeasurementPanel
            key={`${tenantId}/${projectId}/records`}
            tenantId={tenantId}
            projectId={projectId}
            canWrite={canWrite}
            recordsOnly
            active={tab === "records"}
          />
        )}
      </section>
      <section hidden={tab !== "insights"} aria-label={t("insights")}>
        {wasVisited("insights") && (
          <CitationInsightsPanel
            key={`${tenantId}/${projectId}/citations`}
            tenantId={tenantId}
            projectId={projectId}
          />
        )}
      </section>
      <section hidden={tab !== "sets"} aria-label={t("sets")}>
        <section aria-label={t("questionsHeading")}>
          <h2>{t("questionsHeading")}</h2>
          <p>{t("questionsIntro")}</p>
        </section>
        {sets.isPending ? (
          <LoadingState label={t("setsLoading")} />
        ) : sets.isError ? (
          <ErrorState
            title={t("setsUnavailable")}
            onRetry={() => void sets.refetch()}
          />
        ) : !sets.data?.items.length ? (
          <EmptyState title={t("noSets")} detail={t("noSetsHint")} />
        ) : null}
        {sets.data?.items.length ? (
          <section aria-label={t("existingQuestionSet")}>
            <Field label={t("selectSet")}>
              <Select
                value={setId}
                onChange={(_, data) => {
                  updateSelection({
                    tab: "sets",
                    set: data.value,
                    version: null,
                  });
                }}
              >
                <option value="">{t("selectSet")}</option>
                {sets.data.items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} · v{item.current_revision}
                  </option>
                ))}
              </Select>
            </Field>
            {selectedSet && (
              <p>
                <Link
                  to={`?tab=records&set=${encodeURIComponent(setId)}&version=${encodeURIComponent(versionId)}`}
                >
                  {t("viewSetMeasurements")}
                </Link>{" "}
                {canWrite && (
                  <Link
                    to={`?tab=measure&set=${encodeURIComponent(setId)}&version=${encodeURIComponent(versionId)}`}
                  >
                    {t("measureQuestionSet")}
                  </Link>
                )}
              </p>
            )}
          </section>
        ) : null}
        {canWrite && (
          <Button onClick={() => setCreating((open) => !open)}>
            {creating ? t("hideNewSet") : t("newSet")}
          </Button>
        )}
        {canWrite && creating && (
          <Card style={{ maxWidth: "100%", marginTop: 16 }}>
            <h2>{t("newSet")}</h2>
            <Field label={t("setName")}>
              <Input
                value={name}
                maxLength={200}
                onChange={(_, data) => {
                  setName(data.value);
                  setCreateKey(newId());
                }}
              />
            </Field>
            <Field label={t("setQuestions")} hint={t("setQuestionsHint")}>
              <Textarea
                rows={6}
                value={lines}
                onChange={(_, data) => {
                  setLines(data.value);
                  setCreateKey(newId());
                }}
              />
            </Field>
            <Button
              appearance="primary"
              disabled={
                !name.trim() ||
                !createLines.length ||
                createLines.length > 100 ||
                create.isPending
              }
              onClick={() => create.mutate()}
            >
              {create.isPending ? t("creatingSet") : t("createSet")}
            </Button>
            {create.isError && (
              <ErrorState title={t("createSetFailed")} detail={t("checkSet")} />
            )}
          </Card>
        )}
        {!canWrite && <p role="status">{t("setsReadOnly")}</p>}
        {setId &&
          (versions.isPending ? (
            <LoadingState label={t("folderVersionsLoading")} compact />
          ) : versions.isError ? (
            <ErrorState
              title={t("folderVersionsUnavailable")}
              onRetry={() => void versions.refetch()}
            />
          ) : (
            <section aria-label={t("versionHistory")}>
              <h2>{t("versionHistory")}</h2>
              <Field label={t("selectVersion")}>
                <Select
                  value={versionId}
                  onChange={(_, data) => {
                    updateSelection({ tab: "sets", version: data.value });
                  }}
                >
                  <option value="">{t("selectVersion")}</option>
                  {versions.data?.items.map((item) => (
                    <option key={item.id} value={item.id}>
                      v{item.revision} · {item.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </section>
          ))}
        {versionId &&
          (version.isPending ? (
            <LoadingState label={t("versionLoading")} compact />
          ) : version.isError ? (
            <ErrorState
              title={t("versionUnavailable")}
              onRetry={() => void version.refetch()}
            />
          ) : (
            version.data && (
              <section aria-label={t("versionDetails")}>
                <h2>
                  {version.data.name} · v{version.data.revision}
                </h2>
                <p>
                  {t("versionSummary", {
                    optimization: version.data.optimization_count,
                    evaluation: version.data.evaluation_count,
                    createdAt: formatUiDate(version.data.created_at),
                  })}
                </p>
                {version.data.optimization_count === 0 && (
                  <p role="status">{t("evaluationOnly")}</p>
                )}
                {version.data.id !== selectedSet?.current_version_id && (
                  <p role="status">{t("historicalVersion")}</p>
                )}
                <ul style={{ paddingLeft: 24, overflowWrap: "anywhere" }}>
                  {version.data.questions.map((item) => (
                    <li key={item.id}>
                      <strong>{item.text}</strong>{" "}
                      <Badge appearance="outline">
                        {t(
                          item.purpose === "frozen_evaluation"
                            ? "purposeFrozenEvaluation"
                            : "purposeOptimization",
                        )}
                      </Badge>
                      <p>
                        {t("questionIntent", {
                          value: intentLabel(item.intent),
                        })}{" "}
                        ·{" "}
                        {t("questionProductReferences", {
                          value:
                            item.product_refs.join(
                              t("productReferenceSeparator"),
                            ) || t("noProductReferences"),
                        })}{" "}
                        · {t("questionMarket", { value: item.market })} ·{" "}
                        {t("questionLanguage", { value: item.language })} ·{" "}
                        {t("questionSource", {
                          value: t(sourceLabelKey(item.source.kind)),
                        })}{" "}
                        · {t("questionWeight", { value: item.weight })}
                      </p>
                      <QuestionSubjects
                        text={item.text}
                        value={item.named_entities}
                      />
                    </li>
                  ))}
                </ul>
                {canWrite &&
                  version.data.id === selectedSet?.current_version_id &&
                  !activeDraft && (
                    <Button onClick={startEdit}>{t("reviseSet")}</Button>
                  )}
                {activeDraft && (
                  <Card style={{ maxWidth: "100%" }}>
                    <h3>{t("editSet")}</h3>
                    <Field label={t("nextVersionName")}>
                      <Input
                        value={activeDraft.name}
                        onChange={(_, data) => {
                          patchRevision((previous) => ({
                            ...previous,
                            name: data.value,
                            key: newId(),
                          }));
                        }}
                      />
                    </Field>
                    {activeDraft.questions.map((item, index) => (
                      <div
                        key={item.localId}
                        className="question-sets-edit-row"
                      >
                        <Field label={t("editQuestion", { number: index + 1 })}>
                          <Textarea
                            value={item.text}
                            onChange={(_, data) =>
                              patchDraft(item.localId, {
                                text: data.value,
                                named_entities: undefined,
                              })
                            }
                          />
                        </Field>
                        <details className="question-sets-more-settings">
                          <summary
                            aria-label={`${t("moreSettings")} ${index + 1}`}
                          >
                            {t("moreSettings")}
                          </summary>
                          <QuestionSubjects
                            text={item.text}
                            value={item.named_entities}
                            onChange={(named_entities) =>
                              patchDraft(item.localId, { named_entities })
                            }
                          />
                          <div className="question-sets-secondary-fields">
                            <Field
                              label={t("editIntent", { number: index + 1 })}
                            >
                              <Input
                                value={item.intent}
                                onChange={(_, data) =>
                                  patchDraft(item.localId, {
                                    intent: data.value,
                                  })
                                }
                              />
                            </Field>
                            <Field
                              label={t("editMarket", { number: index + 1 })}
                            >
                              <Input
                                value={item.market}
                                onChange={(_, data) =>
                                  patchDraft(item.localId, {
                                    market: data.value,
                                  })
                                }
                              />
                            </Field>
                            <Field
                              label={t("editLanguage", { number: index + 1 })}
                            >
                              <Input
                                value={item.language}
                                onChange={(_, data) =>
                                  patchDraft(item.localId, {
                                    language: data.value,
                                  })
                                }
                              />
                            </Field>
                            <Field
                              label={t("editWeight", { number: index + 1 })}
                            >
                              <Input
                                type="number"
                                min={1}
                                value={String(item.weight)}
                                onChange={(_, data) =>
                                  patchDraft(item.localId, {
                                    weight: Number(data.value),
                                  })
                                }
                              />
                            </Field>
                          </div>
                        </details>
                        <Button
                          onClick={() => {
                            patchRevision((previous) => ({
                              ...previous,
                              key: newId(),
                              questions: previous.questions.filter(
                                (entry) => entry.localId !== item.localId,
                              ),
                            }));
                          }}
                        >
                          {t("removeQuestion", { number: index + 1 })}
                        </Button>
                      </div>
                    ))}
                    <Button
                      disabled={activeDraft.questions.length >= 100}
                      onClick={() => {
                        patchRevision((previous) => ({
                          ...previous,
                          key: newId(),
                          questions: [
                            ...previous.questions,
                            toDraft("", newId()),
                          ],
                        }));
                      }}
                    >
                      {t("addQuestion")}
                    </Button>
                    <Button
                      appearance="primary"
                      disabled={
                        !activeDraft.name.trim() ||
                        activeDraft.questions.some(
                          (item) => !validDraft(item),
                        ) ||
                        revise.isPending
                      }
                      onClick={() => revise.mutate()}
                    >
                      {revise.isPending ? t("savingVersion") : t("saveVersion")}
                    </Button>
                    <Button
                      onClick={() => {
                        setDrafts((items) => {
                          const next = { ...items };
                          delete next[setId];
                          return next;
                        });
                        revise.reset();
                      }}
                    >
                      {t("cancelRevision")}
                    </Button>
                    {revise.isError && (
                      <MessageBar intent="error">
                        <MessageBarBody>
                          {revise.error instanceof ApiError &&
                          revise.error.status === 409
                            ? t("revisionConflict")
                            : t("revisionFailed")}
                          <Button
                            onClick={() => {
                              void sets.refetch();
                              void versions.refetch();
                            }}
                          >
                            {t("refreshVersions")}
                          </Button>
                        </MessageBarBody>
                      </MessageBar>
                    )}
                  </Card>
                )}
              </section>
            )
          ))}
      </section>
      <details className="measurement-focus-settings">
        <summary>{t("focusSettings")}</summary>
        <MeasurementFocusPanel
          key={`${tenantId}/${projectId}/focus`}
          tenantId={tenantId}
          projectId={projectId}
          canWrite={canWrite}
        />
      </details>
    </main>
  );
}
