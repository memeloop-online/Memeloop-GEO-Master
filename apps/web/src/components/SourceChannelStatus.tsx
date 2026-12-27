import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { channelKeys } from "../api/channels";
import { getSourceChannels, type SourceChannel } from "../api/citationInsights";
import { useAuth } from "../auth/AuthProvider";
import "../i18n/measurementOutcome";

export function useSourceChannels(tenantId: string, projectId: string) {
  const { session } = useAuth();
  return useQuery({
    queryKey: [
      ...channelKeys.accounts(
        session?.user.id ?? "",
        session?.operator.id ?? "",
        tenantId,
        projectId,
      ),
      "source-channels",
    ],
    queryFn: () => getSourceChannels(tenantId, projectId),
    enabled: Boolean(session),
    staleTime: 30_000,
    retry: false,
  });
}

export function matchSourceChannel(url: string, rules: SourceChannel[]) {
  let page: URL;
  try {
    page = new URL(url);
  } catch {
    return undefined;
  }
  return rules.find(
    (rule) =>
      rule.host === page.hostname &&
      (!rule.path_prefix || page.pathname.startsWith(rule.path_prefix)),
  );
}

export function ChannelStatusLabel({
  channel,
  pending,
  error,
}: {
  channel?: SourceChannel;
  pending: boolean;
  error: boolean;
}) {
  const { t } = useTranslation("measurementOutcome");
  if (pending) return null;
  if (error) return <span>{t("channelUnknown")}</span>;
  const status = channel?.publication;
  return (
    <span>
      {t(
        status?.connector_availability !== "available"
          ? "channelManual"
          : status.account_ready
            ? "channelConnected"
            : "channelConnect",
      )}
    </span>
  );
}
