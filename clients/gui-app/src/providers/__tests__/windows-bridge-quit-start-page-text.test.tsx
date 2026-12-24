import "fake-indexeddb/auto";
import { act, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { QuitInterceptBridge } from "@/components/layout/bridges/quit-intercept-bridge";
import {
  createRestoredWindow,
  signIn,
} from "@/providers/__tests__/restored-window-test-support";
import { SignedInShell } from "@/providers/__tests__/signed-in-shell-test-support";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

interface FreshAsk {
  (request: { readonly requestId: string }): void;
}

/** Main's side of a quit: `asks` its windows, then hears `onAnswer`. */
function quitEdge(asks: Set<FreshAsk>, onAnswer: () => void): object {
  return {
    setUnsyncedEditsSnapshot: () => Promise.resolve(),
    onQuitRequested: () => ({ dispose: () => undefined }),
    respondToQuitRequest: () => Promise.resolve(),
    onGetFreshUnsyncedSnapshot: (ask: FreshAsk) => {
      asks.add(ask);
      return { dispose: () => asks.delete(ask) };
    },
    respondFreshUnsyncedSnapshot: () => {
      onAnswer();
      return Promise.resolve();
    },
  };
}

afterEach(cleanup);

describe("start-page text typed right before the app quits", () => {
  it("is in main's saved window by the time the window answers the quit", async () => {
    const restored = await createRestoredWindow({
      windows: {},
      indexReadable: true,
    });
    const asks = new Set<FreshAsk>();
    const answered = Promise.withResolvers<string>();
    Reflect.set(window, "runnerHost", {
      appLifecycle: quitEdge(asks, () => {
        answered.resolve(JSON.stringify(restored.served().landingDrafts));
      }),
    });
    onTestFinished(async () => {
      Reflect.deleteProperty(window, "runnerHost");
      draftRuntimeRegistry.resetForTesting();
      await restored.close();
    });
    restored.startWith(
      {
        firstRead: Promise.resolve(),
        laterRead: () => Promise.resolve(),
        localHostId: Promise.resolve(null),
        keepsTabs: true,
      },
      <SignedInShell>
        <QuitInterceptBridge />
      </SignedInShell>,
    );
    signIn();
    await restored.accountAgreed();
    await restored.firstLoadDone();
    const draftId = useLandingDraftStore.getState().createDraft(null);
    const typing = draftRuntimeRegistry.attach(draftId);
    if (typing === null) throw new Error("the start page has no draft");

    act(() => {
      typing.setSnapshot(
        {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "typed before quitting" }],
            },
          ],
        },
        null,
      );
      for (const ask of asks) ask({ requestId: "quit-1" });
    });

    expect(await answered.promise).toContain("typed before quitting");
  });
});
