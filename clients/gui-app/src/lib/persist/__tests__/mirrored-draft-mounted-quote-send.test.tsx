import { act, cleanup } from "@testing-library/react";
import { expect, it } from "vitest";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  CHECKED_DRAFT_MANIFEST,
  checkedComputerDrafts,
  mirrorComputer,
} from "@/lib/drafts/__tests__/listing-draft-host";
import { confirmTaskMessage } from "./chat-draft-send-recovery.fixture";
import {
  address,
  createMirroredDraftDeliveryHarness,
  target,
} from "./mirrored-draft-delivery-test-support";
import { mountSubmit } from "./mirrored-draft-mounted-submit-support";

const harness = createMirroredDraftDeliveryHarness();

it.each([
  { when: "before its computer saves it", saved: false },
  { when: "after its computer saved it", saved: true },
])(
  "empties the box once an artifact comment is sent $when",
  async ({ saved }) => {
    installFreshIndexedDb();
    const { main, renderer } = await harness.start();
    const { recordNegotiatedHostManifest } =
      await import("@traycer-clients/shared/host-transport/negotiated-manifest-registry");
    recordNegotiatedHostManifest(target.hostId, CHECKED_DRAFT_MANIFEST);
    const computer = checkedComputerDrafts(target.hostId, target.accountId);
    const mirrored = mirrorComputer(renderer.mirror, computer);
    await mirrored.listed;
    renderer.mirror.bindComposerDraftHost(address, target.hostId);
    const { appendArtifactQuoteToDraft } =
      await import("@/components/chat/quote/append-artifact-quote-to-draft");
    const { EMPTY_COMPOSER_DRAFT } =
      await import("@/stores/composer/composer-draft-store");
    const mounted = await mountSubmit(renderer);
    try {
      act(() =>
        appendArtifactQuoteToDraft(address, {
          epicId: address.epicId,
          artifactId: "artifact-1",
          artifactKind: "html",
          artifactTitle: "Two sets of tabs",
          artifactStatus: null,
          blocks: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "No move controls" }],
            },
          ],
        }),
      );
      await act(async () => main.flush());
      if (saved) {
        await act(async () => {
          await mirrored.session.flush(null);
          await main.flush();
        });
      }
      expect(computer.rows.size).toBe(saved ? 1 : 0);
      expect(mounted.box.textContent).toContain("No move controls");

      act(() => mounted.result.current.submitDraft("enter"));
      const messageId = mounted.messageIds.at(-1);
      if (messageId === undefined) throw new Error("expected the mounted send");
      confirmTaskMessage(renderer, messageId);
      await act(async () => main.flush());

      expect(
        renderer.composer.readComposerDraftSnapshot(address).content,
      ).toEqual(EMPTY_COMPOSER_DRAFT.content);
      expect(mounted.box.textContent).toBe("");
    } finally {
      cleanup();
    }
  },
);
