import { describe, expect, it, onTestFinished, vi } from "vitest";
import { act, render } from "@testing-library/react";
import {
  fakeDraftImagesMain,
  installDesktopDraftImages,
} from "@/lib/composer/__tests__/fake-draft-images-main";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";

describe("<EpicSessionLifecycleBridge /> and desktop draft images", () => {
  it.each([
    { signedOutCause: null, ending: "a sign-out" },
    { signedOutCause: "retired", ending: "main's retirement of the account" },
  ] as const)(
    "keeps every draft image in main through $ending, and a draft naming one still reads it",
    async ({ signedOutCause }) => {
      const main = fakeDraftImagesMain();
      installDesktopDraftImages(main);
      const preferencesMain = await DesktopStateTestMain.create();
      onTestFinished(() => preferencesMain.close());
      vi.resetModules();
      const preferences = await import("@/lib/persist/preference-storage");
      await preferences.openDesktopPreferences(preferencesMain.bridge);
      const { EpicSessionLifecycleBridge } =
        await import("@/providers/auth-lifecycle-bridge");
      const { useAuthStore } = await import("@/stores/auth/auth-store");
      const store = await import("@/lib/composer/landing-image-store");
      const bytes = new Uint8Array(new TextEncoder().encode("pasted as alice"));
      const hash = await store.startImageWrite().put(bytes);
      act(() => {
        useAuthStore.setState({
          status: "signed-in",
          profile: { userId: "user-alice", userName: "alice", email: "alice" },
          contextMetadata: { userId: "user-alice", username: "alice" },
        });
      });
      render(
        <EpicSessionLifecycleBridge>
          <div />
        </EpicSessionLifecycleBridge>,
      );

      act(() => {
        useAuthStore.setState({
          status: "signed-out",
          profile: null,
          contextMetadata: null,
          signedOutCause,
        });
      });
      // What the draft's image fetcher reads once this session's copy is gone.
      store.releaseSession(hash);

      expect(main.blobs.get(hash)).toEqual(bytes);
      expect(await store.getImageBytes(hash)).toEqual(bytes);
    },
  );
});
