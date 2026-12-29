import { useCanStartRowAction } from "@/components/chat/chat-timeline-row-share";
import { useState, type MouseEvent, type ReactNode } from "react";
import { ArrowUpRight, Check } from "lucide-react";
import { toast } from "sonner";
import { useAuthStore } from "@/stores/auth/auth-store";
import { isBotConnectorOutage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { connectorProviderIdSchema } from "@traycer/protocol/environment/connector-bindings";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import type { RelayedChatPermission } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ChatRequestChange,
  ConnectorLine,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import { RequestSettlementAttribution } from "@/components/chat/segments/request-question-card";
import { connectorCatalogueName } from "@/components/chat/segments/connector-proposal-policy";
import { PostApprovalDetails } from "@/components/chat/segments/composer-slot-approval-queue";
import { RelayedPermissionSource } from "@/components/chat/segments/relayed-permission-source";
import {
  requestCardFindUnitId,
  type ToolPermissionText,
} from "@/components/chat/segments/request-card-text";
import { outcomeLook } from "@/components/chat/segments/request-look";
import {
  RequestShell,
  RequestWhy,
} from "@/components/chat/segments/request-shell";
import {
  SERVICE_CARD_TARGET,
  ServiceCardActions,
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
import { onMiddleClick } from "@/lib/dom/on-middle-click";
import { useOpenLink } from "@/lib/links/open-link";
import { cn } from "@/lib/utils";
import { useCardFind } from "@/stores/chats/chat-find-force-store-context";
import type { Offer } from "./answer-offer";

/**
 * The question before the bot changes something in one of its services, in the
 * server's words. Each answer is one press. What became of the change takes
 * the buttons' place, and comes from the change itself (`line`), never from
 * the answer: a yes holds the buttons until the service has answered, also in
 * a chat opened again meanwhile. One whose change nobody is making any more
 * says only how it was answered. Answered, it stays open without "Needs you":
 * what became of it, and the way to ask again, are read there.
 */
export function RequestChangeCard(props: {
  readonly requestId: string;
  readonly change: ChatRequestChange;
  readonly post: Extract<ToolPermissionText, { kind: "post" }> | null;
  readonly line: ConnectorLine | undefined;
  readonly settlement: ChatRequestSettlement | null;
  readonly session: RequestSession<"permission">;
  /** Whose question it is, when the card is drawn in another agent's chat. */
  readonly aside: ReactNode;
  readonly confirmation?: {
    readonly source: RelayedChatPermission["source"];
    readonly actions: ReactNode;
  };
}): ReactNode {
  const { aside, post, confirmation, ...question } = props;
  const { change, line, requestId, session, settlement } = question;
  const find = useCardFind(requestId);
  let footer: ReactNode = <ChangeFooter {...question} />;
  if (confirmation !== undefined) {
    footer =
      settlement === null ? (
        confirmation.actions
      ) : (
        <SettledWithoutLine
          settlement={settlement}
          savedHere={false}
          always={null}
        />
      );
  }
  return (
    <RequestShell
      find={find}
      readOnly={settlement !== null || line !== undefined}
      label={change.question}
      kind="Permission"
      askedAt={
        settlement?.at ??
        session.live?.payload.approval.card.requestedAt ??
        null
      }
      aside={aside}
      footer={<ServiceCardActions>{footer}</ServiceCardActions>}
      settled={null}
    >
      {confirmation === undefined ? null : (
        <RelayedPermissionSource source={confirmation.source} />
      )}
      <ServiceCardHead
        name={connectorCatalogueName(change.provider) ?? change.provider}
        catalogueId={change.provider}
      >
        {confirmation === undefined ? null : (
          <RelayedChangeService change={change} />
        )}
        <p
          data-chat-find-unit={requestCardFindUnitId(requestId, "asked")}
          className="m-0 font-medium wrap-anywhere text-foreground"
        >
          {change.question}
        </p>
        {post === null ? (
          <p
            data-chat-find-unit={requestCardFindUnitId(requestId, "details")}
            className="m-0 text-ui-xs wrap-anywhere text-muted-foreground"
          >
            {change.subject}
          </p>
        ) : null}
      </ServiceCardHead>
      {post === null ? null : (
        <div
          data-chat-find-unit={requestCardFindUnitId(requestId, "details")}
          className="flex min-w-0 flex-col gap-2"
        >
          <PostApprovalDetails post={post.post} input={post.input} />
        </div>
      )}
      <RequestSettlementAttribution settlement={settlement} session={session} />
    </RequestShell>
  );
}

function RelayedChangeService({
  change,
}: {
  readonly change: ChatRequestChange;
}): ReactNode {
  const openLink = useOpenLink();
  const { url } = change;
  const service = connectorProviderLabel(change.provider);
  function openService(event: MouseEvent<HTMLAnchorElement>): void {
    if (url === null) return;
    event.preventDefault();
    void openLink(url, "service", event);
  }
  return (
    <div className="text-ui-xs text-muted-foreground wrap-anywhere">
      {url === null ? (
        service
      ) : (
        <a
          href={url}
          className="underline underline-offset-2"
          onClick={openService}
          onAuxClick={onMiddleClick(openService)}
        >
          {service}
        </a>
      )}
    </div>
  );
}

function wantsChangeAlways(
  line: ConnectorChangedLine | null,
  settlement: ChatRequestSettlement | null,
  savedHere: boolean,
): boolean {
  if (line === null) return true;
  if (line.outcome === "declined") return false;
  return (
    line.always !== null || settlement?.outcome === "allowedAlways" || savedHere
  );
}

function SettledWithoutLine(props: {
  readonly settlement: ChatRequestSettlement;
  readonly savedHere: boolean;
  readonly always: ChangeAlways | null;
}): ReactNode {
  const { always, savedHere, settlement } = props;
  const { verdict } = outcomeLook(settlement.outcome);
  const showAskAgain =
    (settlement.outcome === "allowedAlways" || savedHere) &&
    always !== null &&
    always.granted;
  return (
    <>
      <span className="text-muted-foreground">{verdict}</span>
      {showAskAgain ? <OutcomeAction always={always} url={null} /> : null}
    </>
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
  const [savedForRequestId, setSavedForRequestId] = useState<string | null>(
    null,
  );
  const savedHere = savedForRequestId === requestId;
  const line = props.line?.kind === "changed" ? props.line : null;
  const always = useChangeAlways(
    change,
    session.isOwner && wantsChangeAlways(line, settlement, savedHere),
  );
  if (line !== null) return <ChangeOutcome line={line} always={always} />;
  if (settlement !== null && !isLineToCome(settlement, session)) {
    return (
      <SettledWithoutLine
        settlement={settlement}
        savedHere={savedHere}
        always={always}
      />
    );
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
      change={change}
      settlement={settlement}
      session={session}
      always={always}
      onSavedAlways={() => setSavedForRequestId(requestId)}
    />
  );
}

/**
 * Whether an answered question's line is still to come. The computer keeps the
 * request on the stream until the line is written, so one that is gone gets
 * none: the chat was copied meanwhile, or the line could not be written.
 */
function isLineToCome(
  { outcome }: ChatRequestSettlement,
  session: RequestSession<"permission">,
): boolean {
  return (
    session.live !== null && outcome !== "withdrawn" && outcome !== "unknown"
  );
}

/** The yes that covers every later change of this kind, by the whole bot. */
interface ChangeAlways {
  readonly label: string;
  /** `gone` on a server that keeps no list of them. */
  readonly offer: Offer;
  /** The bot may do this without asking now. */
  readonly granted: boolean;
  /** Whether it may is not known yet. */
  readonly loading: boolean;
  /** Saving or taking back is on its way, whichever surface it was pressed on. */
  readonly pending: boolean;
  readonly allow: () => Promise<void>;
  readonly verify: () => Promise<boolean>;
  readonly askAgain: () => Promise<void>;
}

/**
 * Null when the server offers no such yes for this change, or this person may
 * not edit the bot.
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
  if (offered === null || !parsedProvider.success || bot === null) return null;
  const key = { provider: parsedProvider.data, action: offered.action };
  return {
    label: offered.label,
    offer: standing.status === "unsupported" ? "gone" : "ready",
    granted: standing.rows.some(
      (row) => row.provider === key.provider && row.action === key.action,
    ),
    loading: standing.status === "loading",
    pending: standing.pending(key),
    allow: () => standing.allow(key),
    verify: () => standing.verify(key),
    askAgain: () => standing.askAgain(key),
  };
}

type ChangeAnswer = "no" | "always" | "yes";

/** A lost reply can mean the grant is already in effect. Never retry the PUT. */
async function saveStandingPost(
  standing: ChangeAlways,
): Promise<"saved" | "refused" | "unknown"> {
  try {
    await standing.allow();
    return "saved";
  } catch (error) {
    if (!isBotConnectorOutage(error)) return "refused";
    return (await standing.verify().catch(() => false)) ? "saved" : "unknown";
  }
}

/**
 * Only this window's accepted decision can authorize later posts. The card
 * can be gone by then, so the result belongs in a notice.
 */
async function allowCustomerPost(
  standing: ChangeAlways,
  { session, requestId, onSavedAlways }: ChangeAnswersProps,
): Promise<void> {
  const viewer = useAuthStore.getState().contextMetadata?.userId;
  const outcome = await session.confirmDecision(requestId, "allowOnce");
  if (outcome.kind !== "accepted") return;
  const result = await saveStandingPost(standing);
  if (useAuthStore.getState().contextMetadata?.userId !== viewer) return;
  if (result === "saved") {
    onSavedAlways();
    toast.success("Saved", { description: standing.label });
  } else {
    toast.error(
      result === "unknown"
        ? "Always may not have been saved"
        : `Couldn’t save “${standing.label}”`,
      { description: "Check Edit bot → Triggers → Without asking." },
    );
  }
}

interface ChangeAnswersProps {
  readonly requestId: string;
  readonly change: ChatRequestChange;
  readonly settlement: ChatRequestSettlement | null;
  readonly session: RequestSession<"permission">;
  readonly always: ChangeAlways | null;
  readonly onSavedAlways: () => void;
}

function ChangeAnswers(props: ChangeAnswersProps): ReactNode {
  const canStart = useCanStartRowAction();
  const { always, change, onSavedAlways, requestId, session, settlement } =
    props;
  const wrapLabel = change.provider === "jira";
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
  function press(given: "no" | "yes"): void {
    if (held || !canStart()) return;
    setPressed(given);
    setUnsaved(false);
    session.decideRequest(
      requestId,
      given === "no" ? "deny" : "allowOnce",
      null,
    );
  }
  function pressAlways(standing: ChangeAlways): void {
    if (held || !canStart()) return;
    const release = saving.take("always");
    if (release === null) return;
    setPressed("always");
    setUnsaved(false);
    if (change.provider === "jira" && change.acceptsAlways !== true) {
      void allowCustomerPost(standing, props).finally(release);
      return;
    }
    const hadBefore = standing.granted;
    const decision =
      change.acceptsAlways === true ? "allowAlways" : "allowOnce";
    void standing
      .allow()
      .then(
        async () => {
          const outcome = await session.confirmDecision(requestId, decision);
          if (outcome.kind !== "rejected") {
            onSavedAlways();
            return;
          }
          if (!hadBefore && outcome.settled?.outcome !== "allowedAlways") {
            await standing.askAgain().catch(() => undefined);
          }
        },
        () => {
          setUnsaved(true);
        },
      )
      .finally(release);
  }
  return (
    <>
      {unsaved ? <Unsaved /> : null}
      <AnswerButton
        variant="ghost"
        size="sm"
        gone={false}
        held={held}
        waiting={waiting === "no"}
        onPress={() => press("no")}
      >
        No
      </AnswerButton>
      {always === null ? null : (
        <AnswerButton
          variant="outline"
          size={wrapLabel ? "touch" : "sm"}
          gone={always.offer === "gone"}
          held={held}
          waiting={waiting === "always"}
          onPress={() => pressAlways(always)}
        >
          <span className={wrapLabel ? "min-w-0 wrap-anywhere" : "truncate"}>
            {always.label}
          </span>
        </AnswerButton>
      )}
      <AnswerButton
        variant="default"
        size="sm"
        gone={false}
        held={held}
        waiting={waiting === "yes"}
        onPress={() => press("yes")}
      >
        Yes
      </AnswerButton>
    </>
  );
}

/**
 * A held button keeps the focus and does nothing: after a press that could not
 * be saved, the next key press must not land on another button.
 */
const HELD_BUTTON =
  "aria-disabled:pointer-events-none aria-disabled:opacity-50";

function AnswerButton(props: {
  readonly variant: "ghost" | "outline" | "default";
  readonly size: "sm" | "touch";
  /** Not offered after all: its place stays, so the others keep theirs. */
  readonly gone: boolean;
  readonly held: boolean;
  /** Held for its own answer. */
  readonly waiting: boolean;
  readonly onPress: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <Button
      type="button"
      size={props.size}
      variant={props.variant}
      className={cn(
        SERVICE_CARD_TARGET,
        HELD_BUTTON,
        "max-w-full",
        props.gone && "invisible",
      )}
      aria-hidden={props.gone ? true : undefined}
      aria-disabled={props.held}
      aria-busy={props.waiting}
      onClick={props.onPress}
    >
      {props.children}
      {props.waiting ? <Waiting /> : null}
    </Button>
  );
}

/** The answer a card drawn again meanwhile waits on. */
function heldAnswer(
  settlement: ChatRequestSettlement | null,
  granted: boolean,
): ChangeAnswer | null {
  if (settlement === null) return null;
  if (settlement.outcome === "denied") return "no";
  if (settlement.outcome === "allowedAlways") return "always";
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
 * What became of the change, and a button that opens what was changed. One
 * answered "Always" offers to take that back instead, for as long as the bot
 * may do it without asking.
 */
function ChangeOutcome(props: {
  readonly line: ConnectorChangedLine;
  readonly always: ChangeAlways | null;
}): ReactNode {
  const { always } = props;
  const { line, outcome, url } = props.line;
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
      <OutcomeAction always={always} url={url} />
    </>
  );
}

/**
 * "Ask again" while the bot may do it without asking, otherwise "Open". Both
 * are the same button in the same place, so the focus stays on it when one
 * becomes the other.
 */
function OutcomeAction(props: {
  readonly always: ChangeAlways | null;
  readonly url: string | null;
}): ReactNode {
  const { always, url } = props;
  const canStart = useCanStartRowAction();
  const openLink = useOpenLink();
  const [unsaved, setUnsaved] = useState(false);
  function askAgain({ askAgain: takeBack, pending }: ChangeAlways): void {
    if (pending || !canStart()) return;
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
        className={cn(SERVICE_CARD_TARGET, HELD_BUTTON)}
        aria-disabled={always.pending}
        aria-busy={always.pending}
        onClick={() => askAgain(always)}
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
        onClick={(event) => void openLink(url, "service", event)}
      >
        Open
        <ArrowUpRight aria-hidden />
      </Button>
    );
  }
  return (
    <>
      {unsaved && always?.granted === true ? <Unsaved /> : null}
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
