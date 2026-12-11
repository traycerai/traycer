import { putAndEnd } from "@/lib/composer/__tests__/ended-image-writes";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { act, render } from "@testing-library/react";
import {
  fakeDraftImagesMain,
  installDesktopDraftImages,
} from "@/lib/composer/__tests__/fake-draft-images-main";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import type { ImageBytesResult } from "@/lib/attachments/image-blob-cache";

describe("<EpicSessionLifecycleBridge /> and desktop draft images", () => {
  it("keeps a draft image in main through named sign-out, and the draft still reads it", async () => {
    const main = fakeDraftImagesMain();
    installDesktopDraftImages(main);
    const preferencesMain = await DesktopStateTestMain.create();
    onTestFinished(() => preferencesMain.close());
    vi.resetModules();
    const preferences = await import("@/lib/persist/preference-storage");
    await preferences.openDesktopPreferences(preferencesMain.bridge);
    const { imageBlobCache } =
      await import("@/lib/attachments/image-blob-cache");
    onTestFinished(() => imageBlobCache.clear());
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

    const lease = imageBlobCache.acquire(
      hash,
      "image/png",
      {
        scopeKey: '["chat-attachment","host-1","epic-1","chat-1"]',
        fetch: (_subject, signal) =>
          new Promise<ImageBytesResult>((_resolve, reject) => {
            signal.addEventListener(
              "abort",
              () => reject(new Error("aborted")),
              { once: true },
            );
          }),
      },
      "grace",
    );
    lease.release();
    expect(imageBlobCache.size()).toBe(1);
    const cacheEvicted = lease.promise.then(
      () => "resolved",
      () => "aborted",
    );

    act(() => useAuthStore.getState().setSignedOut());
    expect(imageBlobCache.size()).toBe(0);
    expect(await cacheEvicted).toBe("aborted");
    // What the draft's image fetcher reads once this session's copy is gone.
    store.releaseSession(hash);

    expect(main.blobs.get(hash)).toEqual(bytes);
    expect(await store.getImageBytes(hash)).toEqual(bytes);
  });
});
