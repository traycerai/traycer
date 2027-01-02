import type { ReactNode } from "react";
import { render, waitFor } from "@testing-library/react";
import { beforeEach, expect, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import { STUB_ANNOTATION_ELEMENT } from "@/lib/browser-view/annotation/__tests__/browser-annotation-fixtures";
import type { OpeningChatDraft } from "@/lib/composer/opening-chat-draft";
import {
  address,
  draftStore,
  installChatTileStartupHandoffHooks,
  queryClient,
  TILE,
  TooltipProvider,
} from "./chat-tile-startup-handoff-test-support";
import { QueryClientProvider } from "@tanstack/react-query";

/**
 * An unsent chat's message box (`OpeningChatDraft.unsent`): a new task's box
 * before its create is answered. It starts from the text it was given, hands
 * each edit to its owner instead of saving a draft, counts what is typed as a
 * message though no stored row says so, and draws the toolbar as it is. Setup:
 * `chat-tile-startup-handoff-test-support.tsx`.
 */
installChatTileStartupHandoffHooks();

// On a phone the first message's running turn shows Queue instead of Stop
// while the box holds something to send, which is how the gate shows.
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => true,
}));

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

export function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

export function storedAnnotation(): BrowserAnnotationRecord {
  const source = {
    kind: "browser",
    tabId: "t-1",
    sessionId: "s-1",
    origin: "https://example.com",
    pageUrl: "https://example.com/",
    pageTitle: "Example Domain",
  } as const;
  return {
    kind: "browser-annotation",
    annotationId: "ann-stored",
    tabId: source.tabId,
    sessionId: source.sessionId,
    origin: source.origin,
    pageUrl: source.pageUrl,
    pageTitle: source.pageTitle,
    source,
    capturedAt: 1_700_000_000_000,
    comment: "annotate",
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [STUB_ANNOTATION_ELEMENT],
    imageFileName: "browser-annotation-ann-stored.png",
    imageHash: "hash-ann-stored",
    droppedElementCount: 0,
  };
}

export function unsentDraft(
  start: JsonContent | null,
  hold: (content: JsonContent) => void,
  onConfirmation: OpeningChatDraft["onConfirmation"],
): OpeningChatDraft {
  return {
    mayEdit: () => true,
    onConfirmation,
    unsent: {
      start,
      startSelection: null,
      hold,
      holdSelection: () => undefined,
      placeholder: null,
      sendOnly: false,
    },
  };
}

export const onStopTurn = vi.fn<() => void>();

beforeEach(() => {
  onStopTurn.mockClear();
});

/** The new task's box before its chat draws its own, as the opening record mounts it. */
export async function openingBox(
  openingDraft: OpeningChatDraft | undefined,
): Promise<ReactNode> {
  const { OpeningChatComposerOwner } = await import("../opening-chat-composer");
  const { ThemeProvider } = await import("@/providers/theme-provider");
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider delayDuration={0}>
          <OpeningChatComposerOwner
            returning={false}
            tile={TILE}
            topJoin={null}
            hostId="host-1"
            preLive={{
              isActive: true,
              settingsSeed: SETTINGS,
              workspaceControls: null,
              onSubmitMessage: null,
              topSpacing: "normal",
              sendDisabled: false,
              sendDisabledHint: null,
              sendDisabledNotice: "toast",
              activeTurnStatus: "running",
              stopDisabled: false,
              onStopTurn,
              openingDraft,
            }}
            routeMatches
            presented
            liveReadOnly={false}
            composing={false}
          >
            {null}
          </OpeningChatComposerOwner>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

export async function mountUnsent(
  start: JsonContent | null,
  hold: (content: JsonContent) => void,
) {
  return render(await openingBox(unsentDraft(start, hold, undefined)));
}

/**
 * The box with its confirmation held, as the owner holds it until the create is
 * answered. `typed()` is the document and caret the box handed the owner, as
 * the owner holds them for the answer.
 */
export async function mountConfirmable(
  start: JsonContent | null,
  startSelection: { readonly from: number; readonly to: number } | null,
) {
  const held: { confirm: (() => void) | null } = { confirm: null };
  const box: {
    content: JsonContent | null;
    selection: { readonly from: number; readonly to: number } | null;
  } = { content: start, selection: startSelection };
  const draft = unsentDraft(
    start,
    (content) => {
      box.content = content;
    },
    (confirm) => {
      held.confirm = confirm;
      return () => {
        held.confirm = null;
      };
    },
  );
  const view = render(
    await openingBox({
      ...draft,
      unsent: {
        ...draft.unsent,
        startSelection,
        holdSelection: (selection) => {
          box.selection = selection;
        },
      },
    }),
  );
  await waitFor(() => expect(held.confirm).not.toBeNull());
  return {
    view,
    typed: () => ({ content: box.content, selection: box.selection }),
    confirm: () => {
      held.confirm?.();
    },
  };
}

/** The create's answer adopting the task: the one write of what the box held. */
export async function keepTypedAtAdoption(typed: {
  readonly content: JsonContent | null;
  readonly selection: { readonly from: number; readonly to: number } | null;
}): Promise<void> {
  const { pendingTaskStores } =
    await import("@/stores/home/pending-task-stores");
  if (typed.content === null) throw new Error("the box held nothing");
  pendingTaskStores.keepTyped(
    {
      ids: {
        epicId: address.epicId,
        chatId: address.chatId,
        tabId: "tab-unsent",
        messageId: "message-unsent",
        clientActionId: "action-unsent",
      },
      hostId: "host-1",
      userId: null,
    },
    typed.content,
    typed.selection,
  );
}

export function storedRow() {
  return draftStore.selectComposerDraft(
    draftStore.useComposerDraftStore.getState().drafts,
    address,
  );
}
