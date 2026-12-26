import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import {
  CONNECTOR_LIST_COPY as COPY,
  peopleToAsk,
  type ConnectorFailureLine,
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
import { Button } from "@/components/ui/button";
import { canChangeNames } from "@/hooks/environment/team/can-change-names";
import { useEnvironmentMembersList } from "@/hooks/environment/use-environment-members-list";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useSampledNow } from "@/lib/relative-time";
import {
  endedByWebhook,
  endedTime,
  type EndedConnection,
} from "./connector-ended";
import {
  actsElsewhere,
  askToConnect,
  failureInList,
  neededAct,
  type ConnectorNeed,
} from "./connector-proposal-words";
import { SERVICE_CARD_TARGET, ServiceCardActions } from "./service-card";
import { useConnectorPlace } from "./use-connector-place";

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

function connectorNeed(
  forNotes: boolean,
  ended: EndedConnection | null,
  now: number,
): ConnectorNeed {
  if (ended === null) return { kind: forNotes ? "notes" : "connect" };
  if (endedByWebhook(ended)) return { kind: "webhook" };
  return ended.reason === "access_ended"
    ? { kind: "reconnect", since: endedTime(ended.at, now) }
    : { kind: "connect" };
}

/** For a person who may not connect the service here: who can, and what to ask. */
export function ConnectorProposalTeammate(props: {
  readonly name: string;
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly forNotes: boolean;
  readonly ended: EndedConnection | null;
}): ReactNode {
  const { name, environmentId, environmentLabel } = props;
  const need = connectorNeed(props.forNotes, props.ended, useSampledNow());
  const members = useEnvironmentMembersList(environmentId, true);
  const { connectorsUrl } = useConnectorPlace(environmentId);
  const bot = useCardBotName();
  const { message, note } = askToConnect({
    name,
    environmentLabel,
    bot,
    need,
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
              {people ?? "An admin"} can {neededAct(need)}
            </span>
          )}
        </span>
      }
    >
      <CopyMessageButton
        look="card"
        message={message}
        shown
        label={COPY.copyMessage}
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
  return (
    <ConnectorFailureAsk
      failure={failureInList(view, catalogueId, place)}
      onAgain={returnActions(view).again}
    />
  );
}

/** What went wrong, and where somebody else or another page has to help, that. */
export function ConnectorFailureAsk(props: {
  readonly failure: ConnectorFailureLine;
  readonly onAgain: () => void;
}): ReactNode {
  const { failure } = props;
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
        onClick={props.onAgain}
      >
        {COPY.tryAgain}
      </Button>
    </ProposalAsk>
  );
}
