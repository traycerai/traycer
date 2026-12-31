import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { NO_WORKER_SKILL_CHANGES } from "@/components/chat/worker-skill-changes";
import { ChatSessionMessagesSurface } from "@/components/epic-canvas/renderers/chat-tile";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import type { ThinkingTokensSource } from "@/components/chat/thinking-tokens-source";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * The real `ChatSessionMessagesSurface` under its providers, shared by the
 * `chat-session-messages-surface-*` suites. A suite mocks
 * `use-tab-host-client` itself.
 */

export const EPIC_ID = "epic-fade";
export const CHAT_ID = "chat-fade";
export const HOST_ID = "host-fade";
export const TAB_ID = "tab-fade";
export const INSTANCE_ID = "instance-fade";
const EMPTY_SET: ReadonlySet<string> = new Set();

const IDLE_THINKING_SOURCE: ThinkingTokensSource = {
  getState: () => ({ activeTurn: null, thinkingTokens: null }),
  subscribe: () => () => undefined,
};

const EMPTY_RESTORE: ChatRestoreContextValue = {
  accessRole: "owner",
  activeHostId: HOST_ID,
  activeTurnStatus: null,
  localSnapshotsClearedAt: null,
  restore: null,
  restoreActionPending: false,
  restoreCheckpoint: () => null,
  accumulatedFileChanges: [],
  undeliveredChangeCount: 0,
  accumulatedSetComplete: true,
  revertFileChanges: () => null,
};

function noop(): void {
  return undefined;
}

export function SurfaceHarness(props: {
  readonly queryClient: QueryClient;
  readonly epicHandle: OpenedStoreForTest;
  readonly chatId: string;
  readonly courierSkin: boolean;
  readonly snapshotLoaded: boolean;
  readonly surfaceVisible: boolean;
  readonly messages: ReadonlyArray<ChatMessage>;
  /** What stands between the providers and the surface, as the tile's own frame does. */
  readonly frame: (surface: ReactElement) => ReactElement;
}): ReactElement {
  const subagentDrillIn = useSubagentDrillIn(props.snapshotLoaded);
  return (
    <QueryClientProvider client={props.queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={props.epicHandle}>
          <TabHostContext.Provider value={HOST_ID}>
            <PaneVisibilityContext value={props.surfaceVisible}>
              <CourierSkinContext value={props.courierSkin}>
                {props.frame(
                  <ChatSessionMessagesSurface
                    oldHistory={null}
                    teamChat={false}
                    teammateChat={false}
                    workerSkillChanges={NO_WORKER_SKILL_CHANGES}
                    snapshotLoaded={props.snapshotLoaded}
                    messageInput
                    layoutHandleRef={null}
                    thinkingTokensSource={IDLE_THINKING_SOURCE}
                    connectionStatus="open"
                    fatalClose={null}
                    preSnapshotRetries={null}
                    onRetry={noop}
                    preContent={null}
                    restoreContext={EMPTY_RESTORE}
                    node={{
                      id: props.chatId,
                      instanceId: INSTANCE_ID,
                      name: "Release helper",
                    }}
                    taskTitle="Release helper"
                    epicId={EPIC_ID}
                    viewTabId={TAB_ID}
                    tabHostId={HOST_ID}
                    workspaceRoots={[]}
                    messages={props.messages}
                    activeTurnId={null}
                    transcriptWindow={null}
                    onVisibleOrdinalRangeChange={noop}
                    onFindReadOrdinalChange={noop}
                    baselineEpoch={1}
                    hydrationSequence={0}
                    coldRewrittenMessageIds={EMPTY_SET}
                    backgroundItems={undefined}
                    scrollRequest={null}
                    onEndRequestTaken={noop}
                    onScrollRequestSettled={noop}
                    systemOverlayActive={false}
                    getMessageActions={() => null}
                    nextStepActions={{ canSend: false, onSend: () => false }}
                    planActions={{
                      epicId: EPIC_ID,
                      chatId: props.chatId,
                      canSend: false,
                      pending: false,
                      onImplement: () => false,
                    }}
                    composerOverlayHeight={0}
                    subagentDrillIn={subagentDrillIn}
                  />,
                )}
              </CourierSkinContext>
            </PaneVisibilityContext>
          </TabHostContext.Provider>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
