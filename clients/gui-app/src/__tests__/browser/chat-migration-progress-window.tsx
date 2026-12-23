import { createRoot } from "react-dom/client";
import type { EpicStatusTransitionFrame } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { CanvasColumn } from "@/components/epic-canvas/canvas-column";
import { ChatMigrationProgressWindow } from "@/components/epic-canvas/chat-migration-progress-window";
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

/**
 * THE PROGRESS WINDOW AND THE ROW while a task's older chats are updated, in
 * real Chrome.
 *
 * The real `ChatMigrationProgressWindow` and `ChatMigrationRow` over a real
 * task store, driven by the status lane's frames through the lane arm's
 * adapter and replica, in the real `CanvasColumn` above a plain canvas, with a
 * message box beside it for the focus case. `window.__chatMigrationWindowProbe`
 * sends the frames of a run: `start` (a run under way, `updating`),
 * `progress` (the same run again, with the count of chats updated so far) and
 * `finish` (the run ends, with two chats it could not check); `canvasClicks`
 * counts the clicks that landed on the canvas.
 *
 * NOT RUN where it was written: the spec beside it,
 * `browser-tests/chat-migration-progress-window.spec.ts`, needs a browser.
 */

interface ChatMigrationWindowProbe {
  readonly ready: true;
  readonly start: (runId: number) => Promise<void>;
  readonly progress: (
    runId: number,
    done: number,
    total: number,
  ) => Promise<void>;
  readonly finish: (runId: number) => Promise<void>;
  readonly setTheme: (mode: "light" | "dark") => void;
  readonly canvasClicks: () => number;
}

declare global {
  interface Window {
    __chatMigrationWindowProbe?: ChatMigrationWindowProbe;
  }
}

const HOST_ID = "chat-migration-window-host";
const EPOCH = "chat-migration-window-epoch";
const GENERATION = "chat-migration-window-generation";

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

let seq = 0;

function deliver(
  runId: number,
  outcome: ResultFrame["outcome"],
  counts: ResultFrame["counts"],
  progress: ResultFrame["progress"],
): Promise<void> {
  seq += 1;
  rig.deliverStatusTransition({
    kind: "chatMigrationResult",
    authorityEpoch: EPOCH,
    generation: GENERATION,
    seq,
    runId,
    quiet: false,
    outcome,
    reason: null,
    kindlessAreUpdating: outcome === "updating",
    chatCreateReadiness: "ready",
    uncheckedChatIds: [],
    setAsideChatIds: [],
    hasBinaryPayload: false,
    counts,
    progress,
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
    <ChatMigrationProgressWindow />
    <div className="flex h-safe-dvh w-full flex-col bg-background text-foreground">
      <CanvasColumn
        top={<ChatMigrationRow />}
        canvas={
          <div
            data-testid="canvas-stand-in"
            className="canvas-token-scope flex h-full w-full items-end bg-canvas p-4"
          >
            <textarea
              data-testid="message-box"
              aria-label="Message"
              className="w-full border"
            />
          </div>
        }
      />
    </div>
  </EpicSessionContext>,
);

window.__chatMigrationWindowProbe = {
  ready: true,
  start: (runId) =>
    deliver(
      runId,
      "updating",
      {
        labelled: 0,
        unchecked: 0,
        setAside: 0,
        waiting: 0,
      },
      null,
    ),
  progress: (runId, done, total) =>
    deliver(
      runId,
      "updating",
      { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
      { done, total },
    ),
  finish: (runId) =>
    deliver(
      runId,
      "done",
      {
        labelled: 9,
        unchecked: 2,
        setAside: 0,
        waiting: 0,
      },
      null,
    ),
  setTheme: (mode) => {
    useSettingsStore.getState().setTheme(mode);
  },
  canvasClicks: () => canvasClicks,
};
