import { act, screen, waitFor } from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { expect, it, onTestFinished, vi } from "vitest";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import * as landingImageStore from "@/lib/composer/landing-image-store";
import {
  bindAccountPreferences,
  boundAccountPreferences,
} from "@/lib/persist/preference-storage";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  LANDING_SURFACE,
  clickComposerSend,
  editComposerContent,
  mountComposer,
  prepareComposerContent,
  sharedComposerMocks,
} from "./landing-composer-real-actions-harness";

const { host, createEpic } = sharedComposerMocks();

async function storedImage(): Promise<string> {
  installFreshIndexedDb();
  const write = landingImageStore.startImageWrite();
  const hash = await write.put(new Uint8Array([3, 5, 8, 13]));
  write.end();
  landingImageStore.releaseSession(hash);
  return hash;
}

function textAndImage(hash: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "unpriced-image",
              fileName: "unpriced.png",
              hash,
              mimeType: "image/png",
              size: 4,
              byHashEligible: true,
            },
          },
          { type: "text", text: "look at this" },
        ],
      },
    ],
  };
}

function draftContents(): readonly JsonContent[] {
  return useLandingDraftStore.getState().drafts.map((draft) => draft.content);
}

it("keeps the text and the image of a Send at an unknown price in the draft, and sends them once on the next one", async () => {
  const previousTarget = boundAccountPreferences();
  bindAccountPreferences({
    accountId: "user-a",
    legacyEmail: "user-a@example.com",
  });
  onTestFinished(() => bindAccountPreferences(previousTarget));
  const hash = await storedImage();
  host.poolCatalogue = { providers: [] };
  mountComposer(null, null);
  await prepareComposerContent();
  const written = textAndImage(hash);
  editComposerContent(written);
  act(() =>
    useStagedSandboxStore.getState().stage(LANDING_SURFACE, STAGED_NEW_TARGET),
  );

  await clickComposerSend();

  expect(
    (await screen.findByTestId("sandbox-wake-offer")).textContent,
  ).toContain("Nothing has started. Press again to start it anyway.");
  expect(usePendingSandboxSendStore.getState().sends).toEqual({});
  expect(createEpic).not.toHaveBeenCalled();
  expect(draftContents()).toEqual([written]);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Submit landing" })
      .disabled,
  ).toBe(false);

  const now = Date.now.bind(Date);
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + 501);
  onTestFinished(() => clock.mockRestore());
  await clickComposerSend();

  await waitFor(() =>
    expect(
      Object.keys(usePendingSandboxSendStore.getState().sends),
    ).toHaveLength(1),
  );
  const [sent] = Object.values(usePendingSandboxSendStore.getState().sends);
  expect(JSON.stringify(sent.content)).toContain("look at this");
  expect(JSON.stringify(sent.content)).toContain(hash);
});
