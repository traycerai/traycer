/**
 * A new task's first message whose start ended with no chat, on desktop: the
 * window's real opening record and its driver, over main's real drafts, which
 * the message comes back through.
 */
import { expect, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { pendingSandboxRecoveryDraftId } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { composerDoc } from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { PendingSandboxSend } from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  DRAFT,
  EPIC,
  FIRST,
  SEND,
  USER,
  during,
  giveBack,
  onCleanUp,
  openWindow,
  recordedSend,
  startMain,
  until,
  type Main,
  type Window,
} from "./take-returned-draft.fixture";

export const CHAT_ID = pendingSandboxSendChatId(SEND);
const INSTANCE_ID = "opening-tile";
export const TYPED = "and then the tests";
export const TYPED_DRAFT = pendingSandboxRecoveryDraftId(`${SEND}:typed`);
export const ROUND_MS = 10_000;

/** The held send of a confirmed task, as a Start Send left it in its window. */
function heldSend(overrides: Partial<PendingSandboxSend>): PendingSandboxSend {
  return {
    ...recordedSend(composerDoc(FIRST)),
    epicConfirmed: true,
    landingSource: {
      draftId: "source-draft",
      windowId: "w1",
      ownershipEpoch: null,
      clearRevision: 0,
    },
    ...overrides,
  };
}

/**
 * One window whose opening tile draws a held send, with `typed` in its box for
 * the next message.
 */
export async function opened(
  overrides: Partial<PendingSandboxSend>,
  typed: JsonContent | null,
) {
  const m = await startMain(nodeDesktopStateFs);
  const w = await openWindow(m, "w1");
  const openings = await import("@/stores/sandboxes/opening-send-store");
  const delivery = await import("@/lib/sandboxes/opening-send-delivery");
  const ending = await import("@/lib/sandboxes/opening-send-ending");
  const landing = await import("@/stores/home/landing-draft-store");
  const sends = await import("@/lib/persist/landing-sends-port");
  const modal = await import("@/stores/epics/new-conversation-modal-store");
  const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
  const { pane, SPEC_A } =
    await import("@/stores/epics/canvas/__tests__/canvas-test-fixtures");
  const tile = {
    type: "chat-opening" as const,
    id: CHAT_ID,
    instanceId: INSTANCE_ID,
    name: "New chat",
    hostId: "host-1",
  };
  useEpicCanvasStore
    .getState()
    .seedEpic(EPIC, { tabId: "tab-1", name: "Sandbox task" }, []);
  const showTiles = (tiles: ReadonlyArray<typeof tile | typeof SPEC_A>) => {
    useEpicCanvasStore.setState({
      canvasByTabId: {
        "tab-1": {
          root: pane(
            "pane-1",
            tiles.map(({ instanceId }) => instanceId),
          ),
          activePaneId: "pane-1",
          tilesByInstanceId: Object.fromEntries(
            tiles.map((each) => [each.instanceId, each]),
          ),
          sizesByGroupId: {},
        },
      },
    });
  };
  showTiles([SPEC_A, tile]);
  const send = heldSend(overrides);
  w.pending.usePendingSandboxSendStore.getState().add(send);
  const recordOpening = (): void => {
    openings.recordOpeningSend({
      sendId: SEND,
      epicId: EPIC,
      instanceId: INSTANCE_ID,
      content: composerDoc(FIRST),
      settings: PICKED_SETTINGS,
      createdAt: 1_000,
      typed: null,
      selection: null,
    });
    if (typed !== null) openings.holdOpeningText(CHAT_ID, typed);
  };
  recordOpening();
  onCleanUp(delivery.followOpeningSends());
  await m.main.flush();
  // Every state the New bot draft passes through.
  const newBotStates: string[] = [];
  onCleanUp(
    modal.useNewConversationModalStore.subscribe(() => {
      newBotStates.push(JSON.stringify(w.newBot()?.content ?? null));
    }),
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  return {
    m,
    w,
    openings,
    ending,
    landing,
    send,
    recordOpening,
    newBotEverHeld: (text: string) =>
      newBotStates.some((state) => state.includes(text)),
    closeTile: () => showTiles([SPEC_A]),
    /**
     * Main can no longer read its ledger, and tells the window so. The call
     * it returns reads it again, which main announces too.
     */
    loseLedger: (): (() => void) => {
      const unreadable = vi
        .spyOn(m.ledger.fs, "readFile")
        .mockImplementation(() => {
          throw new Error("EIO");
        });
      m.ledger.store.load();
      return () => {
        unreadable.mockRestore();
        m.ledger.store.load();
      };
    },
    /**
     * Counts the installs of the typed text's own draft. A caller that tries
     * without pause never yields, so it is stopped after a few.
     */
    countTypedInstalls: (): { count: number } => {
      const tries = { count: 0 };
      const { installLandingDraft } = landing.useLandingDraftStore.getState();
      landing.useLandingDraftStore.setState({
        installLandingDraft: (input) => {
          if (input.id === TYPED_DRAFT) tries.count += 1;
          if (tries.count > 20) throw new Error("tried over and over");
          return installLandingDraft(input);
        },
      });
      return tries;
    },
    /**
     * The start ends with no chat. Main ends a marked send's record, and the
     * window's next read of the records is without it.
     */
    endSend: () => {
      w.pending.usePendingSandboxSendStore.setState({ sends: {} });
    },
    record: () => openings.readOpeningSend(CHAT_ID),
    /** The tile draws the New bot box, or the record went with its tile. */
    over: () => {
      const record = openings.readOpeningSend(CHAT_ID);
      return record === null || typeof record.ended === "object";
    },
    startPageDraft: (id: string) =>
      w.startPageDrafts().find((draft) => draft.id === id),
    /** The Start page's Send of the returned draft reached its task. */
    deliverSent: () => {
      expect(
        sends.recordDesktopDraftDelivery({
          draftId: DRAFT,
          target: { hostId: "host-1", accountId: USER },
        }),
      ).toBe(true);
    },
    /** The same, heard by main alone: this window's notice is still on its way. */
    deliverSentUnheard: () => {
      m.ledger.hold(w.windowId);
      expect(
        m.ledger.openWindow("w2").landingSends.call({
          kind: "retire-draft",
          draftId: DRAFT,
          clearRevision: 0,
          deleteTarget: { hostId: "host-1", accountId: USER },
          hostDeleted: false,
          hostDelivered: true,
        }).kind,
      ).toBe("draft-retired");
    },
    /** The Start page's Send takes its draft out of this window. */
    consumeSent: () => {
      const store = landing.useLandingDraftStore.getState();
      const row = store.drafts.find((draft) => draft.id === DRAFT);
      if (row === undefined) throw new Error("no draft to send");
      expect(
        store.consumeDraftForHandoff(
          row,
          () => true,
          { draftId: DRAFT, current: () => true, consume: () => true },
          { consumed: false },
        ),
      ).toBe("consumed");
    },
  };
}

/** Lets `ms` pass for the window and main. */
export async function pass(m: Main, ms: number): Promise<void> {
  let steps = ms / 10;
  await until(m, () => steps-- <= 0);
}

/** `reached` holds before `ms` are over. */
export async function within(
  m: Main,
  ms: number,
  reached: () => boolean,
): Promise<void> {
  let steps = ms / 10;
  await until(m, () => reached() || steps-- <= 0);
  expect(reached()).toBe(true);
}

/** Main puts the message into the window's Start page. */
export async function giveMessageBack(m: Main, w: Window): Promise<void> {
  await expect(
    during(m, giveBack(m, w.windowId, composerDoc(FIRST))),
  ).resolves.toBe(true);
}

/** Deletes the returned draft, as its row in Drafts does. */
export async function deleteReturned(o: {
  readonly m: Main;
  readonly landing: typeof import("@/stores/home/landing-draft-store");
}): Promise<void> {
  o.landing.useLandingDraftStore.getState().deleteDraft(DRAFT);
  await during(o.m, o.landing.flushLandingDraftProjection());
  await o.m.ledger.disk.flush();
}
