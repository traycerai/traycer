/** Start-page sends whose computer changes owner while they wait. */
import "../../../../__tests__/test-browser-apis";
import {
  defaultToolbar,
  editorHandleForPrompt,
  imageStoreMocks,
} from "./use-landing-composer-actions.fixture";
import { act, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createAccountHost } from "@/lib/host/__tests__/account-host-fixtures";
import { HOST_OWNER_CHANGED_MESSAGE, pressedHost } from "@/lib/host/host-owner";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import {
  deviceFile,
  docOfDeviceFiles,
} from "@/lib/composer/__tests__/file-computer-fixtures";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
  sandboxHostEntryWithoutOwner,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  mountLanding,
  PROMPT,
  setupLandingAccountWindow,
} from "./landing-account-window.fixture";

const shown = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("@/lib/reportable-error-toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/reportable-error-toast")>()),
  reportableWarningToast: (line: string) => void shown.lines.push(line),
}));

const IMAGE_BYTES = new Uint8Array([104, 101, 108, 108, 111]);
const IMAGE_HASH = "d".repeat(64);
function imageEditor(byHashEligible: boolean): ComposerPromptEditorHandle {
  const content: JsonContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-1",
              fileName: "shot.png",
              hash: IMAGE_HASH,
              mimeType: "image/png",
              size: IMAGE_BYTES.byteLength,
              ...(byHashEligible ? { byHashEligible: true } : {}),
            },
          },
          { type: "text", text: PROMPT },
        ],
      },
    ],
  };
  return { ...editorHandleForPrompt(PROMPT), getJSON: () => content };
}

/** Holds the local image read numbered `held` until released. */
function holdImageRead(
  held: number,
  result: Uint8Array<ArrayBuffer> | undefined,
): {
  readonly started: Promise<void>;
  readonly release: () => void;
} {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let reads = 0;
  imageStoreMocks.getImageBytes.mockImplementation(async () => {
    reads += 1;
    if (reads === held) {
      started.resolve();
      await release.promise;
    }
    return result;
  });
  return { started: started.promise, release: () => release.resolve() };
}

/** How many drafts hold the sent text with its image. */
function draftsHoldingTheSend(): number {
  return useLandingDraftStore.getState().drafts.filter((draft) => {
    const content = JSON.stringify(draft.content);
    return content.includes(PROMPT) && content.includes(IMAGE_HASH);
  }).length;
}

const PERSONAL = sandboxHostEntry(mockLocalHostEntry.hostId, null);
const TEAM = sandboxHostEntry(mockLocalHostEntry.hostId, {
  id: "team-1",
  name: "Team",
});
const UNREADABLE = sandboxHostEntryWithoutOwner(mockLocalHostEntry.hostId);

function landingHost(refusedFirst: boolean) {
  let asked = 0;
  const host = createAccountHost({
    "drafts.putBlob": () => ({ ok: true }),
    "epic.create": () => {
      asked += 1;
      return {
        roomInfo: null,
        task: null,
        ...(refusedFirst && asked === 1
          ? {
              refusal: {
                kind: "missing-attachment-bytes" as const,
                message: "The image is missing.",
                remedy: "Add it again.",
              },
            }
          : {}),
      };
    },
  });
  host.signIn("user-a");
  return {
    host,
    creates: () =>
      host.sent().filter((request) => request.method === "epic.create").length,
    uploads: () =>
      host.sent().filter((request) => request.method === "drafts.putBlob")
        .length,
  };
}

describe("home Send while its computer changes owner", () => {
  setupLandingAccountWindow();
  beforeEach(() => {
    shown.lines.length = 0;
    installHostDirectoryRows([PERSONAL]);
  });
  afterEach(() => resetHostDirectoryRows());

  describe.each([
    { wait: "its image is read", refusedFirst: false, held: 1, before: 0 },
    {
      wait: "its refused image goes up again",
      refusedFirst: true,
      held: 2,
      before: 1,
    },
  ])("as $wait", ({ refusedFirst, held, before }) => {
    async function sendAcross(after: typeof PERSONAL, meanwhile: () => void) {
      const { host, creates, uploads } = landingHost(refusedFirst);
      const read = holdImageRead(held, IMAGE_BYTES);
      const { send, settled } = mountLanding(host);
      send(imageEditor(true));
      await read.started;
      expect(creates()).toBe(before);
      installHostDirectoryRows([after]);
      act(meanwhile);
      await act(async () => {
        read.release();
        await waitFor(() => {
          expect(host.queryClient.isMutating()).toBe(0);
          expect(settled).toHaveBeenCalled();
        });
      });
      return { creates, uploads };
    }

    it("is not created, and the text and image stay in one draft", async () => {
      const { creates, uploads } = await sendAcross(TEAM, () => undefined);
      await waitFor(() =>
        expect(shown.lines).toEqual([HOST_OWNER_CHANGED_MESSAGE]),
      );
      expect(creates()).toBe(before);
      expect(uploads()).toBe(before);
      expect(draftsHoldingTheSend()).toBe(1);
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    });

    it("says nothing when its draft was cleared meanwhile", async () => {
      const { creates } = await sendAcross(TEAM, () => {
        useLandingDraftStore.setState({ drafts: [] });
        draftRuntimeRegistry.clearAll();
      });
      expect(creates()).toBe(before);
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
      expect(shown.lines).toEqual([]);
    });

    it.each([
      { owner: "the same", row: PERSONAL },
      { owner: "not readable", row: UNREADABLE },
    ])("is created when the owner is $owner", async ({ row }) => {
      const { creates, uploads } = await sendAcross(row, () => undefined);
      await waitFor(() => expect(creates()).toBe(before + 1));
      expect(uploads()).toBe(before + 1);
      expect(shown.lines).toEqual([]);
    });
  });

  it("is saved with the owner from the press, also when the press had to wait", () => {
    const host = createAccountHost({});
    host.signIn("user-a");
    const { view } = mountLanding(host);
    useLandingDraftStore.getState().createDraftWithId("draft-waited", null);
    const runtime = draftRuntimeRegistry.attach("draft-waited");
    if (runtime === null) throw new Error("Expected the draft's runtime");
    onTestFinished(() => draftRuntimeRegistry.detachRuntime(runtime));
    const atPress = pressedHost(host.hostId);
    installHostDirectoryRows([TEAM]);
    act(() => {
      view.result.current.beginTask({
        runtime,
        content: editorHandleForPrompt(PROMPT).getJSON(),
        hostId: host.hostId,
        pressedHost: atPress,
        toolbar: defaultToolbar(),
        slashCatalog: null,
      });
    });
    expect(atPress.owner).not.toBeNull();
    expect(
      Object.values(useInitialChatHandoffStore.getState().handoffs).map(
        ({ hostOwner }) => hostOwner,
      ),
    ).toEqual([atPress.owner]);
  });

  describe("again, after the first create's answer was lost", () => {
    const DRAFT_ID = "draft-repeat";

    async function repeatAcross(after: typeof PERSONAL, withFile: boolean) {
      let creates = 0;
      const file = await deviceFile("a.csv");
      const question = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<void>();
      let asks = 0;
      const host = createAccountHost({
        "drafts.putBlob": () => ({ ok: true }),
        "drafts.findFiles": async () => {
          asks += 1;
          if (asks > 1) {
            question.resolve();
            await answer.promise;
          }
          return { missing: [], unread: [] };
        },
        "epic.create": () => {
          creates += 1;
          if (creates === 1)
            throw new HostRpcError({
              code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
              message: "The outcome is unknown.",
              requestId: "lost-answer",
              method: "epic.create",
              fatalDetails: null,
            });
          return { roomInfo: null, task: null };
        },
      });
      host.signIn("user-a");
      const { view, sendDraft, settled } = mountLanding(host);
      recordNegotiatedHostManifest(host.hostId, {
        "epic.create": { major: 1, minor: 7 },
      });
      const editor = withFile
        ? {
            ...editorHandleForPrompt(PROMPT),
            getJSON: () => docOfDeviceFiles([file]),
          }
        : imageEditor(false);
      const content = editor.getJSON();
      const drafts = useLandingDraftStore.getState();
      drafts.createDraftWithId(DRAFT_ID, null);
      drafts.setDraftContent(DRAFT_ID, content, null);
      const runtime = draftRuntimeRegistry.attach(DRAFT_ID);
      if (runtime === null) throw new Error("Expected the draft's runtime");
      onTestFinished(() => draftRuntimeRegistry.detachRuntime(runtime));
      const press = () => {
        act(() => {
          expect(
            view.result.current.beginTask({
              runtime,
              content,
              hostId: host.hostId,
              toolbar: defaultToolbar(),
              slashCatalog: null,
            }),
          ).toBe(true);
        });
        sendDraft(editor, DRAFT_ID);
      };
      const ended = (times: number) =>
        waitFor(() => expect(settled).toHaveBeenCalledTimes(times));

      const first = holdImageRead(0, IMAGE_BYTES);
      press();
      await act(() => ended(1));
      expect(creates).toBe(1);
      first.release();

      const again = withFile
        ? { started: question.promise, release: () => answer.resolve() }
        : holdImageRead(1, IMAGE_BYTES);
      press();
      await again.started;
      installHostDirectoryRows([after]);
      await act(async () => {
        again.release();
        await ended(2);
      });
      return { creates: () => creates, view: runtime.pendingTask.view };
    }

    it.each([{ withFile: false }, { withFile: true }])(
      "is not sent, and is not called unsent: the first may have made the task (file: $withFile)",
      async ({ withFile }) => {
        const { creates, view } = await repeatAcross(TEAM, withFile);
        expect(creates()).toBe(1);
        expect(shown.lines).toEqual([]);
        expect(view.getState()).toMatchObject({
          failed: true,
          deliveryError: "Couldn’t confirm task creation. Retry to check.",
        });
      },
    );

    it.each([{ withFile: false }, { withFile: true }])(
      "is sent when the owner is the same (file: $withFile)",
      async ({ withFile }) => {
        const { creates } = await repeatAcross(PERSONAL, withFile);
        expect(creates()).toBe(2);
        expect(shown.lines).toEqual([]);
      },
    );
  });
});
