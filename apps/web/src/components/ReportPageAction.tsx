import { PageFollowUp, type PageAction } from "./PageFollowUp";
import {
  ChannelStatusLabel,
  matchSourceChannel,
  useSourceChannels,
} from "./SourceChannelStatus";

export function ReportPageAction({
  tenantId,
  projectId,
  url,
  onAsk,
}: {
  tenantId: string;
  projectId: string;
  url: string;
  onAsk?: (action: PageAction) => void;
}) {
  const catalog = useSourceChannels(tenantId, projectId);
  const channel = matchSourceChannel(url, catalog.data ?? []);
  const relation = channel?.host_relationship;
  return (
    <PageFollowUp
      suggested={
        relation === "first_party_post"
          ? "community"
          : relation === "first_party_article" ||
              relation === "first_party_story"
            ? "editor"
            : "inspect"
      }
      status={
        <ChannelStatusLabel
          channel={channel}
          pending={catalog.isPending}
          error={catalog.isError}
        />
      }
      onAsk={onAsk}
    />
  );
}
