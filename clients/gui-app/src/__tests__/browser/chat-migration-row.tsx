import { createRoot } from "react-dom/client";
import type { EpicStatusTransitionFrame } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { CanvasColumn } from "@/components/epic-canvas/canvas-column";
import { ChatMigrationRow } from "@/components/epic-canvas/chat-migration-row";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import { openLaneRig } from "@/stores/epics/open-epic/test-support/lane-arm-rig";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * THE ROW AT THE TOP OF A TASK that says why some of its chats are read-only,
 * in real Chrome.
 *
 * The real `ChatMigrationRow` over a real task store, driven by the status
 * lane's frames through the lane arm's adapter and replica, in the real
 * `CanvasColumn` above a plain canvas. The host serves Try again, and
 * reporting is available. `window.__chatMigrationRowProbe.show` sends the
 * frame for one of the row's states; `canvasClicks` counts the clicks that
 * landed on the canvas.
 */

type ShownState = "waiting" | "could-not-finish" | "leftovers";

interface ChatMigrationRowProbe {
  readonly ready: true;
  readonly show: (state: ShownState) => Promise<void>;
  readonly setTheme: (mode: "light" | "dark") => void;
  readonly canvasClicks: () => number;
}

declare global {
  interface Window {
    __chatMigrationRowProbe?: ChatMigrationRowProbe;
  }
}

const HOST_ID = "chat-migration-row-host";
const EPOCH = "chat-migration-row-epoch";
const GENERATION = "chat-migration-row-generation";

const rig = openLaneRig({
  unaries: {
    ...absentLaneUnaries(),
    retryChatMigration: () => new Promise(() => undefined),
  },
});
handleHostIds.set(rig.handle, HOST_ID);
recordNegotiatedHostManifest(HOST_ID, {
  "epic.retryChatMigration": { major: 1, minor: 0 },
});
useDesktopDialogStore.setState({ reportIssueAvailable: true });
rig.openLaneSockets();
rig.deliverChatMigrationSnapshot(EPOCH, GENERATION);
rig.deliverStateSnapshot(EPOCH, "cold", 1);

type ResultFrame = Extract<
  EpicStatusTransitionFrame,
  { readonly kind: "chatMigrationResult" }
>;

const STATE_FRAMES: Readonly<
  Record<ShownState, Pick<ResultFrame, "outcome" | "reason" | "counts">>
> = {
  waiting: {
    outcome: "waiting-for-next-open",
    reason: null,
    counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 12 },
  },
  "could-not-finish": {
    outcome: "could-not-finish",
    reason: "storage",
    counts: { labelled: 4, unchecked: 0, setAside: 0, waiting: 0 },
  },
  leftovers: {
    outcome: "done",
    reason: null,
    counts: { labelled: 9, unchecked: 3, setAside: 1, waiting: 0 },
  },
};

let seq = 0;

function show(state: ShownState): Promise<void> {
  seq += 1;
  rig.deliverStatusTransition({
    kind: "chatMigrationResult",
    authorityEpoch: EPOCH,
    generation: GENERATION,
    seq,
    runId: seq,
    quiet: false,
    kindlessAreUpdating: false,
    chatCreateReadiness: "ready",
    uncheckedChatIds: [],
    setAsideChatIds: [],
    hasBinaryPayload: false,
    ...STATE_FRAMES[state],
  });
  return rig.handle.flush();
}

let canvasClicks = 0;
document.addEventListener(
  "click",
  (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest('[data-testid="canvas-stand-in"]') !== null) {
      canvasClicks += 1;
    }
  },
  { capture: true },
);

const container = document.getElementById("root");
if (container === null) throw new Error("no #root");
createRoot(container).render(
  <EpicSessionContext value={rig.handle}>
    <div className="flex h-safe-dvh w-full flex-col bg-background text-foreground">
      <CanvasColumn
        top={<ChatMigrationRow />}
        canvas={
          <div
            data-testid="canvas-stand-in"
            className="canvas-token-scope h-full w-full bg-canvas"
          />
        }
      />
    </div>
  </EpicSessionContext>,
);

window.__chatMigrationRowProbe = {
  ready: true,
  show,
  setTheme: (mode) => {
    useSettingsStore.getState().setTheme(mode);
  },
  canvasClicks: () => canvasClicks,
};
