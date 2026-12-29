import { Button, Select } from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import { ApiError } from "../api/client";
import {
  useUpdateProjectMutation,
  type CitationSite,
  type Project,
} from "../api/projects";
import "../i18n/citationSiteKind";
import { PageFollowUp, type PageAction } from "./PageFollowUp";
import {
  ChannelStatusLabel,
  matchSourceChannel,
  useSourceChannels,
} from "./SourceChannelStatus";

const siteActions = {
  owned: "owned",
  directory: "listing",
  media: "editor",
  community: "community",
} satisfies Record<CitationSite["kind"], PageAction>;

export function ReportPageAction({
  tenantId,
  projectId,
  project,
  url,
  onAsk,
}: {
  tenantId: string;
  projectId: string;
  project?: Project;
  url: string;
  onAsk?: (action: PageAction) => void;
}) {
  const { t } = useTranslation("citationSiteKind");
  const catalog = useSourceChannels(tenantId, projectId);
  const channel = matchSourceChannel(url, catalog.data ?? []);
  const relation = channel?.host_relationship;
  const host = new URL(url).hostname;
  const current = project?.id === projectId ? project : undefined;
  const kind = current?.settings.citation_sites?.find(
    (site) => site.host === host,
  )?.kind;
  const suggested = kind
    ? siteActions[kind]
    : relation === "first_party_post"
      ? "community"
      : relation === "first_party_article" || relation === "first_party_story"
        ? "editor"
        : "inspect";

  return (
    <>
      {current && onAsk ? (
        <SiteKindPicker
          key={`${tenantId}/${projectId}/${host}`}
          tenantId={tenantId}
          project={current}
          host={host}
          kind={kind}
        />
      ) : kind ? (
        <small>{t("saved", { type: t(kind) })}</small>
      ) : null}
      <PageFollowUp
        key={`${tenantId}/${projectId}/${url}/${kind ?? ""}`}
        suggested={suggested}
        status={
          <ChannelStatusLabel
            channel={channel}
            pending={catalog.isPending}
            error={catalog.isError}
          />
        }
        onAsk={onAsk}
      />
    </>
  );
}

function SiteKindPicker({
  tenantId,
  project,
  host,
  kind,
}: {
  tenantId: string;
  project: Project;
  host: string;
  kind?: CitationSite["kind"];
}) {
  const { t } = useTranslation("citationSiteKind");
  const update = useUpdateProjectMutation(tenantId, project.id);
  const attempted = update.variables?.settings?.citation_sites?.find(
    (site) => site.host === host,
  )?.kind;
  const conflict =
    update.error instanceof ApiError &&
    (update.error.status === 409 || update.error.status === 412);

  function save(next?: CitationSite["kind"]) {
    if (next === kind || update.isPending) return;
    const sites = (project.settings.citation_sites ?? []).filter(
      (site) => site.host !== host,
    );
    if (next) sites.push({ host, kind: next });
    update.mutate({
      revision: project.revision,
      settings: { citation_sites: sites },
    });
  }

  return (
    <div className="impact-line">
      <label>
        {t("remember")}{" "}
        <Select
          size="small"
          value={(update.isPending ? attempted : kind) ?? ""}
          disabled={update.isPending}
          onChange={(_, { value }) =>
            save((value || undefined) as CitationSite["kind"] | undefined)
          }
        >
          <option value="">{t("unset")}</option>
          {Object.keys(siteActions).map((key) => (
            <option key={key} value={key}>
              {t(key)}
            </option>
          ))}
        </Select>
      </label>
      {update.isPending && <small role="status">{t("saving")}</small>}
      {update.isError && attempted !== kind && (
        <small role="alert">
          {t(conflict ? "conflict" : "failed")}{" "}
          {!conflict && (
            <Button size="small" onClick={() => save(attempted)}>
              {t("retry")}
            </Button>
          )}
        </small>
      )}
    </div>
  );
}
