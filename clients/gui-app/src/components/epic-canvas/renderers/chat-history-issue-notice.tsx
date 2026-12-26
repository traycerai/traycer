import { use, type ReactNode } from "react";
import { useStore } from "zustand";
import {
  chatHistoryUnavailableReportContext,
  PublishedCloudChatHistoryContext,
  useChatHistoryHostId,
  useResolvedChatHistoryFact,
  type PublishedCloudChatHistoryInfo,
} from "@/components/courier/chat-history-fact";
import { useUnderChatCorner } from "@/components/epic-canvas/assistant/chat-corner";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useSoftwareKeyboardOpen } from "@/hooks/ui/use-software-keyboard-open";
import { ChatTitleKindContext } from "@/lib/bots-in-tasks/chat-title-kind-context";
import { useHostRunsOlderTraycer } from "@/lib/bots-in-tasks/older-computer";
import { chatNoun } from "@/lib/display-title";
import { hostNameFromLabel, UNNAMED_HOST_LABEL } from "@/lib/host/host-name";
import { cn } from "@/lib/utils";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";

const NOTICE_ROW =
  "flex w-full flex-wrap items-center gap-x-3 gap-y-1 border-b border-warning/30 bg-warning/10 px-4 py-2 text-ui-sm";

function resolvePendingHistoryRetry(input: {
  readonly isLiveSession: boolean;
  readonly hasLiveHistory: boolean;
  readonly connectionOpen: boolean;
  readonly retryHistoryBackfill: () => void;
  readonly retryLiveSession: () => void;
  readonly cloudChat: PublishedCloudChatHistoryInfo | null;
}): (() => void) | undefined {
  if (input.isLiveSession) {
    return input.hasLiveHistory && input.connectionOpen
      ? input.retryHistoryBackfill
      : input.retryLiveSession;
  }
  return input.cloudChat?.restartRead;
}

function resolveOlderHostComputerLabel(
  hostId: string | null,
  entryLabel: string | null,
): string {
  const rawName =
    hostId === null || hostId.length === 0
      ? null
      : hostNameFromLabel(entryLabel, hostId);
  return rawName === null || rawName === UNNAMED_HOST_LABEL
    ? "its computer"
    : rawName;
}

function renderPendingHistoryNotice(input: {
  readonly noun: string;
  readonly keyboardUp: boolean;
  readonly isOlderLiveHost: boolean;
  readonly computerLabel: string;
  readonly onRetry: (() => void) | undefined;
  readonly retryPending: boolean;
  readonly underCorner: boolean;
}): ReactNode {
  if (input.isOlderLiveHost) {
    return (
      <div
        role="status"
        data-testid="chat-history-issue-notice"
        data-state="older-host"
        hidden={input.keyboardUp}
        data-mobile-shell-touch-scope=""
        className={cn(NOTICE_ROW, input.underCorner && "pr-12")}
      >
        <span className="min-w-0 flex-1 text-warning-foreground">
          {`Couldn't confirm this ${input.noun}'s earlier history because ${input.computerLabel} runs an older Traycer. Update Traycer there.`}
        </span>
      </div>
    );
  }
  const hasAction = input.onRetry !== undefined;
  return (
    <div
      role="status"
      data-testid="chat-history-issue-notice"
      data-state="pending"
      hidden={input.keyboardUp}
      data-mobile-shell-touch-scope=""
      className={cn(NOTICE_ROW, input.underCorner && "pr-12")}
    >
      <span
        className={cn(
          "min-w-0 flex-1 text-warning-foreground",
          hasAction && "max-md:basis-full",
        )}
      >
        {`Couldn't confirm this ${input.noun}'s earlier history yet.`}
      </span>
      {input.onRetry === undefined ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={input.retryPending}
          onClick={input.onRetry}
          data-testid="chat-history-retry"
        >
          Try again
          {input.retryPending ? (
            <AgentSpinningDots
              className="shrink-0"
              testId={undefined}
              variant={undefined}
            />
          ) : null}
        </Button>
      )}
    </div>
  );
}

function VisibleChatHistoryIssueNotice(props: {
  readonly chatId: string;
  readonly handle: ChatSessionStoreHandle;
  readonly isLiveSession: boolean;
  readonly visibleState: "pending" | "unavailable";
}): ReactNode {
  const hostId = useChatHistoryHostId(props.chatId);
  const hostEntry = useHostDirectoryEntry(hostId);
  const hostRunsOlder = useHostRunsOlderTraycer(hostId ?? "");
  const chatKind = use(ChatTitleKindContext);
  const cloudContext = use(PublishedCloudChatHistoryContext);
  const keyboardUp = useSoftwareKeyboardOpen();
  const underCorner = useUnderChatCorner();
  const liveHistory = useStore(props.handle.store, (s) => s.history);
  const historyFactProtocolSupported = useStore(
    props.handle.store,
    (s) => s.historyFactProtocolSupported,
  );
  const connectionStatus = useStore(
    props.handle.store,
    (s) => s.connectionStatus,
  );
  const retryingFromRevision = useStore(
    props.handle.store,
    (s) => s.retryingHistoryFromRevision,
  );
  const retryHistoryBackfill = useStore(
    props.handle.store,
    (s) => s.retryHistoryBackfill,
  );
  const retryKeepingTranscript = useStore(
    props.handle.store,
    (s) => s.retryKeepingTranscript,
  );

  const noun = chatNoun(chatKind);
  if (props.visibleState === "pending") {
    const matchingCloud =
      cloudContext !== null && cloudContext.chatId === props.chatId
        ? cloudContext
        : null;
    const isOlderLiveHost =
      props.isLiveSession &&
      (hostRunsOlder || historyFactProtocolSupported === false);
    const onRetry = isOlderLiveHost
      ? undefined
      : resolvePendingHistoryRetry({
          isLiveSession: props.isLiveSession,
          hasLiveHistory: liveHistory !== null,
          connectionOpen: connectionStatus === "open",
          retryHistoryBackfill,
          retryLiveSession: () => {
            void retryKeepingTranscript();
          },
          cloudChat: matchingCloud,
        });
    return renderPendingHistoryNotice({
      noun,
      keyboardUp,
      isOlderLiveHost,
      computerLabel: resolveOlderHostComputerLabel(
        hostId,
        hostEntry?.label ?? null,
      ),
      onRetry,
      retryPending: props.isLiveSession && retryingFromRevision !== null,
      underCorner,
    });
  }

  return (
    <div
      role="status"
      data-testid="chat-history-issue-notice"
      data-state="unavailable"
      hidden={keyboardUp}
      data-mobile-shell-touch-scope=""
      className={cn(NOTICE_ROW, underCorner && "pr-12")}
    >
      <span className="min-w-0 flex-1 text-warning-foreground max-md:basis-full">
        {`Couldn't verify this ${noun}'s earlier history. Its messages stay readable here, and it can't be forked or cloned.`}
      </span>
      <ReportIssueAction
        context={chatHistoryUnavailableReportContext(chatKind)}
        presentation="text"
        variant="outline"
        className="shrink-0"
      />
    </div>
  );
}

export function ChatHistoryIssueNotice(props: {
  readonly chatId: string;
  readonly handle: ChatSessionStoreHandle;
  readonly isLiveSession: boolean;
  readonly opening: boolean;
}): ReactNode {
  const history = useResolvedChatHistoryFact(props.chatId);
  const snapshotLoaded = useStore(props.handle.store, (s) => s.snapshotLoaded);
  const visibleState =
    snapshotLoaded && !props.opening && history !== null ? history.state : null;
  if (visibleState !== "pending" && visibleState !== "unavailable") {
    return null;
  }
  return (
    <VisibleChatHistoryIssueNotice
      chatId={props.chatId}
      handle={props.handle}
      isLiveSession={props.isLiveSession}
      visibleState={visibleState}
    />
  );
}
