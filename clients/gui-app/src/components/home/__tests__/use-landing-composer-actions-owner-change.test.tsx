/** Start-page sends whose computer changes owner while they wait. */
import "../../../../__tests__/test-browser-apis";
import {
  editorHandleForPrompt,
  imageStoreMocks,
} from "./use-landing-composer-actions.fixture";
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createAccountHost } from "@/lib/host/__tests__/account-host-fixtures";
import { HOST_OWNER_CHANGED_MESSAGE } from "@/lib/host/host-owner";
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
    async function sendAcross(after: typeof PERSONAL) {
      const { host, creates } = landingHost(refusedFirst);
      const read = holdImageRead(held, IMAGE_BYTES);
      const { send, settled } = mountLanding(host);
      send(imageEditor(true));
      await read.started;
      expect(creates()).toBe(before);
      installHostDirectoryRows([after]);
      await act(async () => {
        read.release();
        await waitFor(() => {
          expect(host.queryClient.isMutating()).toBe(0);
          expect(settled).toHaveBeenCalled();
        });
      });
      return creates;
    }

    it("is not created, and the text and image stay in one draft", async () => {
      const creates = await sendAcross(TEAM);
      await waitFor(() =>
        expect(shown.lines).toEqual([HOST_OWNER_CHANGED_MESSAGE]),
      );
      expect(creates()).toBe(before);
      expect(draftsHoldingTheSend()).toBe(1);
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    });

    it.each([
      { owner: "the same", row: PERSONAL },
      { owner: "not readable", row: UNREADABLE },
    ])("is created when the owner is $owner", async ({ row }) => {
      const creates = await sendAcross(row);
      await waitFor(() => expect(creates()).toBe(before + 1));
      expect(shown.lines).toEqual([]);
    });
  });
});
