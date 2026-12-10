import "../../../../__tests__/test-browser-apis";
import {
  defaultToolbar,
  editorHandleForPrompt,
  hostRuntimeWrapper,
  imageStoreMocks,
  landingMocks,
  queryClientWrapper,
  setupLandingComposerActions,
} from "./use-landing-composer-actions.fixture";

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { JsonContent } from "@traycer/protocol/common/registry";

import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { useLandingComposerActions } from "@/components/home/hooks/use-landing-composer-actions";
import type { LandingPlacementTarget } from "@/lib/composer/landing-placement";
import {
  createAccountHost,
  type AccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";

const IMAGE_BYTES = new Uint8Array([104, 101, 108, 108, 111]);
const IMAGE_HASH = "d".repeat(64);
const PROMPT = "send this across the switch";
let signIn: RealSignInBinding | null = null;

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
  result: Uint8Array<ArrayBuffer> | undefined = IMAGE_BYTES,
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

/** The home composer over a real host client. */
function mountLanding(host: AccountHost) {
  recordNegotiatedHostManifest(host.hostId, {
    "epic.create": { major: 1, minor: 2 },
  });
  const target: LandingPlacementTarget = {
    resolvedHostId: host.hostId,
    client: host.client,
    hostLabel: "Local",
    isPinned: false,
    namedHostDead: false,
  };
  const HostWrapper = hostRuntimeWrapper(landingMocks.writePressBinding);
  const QueryWrapper = queryClientWrapper(host.queryClient);
  const view = renderHook(() => useLandingComposerActions(target), {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <HostWrapper>
        <QueryWrapper>{children}</QueryWrapper>
      </HostWrapper>
    ),
  });
  const settled = vi.fn<(dispatched: boolean) => void>();
  const send = (editor: ComposerPromptEditorHandle): void => {
    act(() => {
      view.result.current.submit({
        draftId: useLandingDraftStore.getState().drafts.at(0)?.id ?? null,
        editor,
        slashCatalog: null,
        owner: null,
        teamSandboxHarnessBlocked: false,
        settled,
        toolbar: defaultToolbar(),
      });
    });
  };
  return { view, send, settled };
}

/** How many drafts hold the sent text with its image. */
function draftsHoldingTheSend(): number {
  return useLandingDraftStore.getState().drafts.filter((draft) => {
    const content = JSON.stringify(draft.content);
    return content.includes(PROMPT) && content.includes(IMAGE_HASH);
  }).length;
}

describe("home Send across an account change", () => {
  setupLandingComposerActions();

  beforeEach(async () => {
    signIn = await createRealSignInBinding();
    landingMocks.writePressBinding = signIn.binding;
  });

  afterEach(() => {
    cleanup();
    signIn?.dispose();
    signIn = null;
    landingMocks.writePressBinding = null;
  });

  it.each([
    {
      path: "by-hash",
      byHashEligible: true,
      resent: ["drafts.putBlob", "epic.create"],
    },
    { path: "inline", byHashEligible: false, resent: ["epic.create"] },
  ])(
    "creates nothing as B on the $path path, keeps the draft, and the next press goes out as B once",
    async ({ byHashEligible, resent }) => {
      const host = createAccountHost({
        "drafts.putBlob": () => ({ ok: true }),
        "epic.create": () => ({ roomInfo: null, task: null }),
      });
      host.signIn("user-a");
      const read = holdImageRead(1);
      const { send, settled } = mountLanding(host);
      const editor = imageEditor(byHashEligible);
      send(editor);
      await read.started;
      expect(host.sent()).toEqual([]);

      await act(async () => {
        if (signIn === null) throw new Error("sign-in binding is missing");
        await signIn.switchTo("user-b");
        host.signIn("user-b");
      });
      await act(async () => {
        read.release();
        await waitFor(() => {
          expect(settled.mock.calls).toEqual([[false]]);
        });
      });

      expect(host.sent()).toEqual([]);
      expect(draftsHoldingTheSend()).toBe(1);

      send(editor);
      await waitFor(() => {
        expect(settled).toHaveBeenCalledTimes(2);
      });
      expect(
        host.sent().filter((request) => request.method !== "drafts.delete"),
      ).toEqual(resent.map((method) => ({ method, account: "user-b" })));
    },
  );

  it("returns the text once as a draft when the account changes during the retry's re-upload, sending nothing as B", async () => {
    const host = createAccountHost({
      "drafts.putBlob": () => ({ ok: true }),
      "epic.create": () => ({
        roomInfo: null,
        task: null,
        refusal: {
          kind: "missing-attachment-bytes",
          message: "Traycer couldn't find the bytes for one of these images.",
          remedy: "Re-upload the image and try again.",
        },
      }),
    });
    host.signIn("user-a");
    // The first read is the press's upload; the second is the retry's.
    const reread = holdImageRead(2);
    const { send, settled } = mountLanding(host);
    send(imageEditor(true));
    await reread.started;

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn("user-b");
    });
    await act(async () => {
      reread.release();
      await waitFor(() => {
        expect(host.queryClient.isMutating()).toBe(0);
        expect(settled).toHaveBeenCalled();
      });
    });

    expect(host.sent()).toEqual([
      { method: "drafts.putBlob", account: "user-a" },
      { method: "epic.create", account: "user-a" },
    ]);
    expect(draftsHoldingTheSend()).toBe(1);
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
  });

  it("settles without an image error or create when the held read is missing after the switch", async () => {
    const host = createAccountHost({
      "drafts.putBlob": () => ({ ok: true }),
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    const read = holdImageRead(1, undefined);
    const { send, settled } = mountLanding(host);
    send(imageEditor(true));
    await read.started;
    expect(host.sent()).toEqual([]);

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn("user-b");
    });
    await act(async () => {
      read.release();
      await waitFor(() => expect(settled.mock.calls).toEqual([[false]]));
    });

    expect(host.sent()).toEqual([]);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
    expect(draftsHoldingTheSend()).toBe(1);
  });

  it("ends the first press after A to B to A while its image read is held", async () => {
    const host = createAccountHost({
      "drafts.putBlob": () => ({ ok: true }),
      "epic.create": () => ({ roomInfo: null, task: null }),
    });
    host.signIn("user-a");
    const read = holdImageRead(1);
    const { send, settled } = mountLanding(host);
    send(imageEditor(true));
    await read.started;
    expect(host.sent()).toEqual([]);

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn("user-b");
      await signIn.switchTo("user-a");
      host.signIn("user-a");
    });
    await act(async () => {
      read.release();
      await waitFor(() => expect(settled.mock.calls).toEqual([[false]]));
    });

    expect(host.sent()).toEqual([]);
    expect(draftsHoldingTheSend()).toBe(1);
  });
});
