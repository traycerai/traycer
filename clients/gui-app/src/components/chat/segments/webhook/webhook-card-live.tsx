import { REQUEST_TARGET } from "../request-look";
import { setupApprovalLabel } from "../setup-approval-label";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type {
  ConnectorWebhook,
  WebhookStamp,
} from "@traycer/protocol/environment/connector-webhooks";
import {
  TriggerProposalContext,
  useCanEditProposals,
  type TriggerProposalSession,
} from "@/components/chat/segments/trigger-proposal-context";
import {
  OFFER_BY_RIGHT,
  type Offer,
} from "@/components/chat/segments/answer-offer";
import { OfferedButton } from "@/components/chat/segments/offered-button";
import { openBotWebhook } from "@/components/task-bots/bot-settings-dialog-store";
import { useBotConnectorRight } from "@/components/task-bots/bot-channels/use-bot-mentions";
import { AskAdminLine } from "@/components/task-bots/bot-triggers/ask-admin-line";
import { useWebhookActions } from "@/components/task-bots/bot-triggers/webhook/use-webhook-actions";
import type { WebhookActions } from "@/components/task-bots/bot-triggers/webhook/webhook-actions";
import { WebhookAddressAndKey } from "@/components/task-bots/bot-triggers/webhook/webhook-copy-field";
import {
  WebhookDialogs,
  type WebhookDialog,
} from "@/components/task-bots/bot-triggers/webhook/webhook-dialogs";
import { useWebhookPressStore } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import { webhookStatus } from "@/components/task-bots/bot-triggers/webhook/webhook-status";
import { WebhookStatusLine } from "@/components/task-bots/bot-triggers/webhook/webhook-status-line";
import { chatRow } from "@/components/task-bots/chat-rows";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { computerNameFromLabel } from "@/lib/host/host-name";
import { useSampledNow } from "@/lib/relative-time";
import {
  holdTranscriptRow,
  transcriptRowKeyOf,
} from "@/lib/sandbox/overlay-owner";
import { useKnownWebhook } from "./use-known-webhook";
import { ownersChatRow, webhookBotOf } from "./use-thread-bot";
import {
  useWebhookCardAnswer,
  type WebhookCardAnswer,
} from "./use-webhook-card-answer";
import { useWebhookCardRunning } from "./use-webhook-card-chat";
import { useWebhookSettledAgain } from "./use-webhook-settled-again";
import {
  WebhookCard,
  WebhookCardAnswers,
  WebhookCardBar,
  WebhookCardOutcome,
  WebhookNoKeyLine,
  WebhookPending,
} from "./webhook-card";
import { WebhookCardMenu } from "./webhook-card-menu";
import {
  webhookCardView,
  type WebhookCardBody,
  type WebhookCardView,
} from "./webhook-card-policy";

interface CardProps {
  readonly blockId: string;
  readonly stamp: WebhookStamp;
  readonly startedAt: number;
}

/**
 * The card a bot drew for one of its webhooks. It reads from its stamp, and
 * its bot's list fills in what holds now.
 */
export function WebhookCardLive(props: CardProps): ReactNode {
  const session = use(TriggerProposalContext);
  const running = useWebhookCardRunning();
  if (session === null || props.stamp.forkedWithoutAnswer === true) {
    return (
      <PlainCard
        blockId={props.blockId}
        view={webhookCardView({
          stamp: props.stamp,
          known: { kind: "unknown" },
          running: props.stamp.forkedWithoutAnswer === true ? false : running,
          allowing: false,
        })}
        section={undefined}
        receiver={null}
      >
        {null}
      </PlainCard>
    );
  }
  return (
    <BotWebhookCard
      key={session.hostId}
      {...props}
      session={session}
      running={running}
    />
  );
}

function BotWebhookCard(
  props: CardProps & {
    readonly session: TriggerProposalSession;
    readonly running: boolean;
  },
): ReactNode {
  const { blockId, session } = props;
  const { key: bot, hostId: botHostId } = webhookBotOf(session);
  const { hostId, publishedCopy } = session;
  const { botChatId: chatId } = session.bot;
  const canEditProposals = useCanEditProposals();
  const canEdit = publishedCopy ? session.canEdit : canEditProposals;
  const answer = useWebhookCardAnswer({
    bot,
    chatId,
    hostId,
    publishedCopy,
    blockId,
    stamp: props.stamp,
  });
  const { stamp } = answer;
  const known = useKnownWebhook(bot, {
    bindingId: stamp.bindingId,
    state: stamp.state,
    startedAt: props.startedAt,
  });
  const view = webhookCardView({
    stamp,
    known,
    running: props.running,
    allowing: answer.sending === "allow",
  });
  // The computer never took the answer this card was given: say it again, so
  // the bot is told of a webhook that is there.
  useWebhookSettledAgain({
    blockId,
    tell: answer.tellSettled,
    owed:
      canEdit &&
      answer.settles &&
      !answer.settling &&
      (view.body.kind === "live" || view.body.kind === "resumed") &&
      (props.stamp.state === "waiting" || props.stamp.state === "failed"),
  });
  const { section, pressed } = useKeptFocus(view.body.kind);
  const computer = useComputerName(botHostId);
  const receiver = useReceiverLink(
    bot,
    chatId,
    view.body.kind === "removed"
      ? chatId
      : (view.receiverChatId ?? bot.botChatId),
  );
  const shared = { blockId, view, section, receiver };
  if (view.body.kind === "live") {
    const { webhook } = view.body;
    // The server gives the address to whoever may edit the bot.
    return canEdit && webhook.address !== null ? (
      <EditedCard
        {...shared}
        webhook={webhook}
        bot={bot}
        publishedCopy={publishedCopy}
        computer={computer}
        toCopy={stamp.kind !== "shown"}
      />
    ) : (
      <PlainCard {...shared}>
        <WebhookStatusLine
          webhook={webhook}
          computer={computer}
          onOpenRequests={null}
        />
      </PlainCard>
    );
  }
  if (!canEdit) return <PlainCard {...shared}>{null}</PlainCard>;
  return (
    <EditorPlainCard
      {...shared}
      bot={bot}
      body={view.body}
      answer={answer}
      publishedCopy={publishedCopy}
      onPress={pressed}
    />
  );
}

interface SharedCardProps {
  readonly blockId: string;
  readonly view: WebhookCardView;
  readonly section: RefObject<HTMLElement | null> | undefined;
  readonly receiver: ReactNode;
}

/**
 * That card for someone who can edit the bot. Only they have answers, so only
 * they read the connector right, which the adding ones wait for.
 */
function EditorPlainCard(
  props: SharedCardProps & {
    readonly bot: ConnectorBotKey;
    readonly body: WebhookCardBody;
    readonly answer: WebhookCardAnswer;
    readonly publishedCopy: boolean;
    readonly onPress: () => void;
  },
): ReactNode {
  const right = useBotConnectorRight(props.bot);
  return (
    <PlainCard {...props}>
      <Answers
        body={props.body}
        offer={OFFER_BY_RIGHT[right]}
        answer={props.answer}
        publishedCopy={props.publishedCopy}
        onPress={props.onPress}
      />
    </PlainCard>
  );
}

/** The card while there is nothing to do to its webhook. */
function PlainCard(
  props: SharedCardProps & {
    /** What a person can answer, in the place of a card's own outcome. */
    readonly children: ReactNode;
  },
): ReactNode {
  const { view } = props;
  return (
    <WebhookCard
      blockId={props.blockId}
      heading={view.heading}
      name={view.name}
      instruction={view.instruction}
      receiver={props.receiver}
      menu={null}
      section={props.section}
    >
      {view.noKeyLine ? <WebhookNoKeyLine /> : null}
      {props.children ?? <Outcome body={view.body} action={null} />}
    </WebhookCard>
  );
}

/** What became of the card, where that is not the webhook itself. */
function Outcome(props: {
  readonly body: WebhookCardBody;
  readonly action: ReactNode;
}): ReactNode {
  const { body } = props;
  switch (body.kind) {
    case "preparing":
      return <WebhookPending label="Preparing" />;
    case "adding":
      return <WebhookPending label="Adding" />;
    case "failed":
      return (
        <WebhookCardOutcome
          tone="attention"
          text={
            body.reason === null
              ? "Couldn’t add the webhook"
              : `Couldn’t add the webhook · ${body.reason}`
          }
          action={props.action}
        />
      );
    case "dismissed":
      return (
        <WebhookCardOutcome
          tone="quiet"
          text="Dismissed"
          action={props.action}
        />
      );
    case "resumed":
      return <WebhookCardOutcome tone="good" text="Resumed" action={null} />;
    case "removed":
      return <WebhookCardOutcome tone="quiet" text="Removed" action={null} />;
    default:
      return null;
  }
}

/** The computer turns down no card whose own call never settled it. */
function offersNotNow(
  answer: WebhookCardAnswer,
  publishedCopy: boolean,
): boolean {
  return publishedCopy || (answer.settles && answer.stamp.state !== "adding");
}

/**
 * The card's answers for a person who can edit the bot. In a published copy
 * the ones its computer has to take stay in view, disabled. Without the
 * connector right none of them adds, and until it is read those that do wait.
 */
function Answers(props: {
  readonly body: WebhookCardBody;
  /** The answers that add, by the connector right. */
  readonly offer: Offer;
  readonly answer: WebhookCardAnswer;
  readonly publishedCopy: boolean;
  readonly onPress: () => void;
}): ReactNode {
  const { body, offer, answer, publishedCopy } = props;
  const button = (
    label: string,
    variant: "ghost" | "outline" | "default",
    choice: {
      readonly offer: Offer;
      readonly sends: WebhookCardAnswer["sending"];
      /** Null while there is nothing to send, or nobody to take it. */
      readonly press: (() => void) | null;
    },
  ): ReactNode => (
    <OfferedButton
      offer={choice.offer}
      size={variant === "outline" ? "two-line" : "default-touch"}
      variant={variant}
      className={`${REQUEST_TARGET} max-w-full whitespace-normal`}
      disabled={choice.press === null}
      aria-disabled={answer.sending === null ? undefined : true}
      onClick={() => {
        props.onPress();
        choice.press?.();
      }}
    >
      {answer.sending === choice.sends ? <Sending /> : null}
      {label}
    </OfferedButton>
  );
  const allow = (always: boolean) => ({
    offer,
    sends: "allow" as const,
    press: publishedCopy ? null : () => answer.allow(always),
  });
  if (body.kind === "failed") {
    return (
      <>
        <Outcome
          body={body}
          action={
            offer === "gone"
              ? null
              : button("Try again", "outline", allow(answer.askedAlways))
          }
        />
        <AskAdminLine shown={offer === "gone"} className="m-0" />
      </>
    );
  }
  const failure =
    answer.failure === null ? null : (
      <WebhookCardOutcome
        tone="attention"
        text={answer.failure}
        action={null}
      />
    );
  if (body.kind === "dismissed" && answer.reopen !== null) {
    return (
      <>
        <Outcome
          body={body}
          action={button("Ask again", "outline", {
            offer: "ready",
            sends: "reopen",
            press: answer.reopen,
          })}
        />
        {failure}
      </>
    );
  }
  if (body.kind !== "ask" && body.kind !== "ask-resume") {
    return <Outcome body={body} action={null} />;
  }
  const paused = body.kind === "ask-resume" ? body.webhook : null;
  return (
    <>
      {failure}
      {/* The line beside the answers wraps under them, so it moves none. */}
      <div className="flex min-w-0 flex-row-reverse flex-wrap items-center gap-2">
        <WebhookCardAnswers>
          {offersNotNow(answer, publishedCopy)
            ? button("Not now", "ghost", {
                offer: "ready",
                sends: "dismiss",
                press: publishedCopy ? null : answer.dismiss,
              })
            : null}
          {body.kind === "ask" && body.always
            ? button(setupApprovalLabel("webhook"), "outline", allow(true))
            : null}
          {body.kind === "ask"
            ? button("Allow", "default", allow(false))
            : button("Resume", "default", {
                offer,
                sends: "resume",
                press: paused === null ? null : () => answer.resume(paused),
              })}
        </WebhookCardAnswers>
        <AskAdminLine shown={offer === "gone"} className="m-0 mr-auto" />
      </div>
    </>
  );
}

/** The webhook itself, for a person who can edit the bot. */
function EditedCard(
  props: SharedCardProps & {
    readonly webhook: ConnectorWebhook;
    readonly bot: ConnectorBotKey;
    readonly publishedCopy: boolean;
    readonly computer: string | null;
    /** Whether its address and key are new, to be copied from here. */
    readonly toCopy: boolean;
  },
): ReactNode {
  const { view, webhook, section, computer, bot, publishedCopy } = props;
  const { bindingId } = webhook;
  const actions = useWebhookActions(bot, webhook, true);
  useValuesToCopy(webhook, props.toCopy);
  const [shown, setShown] = useState<{
    readonly dialog: WebhookDialog | null;
    readonly opener: HTMLElement | null;
  }>({ dialog: null, opener: null });
  // The bot's settings open on the task's own record of it.
  const opensSettings = useMaybeEpicStore(
    ({ chats }) =>
      chatRow(chats.byId, bot.botChatId)?.userId === bot.botOwnerKey,
    false,
  );
  const openTriggers = (kind: "edit" | "requests") =>
    opensSettings
      ? (opener: HTMLElement): void =>
          openBotWebhook(bot, { kind, bindingId }, opener)
      : null;
  const openDialog =
    (dialog: WebhookDialog) =>
    (opener: HTMLElement): void =>
      setShown({ dialog, opener });
  // The window asks the person something about this row's webhook, so the row
  // stays mounted while it is open: a list that virtualized it away, as the
  // list does when a request arrives below, would take the window with it.
  const asking = shown.dialog !== null;
  useLayoutEffect(() => {
    if (!asking) return;
    const row = transcriptRowKeyOf(section?.current ?? null);
    return row === null ? undefined : holdTranscriptRow(row);
  }, [asking, section]);
  return (
    <>
      <WebhookCard
        blockId={props.blockId}
        heading={view.heading}
        name={view.name}
        instruction={view.instruction}
        receiver={props.receiver}
        section={section}
        menu={
          <WebhookCardMenu
            name={webhook.name}
            onPause={
              // A write of its own is on; another would be held and do nothing.
              webhook.state === "paused" || actions.writing !== null
                ? null
                : () => actions.setReceiving(false)
            }
            onRequests={openTriggers("requests")}
            onKey={openDialog("key")}
            onEdit={openTriggers("edit")}
            onRemove={openDialog("remove")}
          />
        }
      >
        {/* Leave room for the status link’s touch target above its text. */}
        <div data-find-skip="" className="pointer-coarse:mb-1">
          <WebhookAddressAndKey webhook={webhook} actions={actions} />
        </div>
        <WebhookCardBar
          action={
            <EndButton
              webhook={webhook}
              actions={actions}
              computer={computer}
              publishedCopy={publishedCopy}
              onKey={openDialog("key")}
            />
          }
        >
          <WebhookStatusLine
            webhook={webhook}
            computer={computer}
            onOpenRequests={openTriggers("requests")}
          />
        </WebhookCardBar>
      </WebhookCard>
      <WebhookDialogs
        webhook={webhook}
        actions={actions}
        dialog={shown.dialog}
        opener={shown.opener}
        onClose={() => setShown((was) => ({ ...was, dialog: null }))}
        onReplaced={() => undefined}
        onRemoved={() => undefined}
        onCloseAutoFocus={(event) => {
          if (shown.opener?.isConnected !== false) return;
          event.preventDefault();
          section?.current?.focus();
        }}
      />
    </>
  );
}

/** The one thing to press about how the webhook is doing now. */
function EndButton(props: {
  readonly webhook: ConnectorWebhook;
  readonly actions: WebhookActions;
  readonly computer: string | null;
  readonly publishedCopy: boolean;
  readonly onKey: (opener: HTMLElement) => void;
}): ReactNode {
  const { webhook, actions, onKey } = props;
  const now = useSampledNow();
  const press = useWebhookPressStore(
    (state) => state.presses[webhook.bindingId] ?? null,
  );
  const writing = actions.writing === null ? undefined : true;
  if (webhook.state === "paused") {
    return (
      <Button
        type="button"
        size="default-touch"
        variant="outline"
        aria-disabled={writing}
        onClick={() => actions.setReceiving(true)}
      >
        {actions.writing === "resume" ? <Sending /> : null}
        Resume
      </Button>
    );
  }
  const status = webhookStatus(webhook, {
    press,
    now,
    computer: props.computer,
  });
  if (status.asksForKey) {
    return (
      <Button
        type="button"
        size="default-touch"
        variant="outline"
        onClick={(event) => onKey(event.currentTarget)}
      >
        Key
      </Button>
    );
  }
  // Only the tool can sign with its own secret.
  if (webhook.keyKind === "tool") return null;
  return (
    <Button
      type="button"
      size="default-touch"
      variant="outline"
      disabled={props.publishedCopy || webhook.waiting !== null}
      aria-disabled={actions.testing ? true : writing}
      onClick={actions.test}
    >
      {actions.testing ? <Sending /> : null}
      Test
    </Button>
  );
}

function Sending(): ReactNode {
  return (
    <AgentSpinningDots
      className={undefined}
      testId={undefined}
      variant={undefined}
      tone="inherit"
    />
  );
}

/**
 * Offers a new webhook's values to copy. Nothing has reached it yet, so its
 * tool may still need them.
 */
function useValuesToCopy(webhook: ConnectorWebhook, isNew: boolean): void {
  const { bindingId } = webhook;
  const offerNew = useWebhookPressStore((state) => state.offerNew);
  const offer =
    useWebhookPressStore((state) => state.toCopy[bindingId] === undefined) &&
    isNew &&
    webhook.changed === null &&
    webhook.lastDelivered === null &&
    webhook.lastTest === null &&
    webhook.lastRefused === null;
  useLayoutEffect(() => {
    if (offer) offerNew(bindingId);
  }, [offer, bindingId, offerNew]);
}

/**
 * An answer takes its own button away. The focus then goes to the card, so a
 * keyboard keeps its place and a screen reader hears what it became.
 */
function useKeptFocus(kind: WebhookCardBody["kind"]): {
  readonly section: RefObject<HTMLElement | null>;
  readonly pressed: () => void;
} {
  const section = useRef<HTMLElement | null>(null);
  const answered = useRef(false);
  useEffect(() => {
    if (!answered.current) return;
    const { activeElement, body } = document;
    if (activeElement === null || activeElement === body) {
      section.current?.focus({ preventScroll: true });
    }
    if (kind !== "adding" && kind !== "kept") answered.current = false;
  }, [kind]);
  return {
    section,
    pressed: () => {
      answered.current = true;
    },
  };
}

/** The bot's computer by name, or null while the app does not know it. */
function useComputerName(hostId: string | null): string | null {
  const host = useHostDirectoryEntry(hostId);
  return host === null || hostId === null
    ? null
    : computerNameFromLabel(host.label, hostId);
}

/** The chat that gets the requests; nothing for the one the card is in. */
function useReceiverLink(
  bot: ConnectorBotKey,
  cardChatId: string,
  chatId: string,
): ReactNode {
  const name = useMaybeEpicStore(
    (state) =>
      chatId === cardChatId
        ? null
        : (ownersChatRow(state.chats, bot.botOwnerKey, chatId)?.title ?? null),
    null,
  );
  if (name === null) return null;
  return (
    <button
      type="button"
      // Its line is thinner than a finger, and nothing beside it is pressed.
      className="relative min-w-0 rounded-sm outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-3.5"
      onClick={() => openTaskChat(bot.taskId, chatId, null)}
    >
      <span className="block truncate underline underline-offset-3">
        {name}
      </span>
    </button>
  );
}
