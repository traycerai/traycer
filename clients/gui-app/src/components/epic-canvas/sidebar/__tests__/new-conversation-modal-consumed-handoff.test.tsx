import { testState } from "./new-conversation-modal-test-mocks";
import { rm } from "node:fs/promises";
import type { ComponentType } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { nodeUndeliveredSendsFs } from "../../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import { putOnlyRequester } from "@/lib/composer/__tests__/file-attachment-fixtures";
import type {
  LandingPlacement,
  LandingPlacementTarget,
} from "@/lib/composer/landing-placement";
import { UndeliveredSendsTestMain } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";

/**
 * The in-Epic new-agent modal on the desktop, over the REAL handoff store
 * and a main process: once the epic's first message was handed off and
 * consumed, its record is a tombstone, and the next message in that epic
 * is still saved and sent.
 */

// The modal's host is reachable: where the chat goes is not this file's
// subject, only whether its first message is saved.
vi.mock("@/lib/composer/landing-placement", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/composer/landing-placement")
  >()),
  resolveLandingPlacement: (
    target: LandingPlacementTarget,
  ): LandingPlacement =>
    target.resolvedHostId === null || target.client === null
      ? { kind: "refused", message: "no host" }
      : { kind: "ready", hostId: target.resolvedHostId, client: target.client },
}));

const USER = "user-1";
const EPIC = "epic-1";
const HANDOFFS = "traycer-gui-app:initial-chat-handoffs";

let main: UndeliveredSendsTestMain | null = null;
let cleanup: () => void = () => {};

beforeEach(() => {
  window.localStorage.clear();
  testState.editorRef = null;
  testState.bodySubmit = null;
  testState.client = putOnlyRequester(testState.putBlob);
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  if (main !== null) {
    await main.close();
    await rm(main.directory, { recursive: true, force: true });
  }
  main = null;
});

const handoffRecord = z.object({ clientActionId: z.string() });

function handoffKey(epicId: string): string {
  return `${HANDOFFS}:records:${encodeURIComponent(`${USER}\x1f${epicId}`)}`;
}

async function openModalWindow(served: UndeliveredSendsTestMain) {
  vi.resetModules();
  vi.doUnmock("@/stores/epics/initial-chat-handoff-store");
  const port = await import("@/lib/persist/undelivered-sends-port");
  port.installDesktopUndeliveredSends(served.bridgeFor("w1"));
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: USER, userName: "one", email: "one@example.com" },
    contextMetadata: { userId: USER, username: "one" },
  });
  const React = await import("react");
  const rtl = await import("@testing-library/react");
  const { QueryClientProvider } = await import("@tanstack/react-query");
  const { createAppQueryClient } = await import("@/lib/query-client");
  const { SurfacePresentationBoundary } =
    await import("@/components/layout/surface-presentation-boundary");
  const { Dialog, DialogContent } = await import("@/components/ui/dialog");
  const { createComposerPickerStore } =
    await import("@/components/chat/composer/picker/composer-picker-store");
  const { NewConversationModalBody } =
    await import("../new-conversation-modal");
  const { NewConversationTransientContext } =
    await import("../new-conversation-transient-context");
  const { useNewConversationModalStore } =
    await import("@/stores/epics/new-conversation-modal-store");
  const handoffs = await import("@/stores/epics/initial-chat-handoff-store");
  const box = await import("@/components/bots/__tests__/bot-box-test-support");
  useNewConversationModalStore.getState().setComposerMode(EPIC, "chat");

  const Modal: ComponentType = () => {
    const [transient] = React.useState(() => ({
      pickerStore: createComposerPickerStore(),
    }));
    const dismissPickerRef = React.useRef<(() => boolean) | null>(null);
    const [queryClient] = React.useState(() => createAppQueryClient());
    return (
      <QueryClientProvider client={queryClient}>
        <SurfacePresentationBoundary visible focused>
          <Dialog open>
            <DialogContent>
              <NewConversationTransientContext.Provider value={transient}>
                <NewConversationModalBody
                  epicId={EPIC}
                  tabId="tab-1"
                  placement={null}
                  parentId={null}
                  hostId={null}
                  dismissPickerRef={dismissPickerRef}
                  onSubmitted={() => undefined}
                />
              </NewConversationTransientContext.Provider>
            </DialogContent>
          </Dialog>
        </SurfacePresentationBoundary>
      </QueryClientProvider>
    );
  };
  cleanup = rtl.cleanup;
  rtl.render(<Modal />);
  await rtl.waitFor(() => {
    expect(testState.editorRef?.current?.isReady()).toBe(true);
  });
  return {
    /** Type a message and press Send, as the person does. */
    send: async (text: string) => {
      box.typeInto(box.editableIn(document.body), text);
      await rtl.act(async () => {
        testState.bodySubmit?.();
        await Promise.resolve();
      });
    },
    /** The epic's record as main holds it: absent, a tombstone or a handoff. */
    storedHandoff: (): string | null => served.read(handoffKey(EPIC)),
    /** The epic's handoff as main holds it; `null` for none or a tombstone. */
    savedHandoff: (): string | null => {
      const raw = served.read(handoffKey(EPIC));
      const record: unknown = raw === null ? null : JSON.parse(raw);
      return record === null
        ? null
        : handoffRecord.parse(record).clientActionId;
    },
    /** A first message in another epic, from another surface. */
    handOffElsewhere: () => {
      expect(
        handoffs.registerFirstMessageHandoff({
          hostId: "host-a",
          userId: USER,
          epicId: "epic-2",
          chatId: "chat-2",
          content: MESSAGE_CONTENT,
          settings: PICKED_SETTINGS,
          worktreeIntent: null,
          placement: null,
          messageId: "message-2",
          clientActionId: "action-2",
          createdAt: 1,
        }),
      ).toBe(true);
    },
    /** The canvas adopts the handoff's chat and lets the handoff go. */
    consume: () => {
      handoffs.useInitialChatHandoffStore
        .getState()
        .consume({ hostId: null, userId: USER, epicId: EPIC });
    },
  };
}

// One window per file: a second module graph keeps the first's mocks.
it("saves and sends the next new agent in an epic whose first message was handed off and consumed, before and after main reclaims its tombstone", async () => {
  main = await UndeliveredSendsTestMain.start(null, nodeUndeliveredSendsFs);
  const modal = await openModalWindow(main);

  await modal.send("first agent");
  const first = modal.savedHandoff();
  expect(first).not.toBeNull();
  modal.consume();
  expect(modal.storedHandoff()).toBe("null");

  // Over the tombstone this window wrote.
  await modal.send("second agent");
  const second = modal.savedHandoff();
  expect(second).not.toBeNull();
  expect(second).not.toBe(first);
  modal.consume();
  // No window holds a list from before the tombstone: the next commit
  // drops it.
  modal.handOffElsewhere();
  expect(modal.storedHandoff()).toBeNull();

  // Where the tombstone this window saw was.
  await modal.send("third agent");
  const third = modal.savedHandoff();
  expect(third).not.toBeNull();
  expect(third).not.toBe(second);
});
