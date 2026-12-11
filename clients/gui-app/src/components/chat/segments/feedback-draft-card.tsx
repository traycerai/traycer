import { use, useContext, useId, useState, type ReactNode } from "react";
import { MessageSquareText } from "lucide-react";
import { create, useStore } from "zustand";
import type { ToolCallFeedbackDraftStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import type { ChatFeedbackDraftDecision } from "@traycer/protocol/host/chat/feedback-draft";
import {
  useChatTileSession,
  type ChatTileSessionValue,
} from "@/components/chat/chat-tile-session-context";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import { PublishedFeedbackDraftContext } from "./published-feedback-draft-context";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useChatComputerOutOfReach } from "@/hooks/chats/use-chat-computer-out-of-reach";
import type { ChatSessionAddress } from "@/stores/chats/session-registry";
import { ChatStatusReadOnlyContext } from "@/components/chat/chat-status-capabilities";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  type FeedbackDraftBlockRef,
  useChatFeedbackDraftDecideMutation,
  useChatFeedbackDraftDecisionState,
  useChatFeedbackDraftPreviewQuery,
  useSettleFeedbackDraftDecision,
  useChatFeedbackDraftSupported,
} from "@/hooks/chats/use-chat-feedback-draft";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { newFeedbackDraftClientActionId } from "@/lib/chats/feedback-draft-client-action-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import type { HostRpcRegistry } from "@/lib/host";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import {
  scopedChatOpenId,
  useChatOpenStoreScope,
} from "@/stores/chats/open-store-scope";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import { SegmentCard } from "./segment-card";
import { ownValue } from "@/lib/own-value";
import { useTileChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind-context";
import { chatNoun } from "@/lib/display-title";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";

const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  tool_problem: "Tool problem",
  missing_capability: "Missing capability",
  unmet_user_expectation: "Didn't work as expected",
  suggestion: "Suggestion",
};

/** The category's label; one this build has not heard of reads generically. */
function feedbackDraftCategoryLabel(category: string): string {
  return ownValue(CATEGORY_LABELS, category) ?? "Feedback";
}

/**
 * Why this reader cannot send the draft, or `null` when they can. Checked in
 * order: a transcript with no live chat, a reader who may not act on the
 * chat, a host that cannot send.
 */
export type FeedbackDraftReadOnlyReason =
  | "no-chat"
  | "not-allowed"
  | "host-unsupported"
  | "source-unavailable";

/** Why the draft cannot be sent, naming the chat by its kind ("this bot"). */
function readOnlyCopy(
  reason: FeedbackDraftReadOnlyReason,
  chatKind: ChatTitleKind,
): string {
  const noun = chatNoun(chatKind);
  switch (reason) {
    case "source-unavailable":
      return "This feedback draft is unavailable. Try again when its computer is connected.";
    case "no-chat":
      return `Open this ${noun} in the desktop app to send it.`;
    case "not-allowed":
      return `Only someone who can act in this ${noun} can send it.`;
    case "host-unsupported":
      return "Update Traycer on this computer to send it.";
  }
}

const SETTLED_BADGE: Record<
  Exclude<ToolCallFeedbackDraftStamp["state"], "pending" | "failed">,
  string
> = {
  sent: "Sent",
  skipped: "Skipped",
  unknown: "Reviewed",
};

interface FeedbackDraftCardProps {
  readonly id: string;
  readonly draft: ToolCallFeedbackDraftStamp;
  readonly headerFindUnitId: string | null;
}

/**
 * Feedback an agent drafted about Traycer, on the tool call that drafted it.
 * Nothing is sent until the reader presses Send. A pending (or failed) draft
 * shows its fields and the Send and Skip actions; a settled one collapses to
 * its header and state.
 */
export function FeedbackDraftCard(props: FeedbackDraftCardProps): ReactNode {
  const session = useChatTileSession();
  const readOnly = useContext(ChatStatusReadOnlyContext);
  const published = use(PublishedFeedbackDraftContext);
  const scope = useChatAttachmentScope();
  if ((published === "held" || published === "unavailable") && scope !== null) {
    return (
      <FeedbackDraftView
        {...props}
        live={{
          blockRef: {
            epicId: scope.epicId,
            chatId: scope.chatId,
            blockId: props.id,
          },
          client: null,
          readOnly: null,
          held:
            published === "held" ? "published-copy" : "computer-unreachable",
          isPending: false,
          decide: noDecision,
        }}
      />
    );
  }
  if (session === null || readOnly || published === "read-only") {
    return <FeedbackDraftView {...props} live={null} />;
  }
  return (
    <LiveFeedbackDraftCard
      {...props}
      session={session}
      blockRef={{
        epicId: session.epicId,
        chatId: chatIdOf(session.address),
        blockId: props.id,
      }}
    />
  );
}

type ChatActSlice = Pick<ChatSessionState, "access">;
const noSessionActSlice = create<ChatActSlice>()(() => ({ access: null }));

function LiveFeedbackDraftCard(
  props: FeedbackDraftCardProps & {
    readonly session: ChatTileSessionValue;
    readonly blockRef: FeedbackDraftBlockRef;
  },
): ReactNode {
  const { blockRef, session } = props;
  const { hostId } = session;
  const handle = useExistingChatSessionHandle(
    session.epicId,
    session.address,
    hostId,
  );
  // A tile bound to Traycer cloud names no computer of the chat's, so only a
  // computer the tile is bound to can be the one reported unreachable.
  const computerUnreachable =
    useChatComputerOutOfReach() && hostId !== POOL_HOST_ID;
  const canAct = useStore(
    handle === null ? noSessionActSlice : handle.store,
    (state) => (state.access === null ? null : state.access.canAct),
  );
  const servedByCloud = handle?.servingHostId === POOL_HOST_ID;
  // A reader who may not act is told so before any hold, in the order of
  // `FeedbackDraftReadOnlyReason`. While Traycer cloud serves, `canAct` is the
  // serving session's, which acts for no one, so it says nothing of the reader.
  const held =
    canAct === false && !servedByCloud
      ? null
      : feedbackDraftHold(servedByCloud, computerUnreachable);
  const supported = useChatFeedbackDraftSupported(hostId);
  const client = useHostClientForHostId(hostId);
  const draftRef = { ...blockRef, hostId };
  const decide = useChatFeedbackDraftDecideMutation(client, draftRef);
  const decision = useChatFeedbackDraftDecisionState(client, draftRef);
  useSettleFeedbackDraftDecision(
    client,
    draftRef,
    "card",
    props.draft.state === "sent" || props.draft.state === "skipped",
  );
  const readOnly = held === null ? liveReadOnlyReason(canAct, supported) : null;
  // The settled stamp also arrives as a row update; until it does, the
  // answer to a decision made here or on the draft's notification row is
  // what the card shows.
  const settled = decision.settled;
  const draft =
    settled !== null &&
    (props.draft.state === "pending" || props.draft.state === "failed")
      ? settled
      : props.draft;
  return (
    <FeedbackDraftView
      id={props.id}
      draft={draft}
      headerFindUnitId={props.headerFindUnitId}
      live={{
        blockRef,
        client,
        readOnly,
        held,
        // Unknown standing (the chat is still connecting) holds the buttons
        // without claiming the reader may not act. So does a decision the
        // draft's notification row has out.
        isPending: decision.isPending || (held === null && canAct === null),
        decide: (decision, includeDiagnostics) => {
          decide.mutate({
            ...blockRef,
            decision,
            includeDiagnostics,
            clientActionId: newFeedbackDraftClientActionId(),
          });
        },
      }}
    />
  );
}

/**
 * Why a draft cannot be sent now: the decision runs in the chat's live
 * session on its computer. While that computer is unreachable the card says
 * so, whoever serves the transcript (the cloud, or a session still attached to
 * the computer that stopped). While it is reachable but the cloud serves the
 * chat (one the computer evicted) the controls are held with no line, since
 * connecting it would not help. `null` for a chat its reachable computer
 * serves.
 */
function feedbackDraftHold(
  servedByCloud: boolean,
  computerUnreachable: boolean,
): FeedbackDraftHold | null {
  if (computerUnreachable) return "computer-unreachable";
  return servedByCloud ? "served-by-cloud" : null;
}

function chatIdOf(address: ChatSessionAddress): string {
  return typeof address === "string" ? address : address.chatId;
}

function liveReadOnlyReason(
  canAct: boolean | null,
  supported: boolean | null,
): FeedbackDraftReadOnlyReason | null {
  if (canAct === false) return "not-allowed";
  if (supported === false) return "host-unsupported";
  return null;
}

/**
 * The controls are shown, disabled, for this reason: see
 * {@link feedbackDraftHold}, and `"published-copy"` for one's own published
 * copy whose resting sandbox the composer wakes.
 */
type FeedbackDraftHold =
  | "computer-unreachable"
  | "served-by-cloud"
  | "published-copy";

/** A held card's controls are disabled, so nothing decides. */
function noDecision(): void {}

export interface LiveDraftActions {
  readonly blockRef: FeedbackDraftBlockRef;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly readOnly: FeedbackDraftReadOnlyReason | null;
  readonly held: FeedbackDraftHold | null;
  readonly isPending: boolean;
  readonly decide: (
    decision: ChatFeedbackDraftDecision,
    includeDiagnostics: boolean,
  ) => void;
}

export function FeedbackDraftView(
  props: FeedbackDraftCardProps & { readonly live: LiveDraftActions | null },
): ReactNode {
  const { draft, live } = props;
  const openScope = useChatOpenStoreScope();
  const storedOpen = useToolOpenStore((state) =>
    state.openIds.has(scopedChatOpenId(openScope, props.id)),
  );
  const setToolOpen = useToolOpenStore((state) => state.setOpen);
  const awaiting = draft.state === "pending" || draft.state === "failed";
  const header = (
    <>
      <MessageSquareText
        aria-hidden
        className="size-3.5 shrink-0 text-muted-foreground"
      />
      <span className="truncate">
        Feedback for Traycer · {feedbackDraftCategoryLabel(draft.category)}
        {draft.toolName === null ? null : ` · ${draft.toolName}`}
      </span>
      {draft.state === "pending" || draft.state === "failed" ? null : (
        <Badge variant="muted">{SETTLED_BADGE[draft.state]}</Badge>
      )}
    </>
  );
  return (
    <SegmentCard
      open={awaiting || storedOpen}
      onOpenChange={(next) => setToolOpen(openScope, props.id, next)}
      header={header}
      headerAction={null}
      collapsedPreview={null}
      body={<FeedbackDraftBody draft={draft} live={live} />}
      footer={null}
      tone={awaiting ? "primary" : "default"}
      headerPosition="normal"
      bodyOverflow="hidden"
      // An awaiting draft stays open: its fields and actions are the point.
      expandable
      headerFindUnitId={props.headerFindUnitId}
      bodyFindUnitId={null}
      className={undefined}
    />
  );
}

function FeedbackDraftBody(props: {
  readonly draft: ToolCallFeedbackDraftStamp;
  readonly live: LiveDraftActions | null;
}): ReactNode {
  const { draft, live } = props;
  const awaiting = draft.state === "pending" || draft.state === "failed";
  return (
    <div className="flex flex-col gap-2 px-2.5 py-2">
      {awaiting ? (
        <p className="text-muted-foreground">
          Drafted a note for the Traycer team. It hasn't been sent; you can
          review it below.
        </p>
      ) : null}
      <dl className="flex flex-col gap-1.5">
        <FeedbackDraftField label="Trying to do" value={draft.goal} />
        <FeedbackDraftField label="What happened" value={draft.observed} />
        {draft.suggestion === null ? null : (
          <FeedbackDraftField label="Suggestion" value={draft.suggestion} />
        )}
      </dl>
      {draft.state === "sent" ? (
        <p className="text-muted-foreground">Sent to the Traycer team.</p>
      ) : null}
      {draft.state === "failed" ? (
        <p className="text-destructive">
          {`Not sent${notSentReason(draft.failureReason)}. You can try again.`}
        </p>
      ) : null}
      {awaiting ? <FeedbackDraftActions draft={draft} live={live} /> : null}
    </div>
  );
}

/** The host's reason, with its own closing period left to the sentence. */
function notSentReason(reason: string | null): string {
  return reason === null ? "" : `: ${reason.replace(/\.$/, "")}`;
}

function FeedbackDraftField(props: {
  readonly label: string;
  readonly value: string;
}): ReactNode {
  return (
    <div className="flex flex-col">
      <dt className="text-ui-xs text-muted-foreground">{props.label}</dt>
      <dd className="break-words whitespace-pre-wrap">{props.value}</dd>
    </div>
  );
}

function FeedbackDraftActions(props: {
  readonly draft: ToolCallFeedbackDraftStamp;
  readonly live: LiveDraftActions | null;
}): ReactNode {
  const { draft, live } = props;
  const chatKind = useTileChatTitleKind();
  const [includeDiagnostics, setIncludeDiagnostics] = useState(
    draft.suggestDiagnostics,
  );
  const checkboxId = useId();
  const sessionReadOnly =
    useContext(ChatStatusReadOnlyContext) ||
    use(PublishedFeedbackDraftContext) === "read-only";
  const readOnly: FeedbackDraftReadOnlyReason | null =
    live === null ? "no-chat" : live.readOnly;
  if (live === null || readOnly !== null) {
    return (
      <p className="text-muted-foreground">
        {sessionReadOnly
          ? "This session is read-only."
          : readOnlyCopy(readOnly ?? "no-chat", chatKind)}
      </p>
    );
  }
  // A held draft keeps its controls in view, disabled, with no spinner.
  const disabled = live.isPending || live.held !== null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start gap-2">
        <Checkbox
          id={checkboxId}
          checked={includeDiagnostics}
          onCheckedChange={(next) => setIncludeDiagnostics(next === true)}
          disabled={disabled}
        />
        <div className="flex min-w-0 flex-col">
          <Label htmlFor={checkboxId}>Include diagnostic data</Label>
          <span className="text-ui-xs text-muted-foreground">
            {draft.suggestDiagnostics
              ? "The agent suggested this. You can untick it."
              : "Logs from this machine and app and host details, as in Report an issue."}{" "}
            <FeedbackDraftPreviewLink
              live={live}
              disabled={live.held !== null}
            />
          </span>
        </div>
      </div>
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={disabled}
          onClick={() => live.decide("send", includeDiagnostics)}
        >
          Send
          {live.isPending ? (
            <AgentSpinningDots
              className="size-3"
              testId={undefined}
              variant={undefined}
            />
          ) : null}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => live.decide("skip", false)}
        >
          Skip
        </Button>
      </div>
      {live.held === "computer-unreachable" ? (
        <p className="text-muted-foreground">
          {readOnlyCopy("source-unavailable", chatKind)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Owns whether the preview is open, so the preview closes with the actions:
 * it opens again only from a View click, never on the actions returning.
 */
function FeedbackDraftPreviewLink(props: {
  readonly live: LiveDraftActions;
  readonly disabled: boolean;
}): ReactNode {
  const [viewing, setViewing] = useState(false);
  return (
    <>
      <Button
        variant="link"
        size="inline-xs"
        disabled={props.disabled}
        onClick={() => setViewing(true)}
      >
        View
      </Button>
      <FeedbackDraftPreviewDialog
        open={viewing}
        onOpenChange={setViewing}
        live={props.live}
      />
    </>
  );
}

function FeedbackDraftPreviewDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (next: boolean) => void;
  readonly live: LiveDraftActions;
}): ReactNode {
  const { open, live } = props;
  const preview = useChatFeedbackDraftPreviewQuery(
    live.client,
    live.blockRef,
    open,
  );
  const data = preview.data?.kind === "preview" ? preview.data : null;
  return (
    <Dialog open={open} onOpenChange={props.onOpenChange}>
      <DialogContent layout="banded">
        <DialogHeader>
          <DialogTitle>Diagnostic data</DialogTitle>
          <DialogDescription>
            What Send attaches when the box is ticked.
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-2 px-5 py-4">
          {preview.isPending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          {!preview.isPending && data === null ? (
            <p className="text-muted-foreground">
              The diagnostic data could not be read.
            </p>
          ) : null}
          {data === null ? null : (
            <div className="flex min-h-0 flex-col gap-2 overflow-auto">
              <dl className="flex flex-col gap-1">
                {data.details.map((detail) => (
                  <FeedbackDraftField
                    key={detail.label}
                    label={detail.label}
                    value={detail.value}
                  />
                ))}
              </dl>
              <pre className="max-h-80 overflow-auto font-mono text-ui-xs whitespace-pre-wrap">
                {data.logTail}
              </pre>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
