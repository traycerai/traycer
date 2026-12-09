import { putAndEnd } from "@/lib/composer/__tests__/ended-image-writes";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { act, render } from "@testing-library/react";
import {
  fakeDraftImagesMain,
  installDesktopDraftImages,
} from "@/lib/composer/__tests__/fake-draft-images-main";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";

describe("<EpicSessionLifecycleBridge /> and desktop draft images", () => {
  it("keeps every draft image in main through a sign-out, and a draft naming one still reads it", async () => {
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
    const hash = await putAndEnd(store.startImageWrite(), bytes);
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
      });
    });
    // What the draft's image fetcher reads once this session's copy is gone.
    store.releaseSession(hash);

    expect(main.blobs.get(hash)).toEqual(bytes);
    expect(await store.getImageBytes(hash)).toEqual(bytes);
  });
});
