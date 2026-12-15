import type { ReactNode } from "react";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useMobileEpicTiles } from "@/components/epic-canvas/mobile/use-mobile-epic-tiles";
import { useMobileTileReading } from "@/components/epic-canvas/mobile/use-mobile-tile-level2-form";
import { CourierWorkingLine } from "@/components/courier/courier-working-line";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import {
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
} from "@/lib/mobile-app";
import { useCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  setWorkingAgentsOpen,
  useWorkingAgentsOpen,
} from "@/stores/task-bots/working-agents-open-store";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import { mountFixturePage } from "./chat-tree-fixture-session";
import {
  AGENT_ID,
  BOT_ID,
  EPIC_ID,
  HOST_ID,
  messengerFactory,
  queryClient,
  runnerHost,
  seedWorkingLine,
  SESSION,
} from "./courier-working-line-seed";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * A PRESS ON AN AGENT IN A BOT'S "WORKING WITH N AGENTS" LIST, in real Chrome.
 *
 * The real `CourierWorkingLine` over a task whose canvas holds the bot's chat
 * in a bots pane, its list open with one agent. A press on the agent's name
 * opens the agent's chat as its tab in the side pane and leaves the bot's view
 * alone. Under the line the page draws what a person would see change: each
 * pane's role and tabs (the front one marked) and the bot's view. With
 * `?phone=1` it also draws the phone's front tab. With `?landscape=1` the page
 * is the installed phone app on its side, where two tiles fit: the line sits in
 * the bot's tile body, as it does there, and the page draws both slots;
 * `&shown=1` starts with the agent already in the second slot.
 */
seedWorkingLine("Running the integration suite");
setWorkingAgentsOpen(EPIC_ID, BOT_ID, true);

const QUERY = new URLSearchParams(window.location.search);
const PHONE = QUERY.get("phone") === "1";
const LANDSCAPE = QUERY.get("landscape") === "1";
const SHOWN = QUERY.get("shown") === "1";

if (LANDSCAPE) {
  setMobileApp(true);
  setMobileAppPlatform("ios");
  setPhoneLayoutOnly(true);
  useSideTabStripStore.getState().setCollapsed(true);
}

const TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
const BOT_TILE = {
  id: BOT_ID,
  instanceId: "working-line-bot-tile",
  type: "chat",
  name: "Release helper",
  hostId: HOST_ID,
} as const;
useEpicCanvasStore.getState().openBotsPaneTileInTab(TAB_ID, BOT_TILE);
if (LANDSCAPE) {
  const tabRef = { kind: "epic" as const, id: TAB_ID };
  useTabsStore.setState({
    items: [{ kind: "tab", id: "working-line-item", ref: tabRef }],
    activeItemId: "working-line-item",
    stripOrder: [tabRef],
  });
}
if (SHOWN) {
  const agentTile = {
    id: AGENT_ID,
    instanceId: "working-line-agent-tile",
    type: "chat",
    name: "Integration tests",
    hostId: HOST_ID,
  } as const;
  useEpicCanvasStore.getState().openSidePaneTileInTab(TAB_ID, agentTile);
  const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
  const botsPane =
    canvas?.root === null || canvas === undefined
      ? undefined
      : collectPanes(canvas.root).find((pane) => pane.role === "bots");
  if (canvas !== undefined && botsPane !== undefined) {
    useEpicCanvasStore.setState((state) => ({
      canvasByTabId: {
        ...state.canvasByTabId,
        [TAB_ID]: { ...canvas, activePaneId: botsPane.id },
      },
    }));
  }
  useEpicCanvasStore.getState().setMobileSecondaryTile(TAB_ID, {
    instanceId: agentTile.instanceId,
    transient: false,
  });
}

interface PaneReading {
  readonly role: string;
  readonly tabs: ReadonlyArray<{
    readonly chatId: string;
    readonly name: string;
    readonly front: boolean;
  }>;
}

declare global {
  interface Window {
    __workingLineOpenProbe?: {
      readonly panes: () => ReadonlyArray<PaneReading>;
    };
  }
}

function readPanes(): ReadonlyArray<PaneReading> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
  if (canvas === undefined || canvas.root === null) return [];
  return collectPanes(canvas.root).map((pane) => ({
    role: pane.role ?? "none",
    tabs: pane.tabInstanceIds.flatMap((instanceId) => {
      const ref = canvas.tilesByInstanceId[instanceId];
      return ref === undefined || ref.type !== "chat"
        ? []
        : [
            {
              chatId: ref.id,
              name: ref.name,
              front: pane.activeTabId === instanceId,
            },
          ];
    }),
  }));
}
window.__workingLineOpenProbe = { panes: readPanes };

/** The canvas as plain text: each pane's role and tabs, the front one starred. */
function CanvasReadout(): ReactNode {
  const canvas = useEpicCanvasStore((state) => state.canvasByTabId[TAB_ID]);
  const panes = canvas === undefined ? [] : readPanes();
  return (
    <div data-testid="canvas-readout" className="mt-4 space-y-1 text-sm">
      {panes.map((pane) => (
        <div key={pane.role} data-testid="pane" data-role={pane.role}>
          <strong>{pane.role}</strong>:{" "}
          {pane.tabs.map((tab) => (
            <span
              key={tab.chatId}
              data-testid="pane-tab"
              data-chat-id={tab.chatId}
              data-front={tab.front}
              className="mr-2"
            >
              {tab.front ? `[${tab.name}]` : tab.name}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

function BotView(): ReactNode {
  const detailed = useCourierDetailedView(BOT_ID);
  const open = useWorkingAgentsOpen(EPIC_ID, BOT_ID);
  return (
    <div className="mt-2 text-sm">
      <div data-testid="bot-view">
        {detailed ? "Detailed view" : "Bots view"}
      </div>
      <div data-testid="list-state">{open ? "list open" : "list closed"}</div>
    </div>
  );
}

/** The two slots of the phone on its side, each by the chat it shows. */
function Slots(): ReactNode {
  const { primary, secondary } = useMobileTileReading(TAB_ID);
  const name = (tile: typeof primary): string =>
    tile !== null && tile.ref.type === "chat" ? tile.ref.name : "empty";
  return (
    <div data-testid="slots" className="mt-2 text-sm">
      <div data-testid="slot-first">First: {name(primary)}</div>
      <div data-testid="slot-second">Second: {name(secondary)}</div>
    </div>
  );
}

function PhoneFront(): ReactNode {
  const { tiles, currentInstanceId } = useMobileEpicTiles(TAB_ID);
  const front = tiles.find((tile) => tile.instanceId === currentInstanceId);
  return (
    <div data-testid="phone-front" className="mt-2 text-sm">
      {front !== undefined && front.ref.type === "chat"
        ? `Front tab: ${front.ref.name}`
        : "Front tab: none"}
    </div>
  );
}

export function WorkingLineOpenFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <TabHostContext value={HOST_ID}>
          <div className="flex h-safe-dvh w-full flex-col justify-end bg-background p-4 text-foreground">
            {/* A tile's body names the OTHER slot, as the bot's tile does. */}
            <MobileTileOpenTargetContext
              value={LANDSCAPE ? { tabId: TAB_ID, slot: "secondary" } : null}
            >
              <CourierWorkingLine
                epicId={EPIC_ID}
                chatId={BOT_ID}
                self={{
                  id: BOT_ID,
                  title: "Bot",
                  activity: "turn",
                  hostId: HOST_ID,
                }}
                working
                stepShown
                stopTargets={[
                  {
                    id: AGENT_ID,
                    title: "Integration tests",
                    activity: "turn",
                    hostId: HOST_ID,
                  },
                ]}
                workers={{
                  working: [
                    {
                      id: AGENT_ID,
                      title: "Integration tests",
                      hostId: HOST_ID,
                      updatedAt: 1,
                      harnessId: null,
                      pendingMove: false,
                      activity: "working",
                      failed: false,
                    },
                  ],
                  failed: [],
                }}
              />
            </MobileTileOpenTargetContext>
            <CanvasReadout />
            <BotView />
            {PHONE ? <PhoneFront /> : null}
            {LANDSCAPE ? <Slots /> : null}
          </div>
        </TabHostContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <WorkingLineOpenFixture />);
