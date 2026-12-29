import { useRef, useState } from "react";
import { Button, Field, Select, Textarea } from "@fluentui/react-components";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../api/client";
import {
  useSourcesQuery,
  useSourceVersionContentQuery,
} from "../api/knowledge";
import type { MeasurementPeriodSample } from "../api/measurementReports";
import { decodeVerifiedMentions, type MentionItem } from "../api/mentions";
import { useAuth } from "../auth/AuthProvider";
import "../i18n/reportCorrection";

interface Props {
  tenantId: string;
  projectId: string;
  reportId: string;
  sample: MeasurementPeriodSample;
  item: MentionItem;
  canWrite: boolean;
}

interface Evidence {
  source_id: string;
  source_version_id: string;
  source_quote: string;
  suggestion: string;
}

export type Correction = Evidence &
  Pick<MentionItem, "name" | "kind" | "description_quote"> & {
    id: string;
    created_at: string;
    target_id: string;
    source_name: string;
  };

export function ReportCorrection(props: Props) {
  const { t } = useTranslation("reportCorrection");
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="small"
        appearance="subtle"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {t(props.canWrite ? "correct" : "view")}
      </Button>
      {open && <CorrectionDetails {...props} />}
    </>
  );
}

export function useReportCorrections(
  tenantId: string,
  projectId: string,
  reportId: string,
) {
  const { session } = useAuth();
  const path = `/projects/${encodeURIComponent(projectId)}/measurement-corrections`;
  const queryKey = [
    "measurement-corrections",
    session?.user.id,
    session?.operator.id,
    tenantId,
    projectId,
    reportId,
  ];
  const tasks = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      apiFetch<Correction[]>(
        `${path}?report_id=${encodeURIComponent(reportId)}`,
        { tenantId, projectId, signal },
      ),
    staleTime: 30_000,
  });
  return { tasks, queryKey, path };
}

function CorrectionDetails({
  tenantId,
  projectId,
  reportId,
  item,
  sample,
  canWrite,
}: Props) {
  const { t } = useTranslation("reportCorrection");
  const cache = useQueryClient();
  const { tasks, queryKey, path } = useReportCorrections(
    tenantId,
    projectId,
    reportId,
  );
  const save = useMutation({
    mutationFn: (evidence: Evidence) =>
      apiFetch<Correction>(path, {
        tenantId,
        projectId,
        method: "POST",
        body: {
          report_id: reportId,
          target_id: sample.target_id,
          mention_index: decodeVerifiedMentions(sample.mentions)!.items.indexOf(
            item,
          ),
          ...evidence,
        },
      }),
    onSuccess: async (task) => {
      await cache.cancelQueries({ queryKey, exact: true });
      cache.setQueryData<Correction[]>(queryKey, (rows = []) => [
        task,
        ...rows.filter((row) => row.id !== task.id),
      ]);
    },
  });
  if (tasks.isPending) return <p role="status">{t("loading")}</p>;
  if (tasks.isError)
    return <Button onClick={() => void tasks.refetch()}>{t("retry")}</Button>;
  const rows = tasks.data.filter(
    (row) =>
      row.target_id === sample.target_id &&
      row.name === item.name &&
      row.kind === item.kind &&
      row.description_quote === item.description_quote,
  );
  if (rows.length)
    return (
      <div className="report-correction" role="status">
        {rows.map((row) => (
          <div key={row.id}>
            <strong>{t("recorded")}</strong>
            <p>{row.source_name}</p>
            <blockquote>{row.source_quote}</blockquote>
            {row.suggestion !== row.source_quote && (
              <p>
                {t("suggestion")} · {row.suggestion}
              </p>
            )}
          </div>
        ))}
      </div>
    );
  if (!canWrite) return <p>{t("empty")}</p>;
  return (
    <EvidencePicker
      tenantId={tenantId}
      projectId={projectId}
      onSave={save.mutate}
      pending={save.isPending}
      failed={save.isError}
    />
  );
}

function EvidencePicker({
  tenantId,
  projectId,
  onSave,
  pending,
  failed,
}: Pick<Props, "tenantId" | "projectId"> & {
  onSave: (data: Evidence) => void;
  pending: boolean;
  failed: boolean;
}) {
  const { t } = useTranslation("reportCorrection");
  const sources = useSourcesQuery(tenantId, projectId);
  const [selected, setSelected] = useState("");
  const options =
    sources.data?.items.filter(
      (s) =>
        s.state === "active" && s.purpose === "public" && s.current_version_id,
    ) ?? [];
  const source = options.find((s) => s.source_id === selected) ?? options[0];
  const content = useSourceVersionContentQuery(
    tenantId,
    projectId,
    source?.source_id,
    source?.current_version_id ?? undefined,
  );
  if (sources.isPending) return <p role="status">{t("loading")}</p>;
  if (sources.isError)
    return <Button onClick={() => void sources.refetch()}>{t("retry")}</Button>;
  if (!source) return <p>{t("addSource")}</p>;
  return (
    <div className="report-correction">
      <Field label={t("source")}>
        <Select
          value={source.source_id}
          disabled={pending}
          onChange={(_, data) => setSelected(data.value)}
        >
          {options.map((s) => (
            <option key={s.source_id} value={s.source_id}>
              {s.name}
            </option>
          ))}
        </Select>
      </Field>
      {content.isPending && <p role="status">{t("loading")}</p>}
      {content.isError && (
        <Button onClick={() => void content.refetch()}>{t("retry")}</Button>
      )}
      {content.data && (
        <Passage
          key={content.data.source_version_id}
          text={content.data.text}
          pending={pending}
          onSave={(source_quote, suggestion) =>
            onSave({
              source_id: source.source_id,
              source_version_id: content.data.source_version_id,
              source_quote,
              suggestion,
            })
          }
        />
      )}
      {failed && <p role="alert">{t("failed")}</p>}
    </div>
  );
}

function Passage({
  text,
  pending,
  onSave,
}: {
  text: string;
  pending: boolean;
  onSave: (quote: string, suggestion: string) => void;
}) {
  const { t } = useTranslation("reportCorrection");
  const [quote, setQuote] = useState("");
  const [edit, setEdit] = useState("");
  const passage = useRef<HTMLTextAreaElement>(null);
  function quotePassage() {
    const { selectionStart, selectionEnd } = passage.current!;
    // Textarea offsets count each CRLF in the source as one character.
    function offset(position: number) {
      let raw = position;
      for (const match of text.matchAll(/\r\n/g)) {
        if (match.index >= raw) break;
        raw++;
      }
      return raw;
    }
    const selected = (
      selectionStart === selectionEnd
        ? text
        : text.slice(offset(selectionStart), offset(selectionEnd))
    ).trim();
    setQuote(selected);
    setEdit(selected);
  }
  return (
    <>
      <Field label={t("select")}>
        <Textarea readOnly defaultValue={text} rows={5} ref={passage} />
      </Field>
      <Button size="small" onClick={quotePassage} disabled={pending}>
        {t("quote")}
      </Button>
      {quote && (
        <>
          <blockquote>{quote}</blockquote>
          <Field label={t("suggestion")}>
            <Textarea
              value={edit}
              onChange={(_, data) => setEdit(data.value)}
              disabled={pending}
            />
          </Field>
          <Button
            appearance="primary"
            size="small"
            disabled={pending || !edit.trim()}
            onClick={() => onSave(quote, edit.trim())}
          >
            {t(pending ? "saving" : "save")}
          </Button>
        </>
      )}
    </>
  );
}
