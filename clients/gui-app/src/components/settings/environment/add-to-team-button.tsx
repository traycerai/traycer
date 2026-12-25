import { useEffect, useEffectEvent, type ReactNode } from "react";
import { connectorServiceConnection } from "@traycer/protocol/environment/connector-installs";
import { Button } from "@/components/ui/button";
import { useConnectorServices } from "@/hooks/environment/use-connector-services";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import { useRereadOnReturn } from "@/hooks/environment/use-reread-after-add-to-team";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useOpenLink } from "@/lib/links/open-link";

export function AddToTeamButton(props: {
  readonly url: string;
  readonly disabled: boolean;
  readonly size: "xs" | "default";
  readonly variant: "default" | "outline";
  readonly className: string | undefined;
  readonly onOpen: (() => void) | undefined;
}): ReactNode {
  const openLink = useOpenLink();
  return (
    <Button
      type="button"
      size={props.size}
      variant={props.variant}
      className={props.className}
      disabled={props.disabled}
      onClick={(event) => {
        props.onOpen?.();
        void openLink(props.url, "app", event);
      }}
    >
      Add to a team
    </Button>
  );
}

/**
 * Puts "Add to a team" before its children, a bot's Connect for Teams, while
 * the bot's environment has Teams with no team yet. Connect stays because it
 * alone repairs a lapsed Microsoft sign-in, which reads the same.
 */
export function BotAddToTeam(props: {
  readonly hostId: string;
  readonly disabled: boolean;
  readonly buttonClassName: string;
  /** The environment's Teams has a team, so the bot's own reads are behind. */
  readonly onAdded: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const client = useHostClientForHostId(props.hostId);
  const placement = useHostOwnEnvironment(client, props.hostId, true);
  const services = useConnectorServices(placement.environmentId);
  const teams = services.data?.connectors.find(
    (row) => row.catalogueId === "teams",
  );
  const pendingUrl =
    teams !== undefined &&
    "teamsAddUrl" in teams &&
    teams.events?.status === "awaiting_approval"
      ? teams.teamsAddUrl
      : undefined;
  // Whether or not it was pressed here: the tab can reopen before the team is
  // added, and a failed read keeps the last answer.
  useRereadOnReturn(pendingUrl !== undefined, services.refetch);
  const shown = services.isSuccess && services.isViewAllowed();
  const added =
    shown &&
    teams !== undefined &&
    connectorServiceConnection(teams) === "connected";
  const onAdded = useEffectEvent(props.onAdded);
  useEffect(() => {
    if (added) onAdded();
  }, [added]);
  // Another view can have kept an answer from before the team was added.
  const refetch = useEffectEvent(services.refetch);
  const kept =
    shown && teams !== undefined && !added && !services.isFetchedAfterMount;
  useEffect(() => {
    if (kept) void refetch();
  }, [kept]);
  const url = shown ? pendingUrl : undefined;
  return (
    <>
      {url === undefined ? null : (
        <AddToTeamButton
          url={url}
          disabled={props.disabled}
          size="xs"
          variant="default"
          className={props.buttonClassName}
          onOpen={undefined}
        />
      )}
      {props.children}
    </>
  );
}
