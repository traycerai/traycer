import { useState, type ReactNode } from "react";
import { ArrowUpRight, Check } from "lucide-react";
import { connectorProviderIdSchema } from "@traycer/protocol/environment/connector-bindings";
import type {
  ChatRequestChange,
  ConnectorLine,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import { connectorCatalogueName } from "@/components/chat/segments/connector-proposal-policy";
import { requestCardFindUnitId } from "@/components/chat/segments/request-card-text";
import { outcomeLook } from "@/components/chat/segments/request-look";
import { RequestWhy } from "@/components/chat/segments/request-shell";
import {
  SERVICE_CARD_TARGET,
  ServiceCardActions,
  ServiceCardFrame,
  ServiceCardHead,
} from "@/components/chat/segments/service-card";
import { useCanEditProposals } from "@/components/chat/segments/trigger-proposal-context";
import type { RequestSession } from "@/components/chat/segments/use-request-session";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useOwningBotKey } from "@/hooks/bot-connectors/use-owning-bot-key";
import {
  useBotStanding,
  type BotStanding,
} from "@/hooks/bot-triggers/use-bot-standing";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useOpenLink } from "@/lib/links/open-link";
import { cn } from "@/lib/utils";
import { useCardFind } from "@/stores/chats/chat-find-force-store-context";

/**
 * The question before the bot changes something in one of its services, in the
 * server's words. Each answer is one press. What became of the change takes
 * the buttons' place, and comes from the change itself (`line`), never from
 * the answer: a yes holds the buttons until the service has answered, also in
 * a chat opened again meanwhile.
 */
export function RequestChangeCard(props: {
  readonly requestId: string;
  readonly change: ChatRequestChange;
  readonly line: ConnectorLine | undefined;
  readonly settlement: ChatRequestSettlement | null;
  readonly session: RequestSession<"permission">;
}): ReactNode {
  const { change, requestId } = props;
  const find = useCardFind(requestId);
  return (
    <section
      aria-label={change.question}
      data-find-skip={find === null ? "" : undefined}
      data-request-card=""
      // The margin clears the "Jump to latest" pill, as `RequestShell`'s does.
      className="@container flex w-full min-w-0 scroll-mb-12 text-ui-sm"
    >
      <ServiceCardFrame>
        <ServiceCardHead
          name={connectorCatalogueName(change.provider) ?? change.provider}
          catalogueId={change.provider}
        >
          <p
            data-chat-find-unit={requestCardFindUnitId(requestId, "asked")}
            className="m-0 font-medium wrap-anywhere text-foreground"
          >
            {change.question}
          </p>
          <p
            data-chat-find-unit={requestCardFindUnitId(requestId, "details")}
            className="m-0 text-ui-xs wrap-anywhere text-muted-foreground"
          >
            {change.subject}
          </p>
        </ServiceCardHead>
        <ServiceCardActions>
          <ChangeFooter {...props} />
        </ServiceCardActions>
      </ServiceCardFrame>
    </section>
  );
}

function ChangeFooter(props: {
  readonly requestId: string;
  readonly change: ChatRequestChange;
  readonly line: ConnectorLine | undefined;
  readonly settlement: ChatRequestSettlement | null;
  readonly session: RequestSession<"permission">;
}): ReactNode {
  const { change, requestId, session, settlement } = props;
  const line = props.line?.kind === "changed" ? props.line : null;
  const always = useChangeAlways(
    change,
    session.isOwner && (line === null || line.outcome === "done"),
  );
  if (line !== null) return <ChangeOutcome line={line} always={always} />;
  if (settlement !== null && !isAnswer(settlement)) {
    const { verdict } = outcomeLook(settlement.outcome);
    return <span className="text-muted-foreground">{verdict}</span>;
  }
  if (!session.isOwner) {
    return settlement === null && session.live !== null ? (
      <RequestWhy>
        Only {session.ownerName ?? "the chat owner"} can answer this.
      </RequestWhy>
    ) : null;
  }
  if (settlement === null && (session.live === null || !session.supported)) {
    return null;
  }
  return (
    <ChangeAnswers
      requestId={requestId}
      settlement={settlement}
      session={session}
      always={always}
    />
  );
}

/** Whether a settled question was answered, so its line is still to come. */
function isAnswer({ outcome }: ChatRequestSettlement): boolean {
  return outcome !== "withdrawn" && outcome !== "unknown";
}

/** The yes that covers every later change of this kind, by the whole bot. */
interface ChangeAlways {
  readonly label: string;
  /** The bot may do this without asking now. */
  readonly granted: boolean;
  /** Whether it may is not known yet. */
  readonly loading: boolean;
  /** Saving or taking back is on its way, whichever surface it was pressed on. */
  readonly pending: boolean;
  readonly allow: () => Promise<void>;
  readonly askAgain: () => Promise<void>;
}

/**
 * Null when the server offers no such yes for this change, keeps no list of
 * them, or this person may not edit the bot.
 */
function useChangeAlways(
  change: ChatRequestChange,
  wanted: boolean,
): ChangeAlways | null {
  const canEdit = useCanEditProposals();
  const bot = useOwningBotKey(useChatAttachmentScope());
  const parsedProvider = connectorProviderIdSchema.safeParse(change.provider);
  const offered =
    wanted && canEdit && parsedProvider.success ? change.always : null;
  const standing: BotStanding = useBotStanding(offered === null ? null : bot);
  if (
    offered === null ||
    !parsedProvider.success ||
    standing.status === "unsupported"
  ) {
    return null;
  }
  const key = { provider: parsedProvider.data, action: offered.action };
  return {
    label: offered.label,
    granted: standing.rows.some(
      (row) => row.provider === key.provider && row.action === key.action,
    ),
    loading: standing.status === "loading",
    pending: standing.pending(key),
    allow: () => standing.allow(key),
    askAgain: () => standing.askAgain(key),
  };
}

type ChangeAnswer = "no" | "always" | "yes";

/**
 * The three answers. "Always" is saved for the bot first and only then
 * answers yes, so a yes that could not be saved changes nothing.
 */
function ChangeAnswers(props: {
  readonly requestId: string;
  readonly settlement: ChatRequestSettlement | null;
  readonly session: RequestSession<"permission">;
  readonly always: ChangeAlways | null;
}): ReactNode {
  const { always, requestId, session, settlement } = props;
  const [pressed, setPressed] = useState<ChangeAnswer | null>(null);
  const [unsaved, setUnsaved] = useState(false);
  const saving = useWriteSlot<"always">();
  const held =
    settlement !== null ||
    session.busy ||
    saving.holder !== null ||
    always?.pending === true;
  const waiting = held
    ? (pressed ?? heldAnswer(settlement, always?.granted === true))
    : null;
  function answer(given: ChangeAnswer): void {
    setPressed(given);
    setUnsaved(false);
    session.decideRequest(
      requestId,
      given === "no" ? "deny" : "allowOnce",
      null,
    );
  }
  function answerAlways(save: () => Promise<void>): void {
    const release = saving.take("always");
    if (release === null) return;
    setPressed("always");
    setUnsaved(false);
    void save().then(
      () => {
        answer("always");
        release();
      },
      () => {
        setUnsaved(true);
        release();
      },
    );
  }
  return (
    <>
      {unsaved ? <Unsaved /> : null}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className={SERVICE_CARD_TARGET}
        disabled={held}
        onClick={() => answer("no")}
      >
        No
        {waiting === "no" ? <Waiting /> : null}
      </Button>
      {always === null ? null : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={cn(SERVICE_CARD_TARGET, "max-w-full")}
          disabled={held}
          onClick={() => answerAlways(always.allow)}
        >
          <span className="truncate">{always.label}</span>
          {waiting === "always" ? <Waiting /> : null}
        </Button>
      )}
      <Button
        type="button"
        size="sm"
        variant="default"
        className={SERVICE_CARD_TARGET}
        disabled={held}
        onClick={() => answer("yes")}
      >
        Yes
        {waiting === "yes" ? <Waiting /> : null}
      </Button>
    </>
  );
}

/** The answer a card drawn again meanwhile waits on. */
function heldAnswer(
  settlement: ChatRequestSettlement | null,
  granted: boolean,
): ChangeAnswer | null {
  if (settlement === null) return null;
  if (settlement.outcome === "denied") return "no";
  return granted ? "always" : "yes";
}

type ConnectorChangedLine = Extract<ConnectorLine, { kind: "changed" }>;

const OUTCOME_TONE: Record<ConnectorChangedLine["outcome"], string> = {
  done: "text-success-foreground",
  declined: "text-muted-foreground",
  failed: "text-destructive",
  unknown: "text-muted-foreground",
};

/**
 * What became of the change. While the bot may do it without asking, the
 * button beside a finished one takes that back; otherwise it opens what was
 * changed.
 */
function ChangeOutcome(props: {
  readonly line: ConnectorChangedLine;
  readonly always: ChangeAlways | null;
}): ReactNode {
  const { always } = props;
  const { line, outcome, url } = props.line;
  const openLink = useOpenLink();
  const [unsaved, setUnsaved] = useState(false);
  function askAgain(takeBack: () => Promise<void>): void {
    setUnsaved(false);
    takeBack().catch(() => setUnsaved(true));
  }
  let action: ReactNode = null;
  if (always !== null && always.granted) {
    action = (
      <Button
        type="button"
        size="sm"
        variant="outline"
        className={SERVICE_CARD_TARGET}
        disabled={always.pending}
        onClick={() => askAgain(always.askAgain)}
      >
        Ask again
        {always.pending ? <Waiting /> : null}
      </Button>
    );
  } else if (url !== null && always?.loading !== true) {
    action = (
      <Button
        type="button"
        size="sm"
        variant="outline"
        className={SERVICE_CARD_TARGET}
        onClick={(event) => void openLink(url, "markdown", event)}
      >
        Open
        <ArrowUpRight aria-hidden />
      </Button>
    );
  }
  return (
    <>
      <span
        role="status"
        className={cn(
          "flex min-w-0 items-center gap-2 wrap-anywhere",
          OUTCOME_TONE[outcome],
        )}
      >
        {outcome === "done" ? (
          <Check className="size-3.5 shrink-0" aria-hidden />
        ) : null}
        {line}
      </span>
      {unsaved ? <Unsaved /> : null}
      {action}
    </>
  );
}

function Unsaved(): ReactNode {
  return (
    <span role="alert" className="text-destructive">
      Couldn&apos;t save
    </span>
  );
}

function Waiting(): ReactNode {
  return (
    <AgentSpinningDots
      className={undefined}
      testId={undefined}
      variant={undefined}
    />
  );
}
