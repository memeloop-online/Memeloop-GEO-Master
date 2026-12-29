import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import { MeasurementImpact } from "../components/MeasurementImpact";
import { PageFollowUp } from "../components/PageFollowUp";
import { compareMeasurements, visibility } from "../components/impactMetrics";
import {
  type RunRequest,
  runExperiment,
  addFacts,
  correctListing,
} from "./experiment";
import { ListingCheck } from "./ListingCheck";
import { PageComparison } from "./PageComparison";
import type { Draft, LabCase, LabMode } from "./simulate";
import "./messages";
import "./lab.css";

type Experiment = ReturnType<typeof runExperiment>;
type Runner = (request: RunRequest) => Experiment | Promise<Experiment>;
interface Snapshot {
  request: RunRequest;
  result: Experiment;
}

interface Session {
  history: Snapshot[];
  draft: Draft;
  mode: LabMode;
}

function download(history: Snapshot[]) {
  const file = new Blob(
    [JSON.stringify({ simulation: true, history }, null, 2)],
    { type: "application/json" },
  );
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = "geo-simulation.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 0);
}

function Scenario({
  kind,
  en,
  sessions,
  run,
}: {
  kind: LabCase;
  en: boolean;
  sessions: Map<string, Session>;
  run: Runner;
}) {
  const { t } = useTranslation("lab");
  const id = useId();
  const owned = useRef<HTMLTextAreaElement>(null);
  const listing = useRef<HTMLTextAreaElement>(null);
  const resultTitle = useRef<HTMLHeadingElement>(null);
  const listingResult = useRef<HTMLElement>(null);
  const started = useRef(false);
  const key = `${kind}/${en}`;
  const session = sessions.get(key);
  const [history, setHistory] = useState<Snapshot[]>(session?.history ?? []);
  const [draft, setDraft] = useState<Draft>(
    session?.draft ?? { owned: "", listing: "" },
  );
  const [mode, setMode] = useState<LabMode>(session?.mode ?? "normal");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const saved = history.at(-1);
  const result = saved?.result;
  async function measure(
    input?: Draft,
    focus: HTMLElement | null = resultTitle.current,
  ) {
    setBusy(true);
    setError(false);
    const request = { kind, en, mode, draft: input };
    try {
      const result = await run(request);
      if (input) focus?.focus();
      setDraft(input ?? result.baseline);
      setHistory((current) => [...current, { request, result }]);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (session || started.current) return;
    started.current = true;
    void measure();
  }, []);
  useEffect(() => {
    if (history.length) sessions.set(key, { history, draft, mode });
  }, [sessions, key, history, draft, mode]);
  if (!saved || !result)
    return error ? (
      <Button onClick={() => void measure()}>{t("retry")}</Button>
    ) : (
      <p role="status">{t("progress")}</p>
    );
  const previous = saved.request.draft ?? result.baseline;
  const corrected = correctListing(draft.listing, result.reference);
  const completed = {
    owned: addFacts(draft.owned, result.suggested.owned),
    listing: addFacts(corrected, result.suggested.listing),
  };
  const changed =
    previous.owned !== draft.owned ||
    previous.listing !== draft.listing ||
    saved.request.mode !== mode;
  function restore(count: number) {
    const snapshot = history[count - 1];
    setHistory(history.slice(0, count));
    setDraft(snapshot.request.draft ?? snapshot.result.baseline);
    setMode(snapshot.request.mode);
    setError(false);
  }
  return (
    <>
      <div className="lab-toolbar">
        <h2>{t("baseline", { name: result.target.name })}</h2>
        <span>{t("samples", { count: result.questions.length })}</span>
        <Button onClick={() => download(history)}>{t("download")}</Button>
      </div>
      <div className="lab-columns">
        <section className="lab-panel">
          <div className="lab-toolbar">
            <h2 ref={resultTitle} tabIndex={-1}>
              {t("result")}
            </h2>
            {(completed.owned !== draft.owned ||
              completed.listing !== draft.listing) && (
              <Button
                appearance="primary"
                disabled={busy}
                onClick={() => void measure(completed)}
              >
                {t("completeAndRun")}
              </Button>
            )}
            {result.after && (
              <strong>
                {t("revision", { n: history.length - 1 })} ·{" "}
                {t(saved.request.mode)}
              </strong>
            )}
          </div>
          {saved.request.mode === "stale" && <p>{t("staleTip")}</p>}
          <div aria-live="polite">
            <MeasurementImpact
              samples={result.after ?? result.before}
              baseline={result.after ? result.before : undefined}
              baselineNotes={() => <PageComparison result={result} />}
              organic={result.search}
              baselineOrganic={result.baselineSearch}
              target={result.target}
              tracked={result.tracked}
              subjectsOf={() => []}
              intentOf={(sample) =>
                result.intents[
                  result.questions.indexOf(sample.conditions.question)
                ]
              }
              simulation
              followUp={(page) => (
                <PageFollowUp
                  suggested={
                    new URL(page.url).hostname === "listing.example.org"
                      ? "listing"
                      : "owned"
                  }
                  onEdit={(field) =>
                    (field === "owned" ? owned : listing).current?.focus()
                  }
                />
              )}
            />
          </div>
        </section>
        <section className="lab-panel">
          <h2>{t("edit")}</h2>
          <ListingCheck
            ref={listingResult}
            result={result}
            onCorrect={
              corrected !== draft.listing
                ? () =>
                    void measure(
                      { ...draft, listing: corrected },
                      listingResult.current,
                    )
                : undefined
            }
            busy={busy}
          />
          <p>
            {t("facts")} · {result.facts.join(" / ")}
          </p>
          <fieldset disabled={busy}>
            {(["owned", "listing"] as const).map((page) => {
              const updated = completed[page];
              return (
                <div key={page}>
                  <div className="lab-toolbar">
                    <label htmlFor={`${id}-${page}`}>{t(page)}</label>
                    {draft[page] === updated ? (
                      <small>{t("ready")}</small>
                    ) : (
                      <Button
                        size="small"
                        appearance="subtle"
                        onClick={() => setDraft({ ...draft, [page]: updated })}
                      >
                        {t("add")}
                      </Button>
                    )}
                  </div>
                  <textarea
                    rows={3}
                    id={`${id}-${page}`}
                    ref={page === "owned" ? owned : listing}
                    value={draft[page]}
                    onChange={(event) =>
                      setDraft({ ...draft, [page]: event.target.value })
                    }
                  />
                </div>
              );
            })}
            <label>
              {t("mode")}{" "}
              <select
                value={mode}
                onChange={(event) => setMode(event.target.value as LabMode)}
              >
                {(["normal", "stale", "partial"] as const).map((m) => (
                  <option key={m} value={m}>
                    {t(m)}
                  </option>
                ))}
              </select>
            </label>
            <div className="lab-toolbar">
              <Button appearance="primary" onClick={() => void measure(draft)}>
                {t(busy ? "busy" : "run")}
              </Button>
              {history.length > 1 && (
                <Button onClick={() => restore(history.length - 1)}>
                  {t("undo")}
                </Button>
              )}
              <Button appearance="subtle" onClick={() => restore(1)}>
                {t("reset")}
              </Button>
            </div>
          </fieldset>
          {error ? (
            <p role="alert">{t("error")}</p>
          ) : (
            changed && <p role="status">{t("draft")}</p>
          )}
          <details>
            <summary>{t("rule")}</summary>
            {t("instructions")}
          </details>
        </section>
      </div>
      <section className="lab-panel">
        <h2>{t("evidence")}</h2>
        {result.questions.map((question) => {
          const before = result.before.filter(
            (row) => row.conditions.question === question,
          );
          const after = result.after?.filter(
            (row) => row.conditions.question === question,
          );
          const comparison =
            after && compareMeasurements(before, after, result.target);
          const left = comparison?.left ?? visibility(before, result.target);
          const right = comparison?.right;
          return (
            <details className="lab-row" key={question}>
              <summary>
                {question}{" "}
                <span>
                  {t("picked")} {left.recommended}/{left.valid}
                  {right && ` → ${right.recommended}/${right.valid}`}
                </span>
              </summary>
              {before.map((row) => (
                <article key={row.target_id}>
                  <b>{row.conditions.model}</b>
                  <div className="lab-columns">
                    {[
                      row,
                      result.after?.find(
                        (next) => next.target_id === row.target_id,
                      ),
                    ].map(
                      (answer, i) =>
                        answer && (
                          <div key={answer.target_id + i}>
                            <strong>{t(i ? "after" : "before")}</strong>
                            <p>
                              {answer.observation?.raw_answer ?? t("missing")}
                            </p>
                            <small>
                              {answer.observation?.citations.join(" · ")}
                            </small>
                          </div>
                        ),
                    )}
                  </div>
                </article>
              ))}
            </details>
          );
        })}
      </section>
    </>
  );
}

export default function ExperimentPage({
  run = runExperiment,
  languageControl,
}: {
  run?: Runner;
  languageControl?: ReactNode;
}) {
  const { t, i18n } = useTranslation("lab");
  const [kind, setKind] = useState<LabCase>("restaurant");
  const [sessions] = useState(() => new Map<string, Session>());
  const en = i18n.resolvedLanguage === "en";
  return (
    <section className="geo-lab">
      <header>
        <div className="lab-toolbar">
          {languageControl ? (
            <strong className="lab-badge">{t("label")}</strong>
          ) : (
            <p className="lab-summary">{t("sampleHint")}</p>
          )}
          <select
            value={kind}
            aria-label={t("scenario")}
            onChange={(event) => setKind(event.target.value as LabCase)}
          >
            <option value="restaurant">{t("restaurant")}</option>
            <option value="product">{t("product")}</option>
          </select>
          {languageControl}
        </div>
        {languageControl && (
          <>
            <h1>{t("title")}</h1>
            <p>{t("description")}</p>
          </>
        )}
      </header>
      <Scenario
        key={`${kind}/${en}`}
        kind={kind}
        en={en}
        sessions={sessions}
        run={run}
      />
    </section>
  );
}
