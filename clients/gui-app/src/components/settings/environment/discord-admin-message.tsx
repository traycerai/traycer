import type { ReactNode } from "react";
import type { DiscordAdminLinkCreate } from "@traycer/protocol/environment/connector-discord-pages";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useDiscordAdminMessageQuery } from "@/hooks/bot-connectors/use-discord-admin-link";
import { CopyMessageButton } from "./connector-attempt";

/** Copies what a person sends to a server's admin, for a bot that waits. */
export function CopyDiscordAdminMessage(props: {
  readonly waiting: DiscordAdminLinkCreate;
}): ReactNode {
  const { data, isError, isFetching, errorUpdateCount, refetch } =
    useDiscordAdminMessageQuery(props.waiting);
  if (data !== undefined)
    return (
      <CopyMessageButton
        look="row"
        message={data}
        shown={false}
        label={COPY.copyMessage}
        describedBy={undefined}
      />
    );
  return (
    <Button
      type="button"
      variant="outline"
      disabled={!isError || isFetching}
      onClick={() => void refetch()}
    >
      {/* A retry clears the error while it runs; the label must not move. */}
      {errorUpdateCount > 0 ? COPY.tryAgain : COPY.copyMessage}
      {isFetching ? (
        <AgentSpinningDots
          className={undefined}
          testId="discord-admin-message-reading"
          variant={undefined}
        />
      ) : null}
    </Button>
  );
}
