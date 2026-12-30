/**
 * The boxes a new comment is typed in, across a hold of the task's index: the
 * box on a page's element or whole page, and the floating box on a document.
 * Nothing leaves for an artifact the active index has not confirmed, and the
 * typed text stays.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  BOARD_PATH,
  quotedSelection,
} from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import { AnchoredDraftPopover } from "@/components/comments/anchored-draft-popover";
import { FloatingDraftPopover } from "@/components/comments/floating-draft-popover";
import { STILL_COMMENT_SURFACE } from "@/components/comments/test-support/still-comment-surface";
import { buildArtifactExtensions, deriveCollabUser } from "@/editor-core";
import { SAVE_COMMENT_FAILED } from "@/lib/comments/pending-comment-text";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useAnchoredDraftStore,
  type AnchoredCommentDraft,
} from "@/stores/comments/anchored-draft-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import {
  createCommentHost,
  writtenElementId,
  type CommentHost,
} from "./comment-write-fence-support";
import {
  composerEditorAt,
  settle,
  typeIntoEditor,
} from "./comment-submit-test-support";

const EPIC_ID = "epic-box-fence";
const TAB_ID = "tab-box-fence";
const TILE_ID = "tile-1";
const TEXT = "Needs attention";

const mocks = vi.hoisted(() => ({
  client: null as
    | import("./comment-write-fence-support").CommentHost["client"]
    | null,
}));

vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => mocks.client,
}));
vi.mock("@/components/ui/agent-spinning-dots", () => ({
  AgentSpinningDots: () => null,
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

let rig: IndexLaneRig;
let host: CommentHost;

/** A host below 1.4, so the box sends its comment itself. */
function recordHostBelowBackgroundSaves(): void {
  recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
    "epic.createCommentThread": { major: 1, minor: 2 },
    "epic.editArtboard": { major: 1, minor: 0 },
  });
}

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "viewer", userName: "Viewer", email: "viewer@example.test" },
      { userId: "viewer", username: "viewer" },
      [],
    );
  recordHostBelowBackgroundSaves();
  host = createCommentHost();
  mocks.client = host.client;
  rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
  setTestEpicSessionHostClientResolver(() => host.client);
});

afterEach(() => {
  cleanup();
  disposeIndexLaneRig();
  resetNegotiatedManifests();
  mocks.client = null;
  useAnchoredDraftStore.setState({ byEpicId: {} });
  useCommentThreadsStore.setState({ draftByEpicId: {} });
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

function WhenTaskOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

const sent = (): string[] => host.sent.map((write) => write.method);

const commentButton = (): HTMLButtonElement =>
  screen.getByRole<HTMLButtonElement>("button", { name: /^Comment/ });

function hold(): void {
  rig.lane.setIndexConfirmed(false);
  expect(
    getEpicSessionController().readArtifactIndexSession(EPIC_ID),
  ).toBeNull();
}

async function openBox(box: ReactNode): Promise<void> {
  render(<WhenTaskOpen>{box}</WhenTaskOpen>, { wrapper: rig.Wrapper });
  await screen.findByRole("button", { name: /^Comment/ });
  typeIntoEditor(composerEditorAt(0), TEXT);
  await waitFor(() => expect(commentButton().disabled).toBe(false));
}

/** The box on a page: on an element with no id yet, or on the whole page. */
async function openPageBox(
  kind: "canvas" | "html",
  on: "element" | "page",
): Promise<void> {
  rig.lane.upsert([entryOf("page", { kind, title: "The page" })]);
  const anchor: AnchoredCommentDraft["anchor"] =
    on === "page"
      ? { kind: "artifact" }
      : {
          kind: "element",
          artboard: BOARD_PATH,
          elementId: null,
          label: "p",
        };
  useAnchoredDraftStore.getState().setDraft(EPIC_ID, {
    draftId: "draft-1",
    tileId: TILE_ID,
    artifactId: "page",
    artifactType: kind,
    anchor,
    quotedText: "",
    rect: { x: 10, y: 10, width: 100, height: 20 },
    selection:
      on === "page"
        ? null
        : {
            ...quotedSelection("Hello big world", 6, 9, {
              tid: "t",
              tagName: "p",
              marker: 0,
            }),
            servedSha256: "a".repeat(64),
            artifactId: "page",
          },
    retargeted: false,
  });
  await openBox(
    <AnchoredDraftPopover
      epicId={EPIC_ID}
      artifactId="page"
      tileId={TILE_ID}
      hostClient={host.client}
      surface={STILL_COMMENT_SURFACE}
      isOnPage={() => false}
      onCreated={() => undefined}
      onClosed={() => undefined}
      captureFrameDocument={() => () => true}
      sendToChat={null}
    />,
  );
}

const pageDraftText = (): string => composerEditorAt(0).getText();

describe.each(["canvas", "html"] as const)(
  "the box of a comment on a %s",
  (kind) => {
    it("writes the element's id and then the comment while the page stands", async () => {
      await openPageBox(kind, "element");

      fireEvent.click(commentButton());

      await waitFor(() => expect(sent()).toEqual(["editArtboard", "create"]));
    });

    it("has its Comment button off during a hold, and keeps the text", async () => {
      await openPageBox(kind, "element");

      act(() => hold());

      expect(commentButton().disabled).toBe(true);
      fireEvent.click(commentButton());
      act(() => {
        composerEditorAt(0).commands.keyboardShortcut("Mod-Enter");
      });
      await settle();
      expect(sent()).toEqual([]);
      expect(pageDraftText()).toBe(TEXT);
    });

    it("sends neither the element's id nor the comment when the hold lands in the turn of the press", async () => {
      await openPageBox(kind, "element");

      act(() => {
        commentButton().click();
        hold();
      });
      await settle();

      expect(sent()).toEqual([]);
      expect(screen.getByRole("alert").textContent).toBe(SAVE_COMMENT_FAILED);
      expect(pageDraftText()).toBe(TEXT);
    });

    it("says it could not save when the hold lands while the id is being written", async () => {
      await openPageBox(kind, "element");
      host.holdEdits = true;
      fireEvent.click(commentButton());
      await waitFor(() => expect(sent()).toEqual(["editArtboard"]));

      act(() => hold());
      await act(async () => {
        host.edits[0].resolve(writtenElementId());
        await host.edits[0].promise;
      });
      await settle();

      expect(sent()).toEqual(["editArtboard"]);
      expect(screen.getByRole("alert").textContent).toBe(SAVE_COMMENT_FAILED);
      expect(pageDraftText()).toBe(TEXT);
    });

    it("sends nothing for a whole-page comment when the hold lands in the turn of the press", async () => {
      await openPageBox(kind, "page");

      act(() => {
        commentButton().click();
        hold();
      });
      await settle();

      expect(sent()).toEqual([]);
      expect(pageDraftText()).toBe(TEXT);
    });
  },
);

describe("the floating box of a comment on a document", () => {
  let editor: Editor | null = null;
  let element: HTMLElement | null = null;

  afterEach(() => {
    editor?.destroy();
    element?.remove();
    editor = null;
    element = null;
  });

  async function openFloatingBox(client: CommentHost["client"]): Promise<void> {
    rig.lane.upsert([entryOf("doc", { kind: "spec", title: "Design doc" })]);
    const doc = new Y.Doc();
    const extensions = () =>
      buildArtifactExtensions({
        doc,
        fragment: doc.getXmlFragment("default"),
        awareness: new Awareness(doc),
        user: deriveCollabUser({ userName: "U", email: "u@example.com" }),
        onCommentShortcut: null,
        placeholderText: "Write here",
        titlePlaceholderText: "Untitled",
      });
    const seed = new Editor({ extensions: extensions() });
    seed.commands.setContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Hello commentable world" }],
        },
      ],
    });
    seed.destroy();
    element = document.createElement("div");
    document.body.appendChild(element);
    editor = new Editor({ element, extensions: extensions() });
    useCommentThreadsStore.getState().setDraft(EPIC_ID, {
      draftId: "draft-1",
      tileId: TILE_ID,
      artifactId: "doc",
      bodyDoc: doc,
      from: 7,
      to: 18,
      quotedText: "commentable",
    });
    await openBox(
      <FloatingDraftPopover
        epicId={EPIC_ID}
        hostClient={client}
        artifactType="spec"
        artifactId="doc"
        tileId={TILE_ID}
        editor={editor}
        onCreated={() => undefined}
        canUseServer
        canSubmit={() => true}
      />,
    );
  }

  it("sends the comment while the document stands", async () => {
    await openFloatingBox(host.client);

    fireEvent.click(commentButton());

    await waitFor(() => expect(sent()).toEqual(["create"]));
  });

  it("sends nothing and keeps the draft when the hold lands in the turn of the press", async () => {
    await openFloatingBox(host.client);

    act(() => {
      commentButton().click();
      hold();
    });
    await settle();

    expect(sent()).toEqual([]);
    expect(
      useCommentThreadsStore.getState().draftByEpicId[EPIC_ID]?.draftId,
    ).toBe("draft-1");
    expect(composerEditorAt(0).getText()).toBe(TEXT);
  });

  it("shows the held create's refusal even when standing returns before it settles", async () => {
    const notify = vi.spyOn(toast, "error").mockReturnValue("");
    const send = host.client.requestWithOptions.bind(host.client);
    const withRecovery: CommentHost["client"]["requestWithOptions"] = (
      method,
      params,
      options,
    ) =>
      send(method, params, options).catch(async (error: unknown) => {
        if (method === "epic.createCommentThread") {
          expect(error).toBeInstanceOf(HostRequestAbortedError);
          rig.lane.setIndexConfirmed(true);
          await waitFor(() =>
            expect(
              getEpicSessionController()
                .readArtifactIndexSession(EPIC_ID)
                ?.pinAnswerConfirmed("doc"),
            ).toBe(true),
          );
        }
        throw error;
      });
    const client = new Proxy(host.client, {
      get(target, property) {
        if (property === "requestWithOptions") return withRecovery;
        const value: unknown = Reflect.get(target, property);
        return value;
      },
    });
    try {
      await openFloatingBox(client);
      act(() => {
        commentButton().click();
        hold();
      });
      await waitFor(() => {
        expect(
          getEpicSessionController().readArtifactIndexSession(EPIC_ID),
        ).not.toBeNull();
        expect(commentButton().disabled).toBe(false);
      });

      expect(notify.mock.calls.map(([message]) => message)).toEqual([
        "Couldn't post comment.",
      ]);
      expect(sent()).toEqual([]);
      expect(composerEditorAt(0).getText()).toBe(TEXT);
    } finally {
      notify.mockRestore();
    }
  });
  async function replaceFloatingAuthority(): Promise<void> {
    act(() => {
      rig.lane.changeAuthorityEpoch("epoch-2");
      rig.lane.upsert([entryOf("doc", { kind: "spec", title: "Design doc" })]);
      rig.serveCurrentEpoch();
      rig.lane.setIndexConfirmed(true);
    });
    await waitFor(() =>
      expect(
        getEpicSessionController()
          .readArtifactIndexSession(EPIC_ID)
          ?.store.getState().authorityEpoch,
      ).toBe("epoch-2"),
    );
  }

  it("posts the unchanged draft when pressed again after a refused save and an authority change", async () => {
    const notify = vi.spyOn(toast, "error").mockReturnValue("");
    try {
      await openFloatingBox(host.client);
      act(() => {
        commentButton().click();
        hold();
      });
      await waitFor(() => {
        expect(notify.mock.calls.map(([message]) => message)).toEqual([
          "Couldn't post comment.",
        ]);
        expect(commentButton().disabled).toBe(false);
      });
      expect(sent()).toEqual([]);
      expect(composerEditorAt(0).getText()).toBe(TEXT);

      await replaceFloatingAuthority();

      fireEvent.click(commentButton());
      await waitFor(() => {
        expect(sent()).toEqual(["create"]);
        expect(
          useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
        ).toBeFalsy();
      });
      expect(notify).toHaveBeenCalledOnce();
    } finally {
      notify.mockRestore();
    }
  });
  it("keeps an uncertain submission on its original authority after later refused presses", async () => {
    const first = host;
    const replacement = createCommentHost();
    let requester = first.client;
    const send: CommentHost["client"]["requestWithOptions"] = (
      method,
      params,
      options,
    ) => {
      const pressed = requester;
      return pressed
        .requestWithOptions(method, params, options)
        .then((answer) => {
          if (
            method === "epic.createCommentThread" &&
            pressed === first.client
          ) {
            throw new HostRequestAbortedError({
              method,
              requestId: "lost-floating-comment",
              message: "The reply was lost",
              mayHaveDispatched: true,
            });
          }
          return answer;
        });
    };
    const client = new Proxy(first.client, {
      get(target, property) {
        if (property === "requestWithOptions") return send;
        const value: unknown = Reflect.get(target, property);
        return value;
      },
    });
    const notify = vi.spyOn(toast, "error").mockReturnValue("");
    try {
      await openFloatingBox(client);
      fireEvent.click(commentButton());
      await waitFor(() => {
        expect(sent()).toEqual(["create"]);
        expect(commentButton().disabled).toBe(false);
      });
      expect(composerEditorAt(0).getText()).toBe(TEXT);

      await replaceFloatingAuthority();
      requester = replacement.client;

      fireEvent.click(commentButton());
      await waitFor(() =>
        expect(notify).toHaveBeenCalledExactlyOnceWith(
          "Couldn't post comment.",
        ),
      );
      expect(replacement.sent).toEqual([]);
      await waitFor(() => expect(commentButton().disabled).toBe(false));

      fireEvent.click(commentButton());
      await waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
      expect(replacement.sent).toEqual([]);
      expect(sent()).toEqual(["create"]);
      expect(composerEditorAt(0).getText()).toBe(TEXT);
    } finally {
      notify.mockRestore();
    }
  });
});
