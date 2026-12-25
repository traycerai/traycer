import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import {
  CONNECTOR_LIST_COPY as COPY,
  peopleToAsk,
} from "@traycer/protocol/environment/connector-list";
import { useChatTileSession } from "@/components/chat/chat-tile-session-context";
import { courierBotNameOf } from "@/components/courier/use-courier-chat-scope";
import {
  CopyMessageButton,
  FailureActions,
} from "@/components/settings/environment/connector-attempt";
import { ConnectorLine } from "@/components/settings/environment/connector-list-row";
import {
  returnActions,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { teamConnectorsUrl } from "@/components/settings/members/dashboard-urls";
import { Button } from "@/components/ui/button";
import { canChangeNames } from "@/hooks/environment/team/can-change-names";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEnvironmentMembersList } from "@/hooks/environment/use-environment-members-list";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useSampledNow } from "@/lib/relative-time";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { endedTime, type EndedConnection } from "./connector-ended";
import {
  actsElsewhere,
  askToConnect,
  failureInList,
  type ConnectorPlace,
} from "./connector-proposal-words";
import { SERVICE_CARD_TARGET, ServiceCardActions } from "./service-card";

function useConnectorPlace(environmentId: string): ConnectorPlace {
  const host = useRunnerHostOrNull();
  const environments = useEnvironmentListQuery(true);
  const entry = environments.data?.environments.find(
    (item) => item.environmentId === environmentId,
  );
  if (entry === undefined) return { environment: null, connectorsUrl: null };
  return {
    environment: entry.label,
    connectorsUrl:
      host === null || entry.ownerKind !== "organization"
        ? null
        : teamConnectorsUrl(host.signInUrl, entry.label),
  };
}

/** The bot whose chat the card stands in. */
function useCardBotName(): string {
  const address = useChatTileSession()?.address;
  const chatId = typeof address === "string" ? address : address?.chatId;
  const name = useMaybeEpicStore(
    (state) => (chatId === undefined ? null : courierBotNameOf(state, chatId)),
    null,
  );
  return name ?? "A bot";
}

/** How it stands, what can be done about it, and the words to send. */
function ProposalAsk(props: {
  readonly status: ReactNode;
  readonly note: string | null;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-3.5" data-find-skip="">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-3">
        {props.status}
        <div className="ml-auto min-w-0">
          <ServiceCardActions>{props.children}</ServiceCardActions>
        </div>
      </div>
      {props.note === null ? null : (
        <p className="m-0 rounded-lg border border-input px-3.5 py-3 text-ui-xs wrap-anywhere text-muted-foreground">
          {props.note}
        </p>
      )}
    </div>
  );
}

/** For a person who may not connect the service here: who can, and what to ask. */
export function ConnectorProposalTeammate(props: {
  readonly name: string;
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly forNotes: boolean;
  readonly ended: EndedConnection | null;
}): ReactNode {
  const { environmentId, ended } = props;
  const now = useSampledNow();
  const endedSince =
    ended?.reason === "access_ended" ? endedTime(ended.at, now) : null;
  const members = useEnvironmentMembersList(environmentId, true);
  const { connectorsUrl } = useConnectorPlace(environmentId);
  const bot = useCardBotName();
  const { message, note } = askToConnect({
    ...props,
    bot,
    endedSince,
    connectorsUrl,
  });
  const people = peopleToAsk(canChangeNames(members));
  return (
    <ProposalAsk
      note={note}
      status={
        <span role="status" className="min-w-0">
          {members.isPending ? null : (
            <span className="flex min-w-0 items-start gap-1.5 text-ui-xs wrap-anywhere text-warning-foreground">
              <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
              {people ?? "An admin"} can{" "}
              {endedSince === null ? "connect" : "reconnect"} it
            </span>
          )}
        </span>
      }
    >
      <CopyMessageButton
        look="card"
        message={message}
        shown
        describedBy={undefined}
      />
    </ProposalAsk>
  );
}

/** A failed attempt in the list's words, with what can be done about it. */
export function ConnectorProposalFailure(props: {
  readonly view: ReturnView;
  readonly catalogueId: string;
  readonly environmentId: string;
}): ReactNode {
  const { view, catalogueId } = props;
  const place = useConnectorPlace(props.environmentId);
  const failure = failureInList(view, catalogueId, place);
  const status = (
    <span role="alert" className="min-w-0" data-find-skip="">
      <ConnectorLine tone="failed">{failure.line}</ConnectorLine>
    </span>
  );
  if (!actsElsewhere(failure)) return status;
  return (
    <ProposalAsk status={status} note={failure.note}>
      <FailureActions look="card" failure={failure} />
      <Button
        type="button"
        size="sm"
        className={SERVICE_CARD_TARGET}
        onClick={returnActions(view).again}
      >
        {COPY.tryAgain}
      </Button>
    </ProposalAsk>
  );
}
