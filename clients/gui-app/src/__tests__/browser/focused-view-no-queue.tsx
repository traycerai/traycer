import { useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { LazyMotion, domAnimation } from "motion/react";
import type { InterviewQuestion } from "@traycer/protocol/persistence/epic/schemas";
import type {
  OpenChatQueuedItem,
  OpenChatQueueState,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { splitWaitingPersonSends } from "@/components/chat/chat-queue-utils";
import { ChatLowerDock } from "@/components/chat/chat-lower-dock";
import { ChatDockCompactStripProvider } from "@/components/chat/chat-dock-compact-strip";
import { ChatDiffTargetContext } from "@/components/chat/chat-diff-target";
import { CourierQuestionCard } from "@/components/courier/courier-pending-cards";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ComposerSlotShell } from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import { useChatDockChrome } from "@/components/epic-canvas/renderers/use-chat-dock-chrome";
import { ComposerShell } from "@/components/home/composer/composer-shell";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import {
  SAMPLE_CHAT_ID,
  SAMPLE_EPIC_ID,
  SAMPLE_HOST_ID,
  SAMPLE_NO_PENDING_STOPS,
  SAMPLE_RESTORE,
  SAMPLE_VIEW_TAB_ID,
  sampleNoop,
  sampleNoopAction,
} from "@/components/sample-workspace/sample-workspace-scene";
import { TooltipProvider } from "@/components/ui/tooltip";
import { lowerSurfaceFrame } from "@/lib/chat/chat-lower-scroll-budget";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * A BOT'S FOCUSED CHAT WITH AN OPEN QUESTION, in real Chrome: shell output
 * waiting on the question draws no Message queue block above the card, and
 * people's waiting messages are listed there, in a list that scrolls.
 *
 * The queue goes through the real `splitWaitingPersonSends` into the real
 * `ChatLowerDock` (with `useChatDockChrome` and `lowerSurfaceFrame`), over a
 * real `CourierQuestionCard` and composer shell under the Courier skin.
 * `?view=detailed` keeps the whole queue, as the Detailed view does, and
 * `?paused=1` holds the queue paused. `?people=<n>` queues n long messages, every
 * second one a teammate's, among the shell output. `browser-tests/focused-view-no-queue
 * .spec.ts` drives it.
 */
const params = new URLSearchParams(window.location.search);
const FOCUSED = params.get("view") !== "detailed";
const PAUSED = params.get("paused") === "1";
const PEOPLE = Number(params.get("people") ?? "0");

const VIEWER_ID = "viewer";
const TEAMMATE_ID = "teammate";
const resolveMember = (userId: string) =>
  userId === TEAMMATE_ID
    ? { userId, displayName: "Priya Shah", avatarUrl: null }
    : null;
useAuthStore.setState({
  status: "signed-in",
  profile: { userId: VIEWER_ID, userName: "Sam", email: "sam@example.com" },
  contextMetadata: { userId: VIEWER_ID, username: "Sam" },
});

function personMessage(index: number): OpenChatQueuedItem {
  return {
    kind: "prompt",
    queueItemId: `queue-person-${String(index)}`,
    messageId: `message-person-${String(index)}`,
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: `Message ${String(index)}: when you get to the checkout test, please also look at why the retry banner stays on the page after the payment goes through, because two customers wrote in about it this week.`,
              },
            ],
          },
        ],
      },
      browserAnnotations: [],
    },
    sender: {
      type: "user",
      userId: index % 2 === 0 ? TEAMMATE_ID : VIEWER_ID,
    },
    settings: {
      ultracode: false,
      harnessId: "claude",
      model: "claude-sonnet-4-5",
      permissionMode: "supervised",
      reasoningEffort: null,
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
    },
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 10 + index,
    updatedAt: 10 + index,
  };
}

function shellOutput(
  id: string,
  createdAt: number,
  status: "pending" | "paused",
): OpenChatQueuedItem {
  return {
    kind: "managed-command",
    queueItemId: `queue-${id}`,
    commandId: `command-${id}`,
    hostId: null,
    description: "bun test",
    monitoring: true,
    delivery: "same_turn",
    targetTurnId: "turn-1",
    status,
    createdAt,
    updatedAt: createdAt,
  };
}

const PAUSED_ITEMS: ReadonlyArray<OpenChatQueuedItem> = [
  shellOutput("shell-a", 1, "paused"),
];
const WAITING_ITEMS: ReadonlyArray<OpenChatQueuedItem> = [
  shellOutput("shell-a", 1, "pending"),
  shellOutput("shell-b", 2, "pending"),
  ...Array.from({ length: PEOPLE }, (_, index) => personMessage(index + 1)),
];

const QUESTION: InterviewQuestion = {
  questionId: "question-1",
  question: "Which of these should the bot work on first?",
  header: "Next job",
  allowsCustomAnswer: true,
  multiSelect: false,
  options: [
    {
      label: "The flaky test",
      preview: null,
      description: "Find why the checkout test fails one run in ten.",
    },
    {
      label: "The slow build",
      preview: null,
      description: "Cut the cold build time on the CI machines.",
    },
  ],
};

declare global {
  interface Window {
    __probeReady?: boolean;
  }
}
useSettingsStore.getState().setTheme("dark");

export function FocusedViewNoQueueFixture(): ReactElement {
  const [pickerStore] = useState(() => createComposerPickerStore());
  const [queue] = useState<OpenChatQueueState>(
    PAUSED
      ? { status: "paused", pausedReason: "stopped", items: [...PAUSED_ITEMS] }
      : { status: "running", items: [...WAITING_ITEMS] },
  );
  const restore = { ...SAMPLE_RESTORE, accumulatedFileChanges: [] };
  const split = splitWaitingPersonSends(queue, FOCUSED);
  const chrome = useChatDockChrome({
    snapshotLoaded: true,
    epicId: SAMPLE_EPIC_ID,
    chatId: SAMPLE_CHAT_ID,
    restore,
    selfAgent: null,
    activeAgents: [],
    activeAgentsVisible: false,
    backgroundVisible: false,
    backgroundItems: [],
    runningManagedCommands: [],
    heldManagedCommands: [],
    backgroundFailureToken: null,
    portForwardCount: 0,
    sandboxes: [],
    queue: split.panel,
    todo: null,
    codexGoal: null,
  });
  const frame = lowerSurfaceFrame({
    goalHasContent: false,
    folded: chrome.folded,
    openSection: chrome.openSection,
    todoHasContent: false,
    filesChangedHasContent: chrome.hotspots.filesChanged.hasContent,
    activeAgentsHasContent: false,
    backgroundHasContent: false,
    sandboxesHasContent: false,
    queueItemCount: split.panel.items.length,
    queueFolded: chrome.queueRegion.folded,
  });
  return (
    <CourierSkinContext value={FOCUSED}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas text-foreground">
        <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col justify-end gap-2 p-4 text-ui">
          <p className="max-w-prose self-start rounded-lg border border-border/60 px-3 py-2">
            The tests ran. Two jobs are left and I can only do one at a time, so
            I need to know which matters more.
          </p>
        </div>
        <TabHostContext.Provider value={SAMPLE_HOST_ID}>
          <ChatDiffTargetContext.Provider value={null}>
            <ChatDockCompactStripProvider value={chrome.strip}>
              <ChatLowerDock
                snapshotLoaded
                epicId={SAMPLE_EPIC_ID}
                chatId={SAMPLE_CHAT_ID}
                viewTabId={SAMPLE_VIEW_TAB_ID}
                selfAgent={null}
                activeAgents={[]}
                todo={null}
                codexGoal={null}
                restore={restore}
                queue={split.panel}
                folded={chrome.folded}
                dockOrder={chrome.dockOrder}
                hotspots={chrome.hotspots}
                queueRegion={chrome.queueRegion}
                backgroundItems={[]}
                runningManagedCommandCount={0}
                heldManagedCommandCount={0}
                portForwardCount={0}
                sandboxes={[]}
                sandboxRow={() => null}
                backgroundStopPendingTaskIds={SAMPLE_NO_PENDING_STOPS}
                backgroundStopAllPending={false}
                backgroundSessionStopPending={false}
                activeTurnStatus="running"
                canAct
                readOnly={false}
                editingQueueItemId={null}
                topSpacing="normal"
                scrollRegionMaxHeightClass="max-h-[min(24dvh,12rem)]"
                onQueueEdit={sampleNoop}
                onQueueCancel={sampleNoop}
                onQueueAbortSteer={sampleNoop}
                onQueueReorder={sampleNoop}
                onQueueLegacyResume={null}
                onQueueSteerNow={sampleNoop}
                onBackgroundItemClick={sampleNoop}
                onBackgroundItemStop={sampleNoopAction}
                onBackgroundItemsStopAll={sampleNoopAction}
                onBackgroundSessionStop={sampleNoopAction}
              />
              <div className="shrink-0">
                <ComposerSlotShell
                  topSpacing={frame.topSpacing}
                  bottomSpacing="normal"
                >
                  <div className="relative mx-auto flex w-full max-w-2xl flex-col gap-3">
                    <CourierQuestionCard
                      blockId="block-1"
                      navigationHighlighted={false}
                      highlightGeneration={0}
                      question={QUESTION}
                      isBusy={false}
                      onAnswer={sampleNoop}
                      onSkip={sampleNoop}
                      onSomethingElse={sampleNoop}
                    />
                    <ComposerShell
                      expansion={null}
                      pickerStore={pickerStore}
                      onDragOver={sampleNoop}
                      onDragEnter={sampleNoop}
                      onDragLeave={sampleNoop}
                      onDrop={sampleNoop}
                      dragOverlayVariant={null}
                      utilityRail={null}
                      attachmentsStrip={null}
                      editor={
                        <textarea
                          data-probe-composer
                          aria-label="Message"
                          rows={2}
                          readOnly
                          placeholder="Answer the question or type a message"
                          className="w-full resize-none bg-transparent pb-5 text-ui outline-none"
                        />
                      }
                      toolbar={null}
                    />
                  </div>
                </ComposerSlotShell>
              </div>
            </ChatDockCompactStripProvider>
          </ChatDiffTargetContext.Provider>
        </TabHostContext.Provider>
      </div>
    </CourierSkinContext>
  );
}

const container = document.querySelector("#root");
if (container === null) throw new Error("probe root missing");
createRoot(container).render(
  <LazyMotion features={domAnimation}>
    <TooltipProvider>
      <QueryClientProvider client={createPageQueryClient()}>
        <PersonMembersContext value={resolveMember}>
          <FocusedViewNoQueueFixture />
        </PersonMembersContext>
      </QueryClientProvider>
    </TooltipProvider>
  </LazyMotion>,
);
window.__probeReady = true;
