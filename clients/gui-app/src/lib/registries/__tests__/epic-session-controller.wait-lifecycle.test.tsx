/**
 * The pause on the pool's sending ends while the window is leaving or the
 * machine is away, and does not begin again until it is back. The registry,
 * controller, stores and workers are the app's own; only the servers' frames,
 * the page's visibility and its pagehide and pageshow edges are scripted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  documentParagraphs,
  useWaitRigHooks,
  type WaitRig,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  keyAll,
  keyWords,
  openAllOnPool,
  sendFirstBatch,
  setTaskLanes,
} from "@/lib/registries/test-support/epic-session-wait-rig-more";

let visibility: DocumentVisibilityState = "visible";
function setVisibility(next: DocumentVisibilityState): void {
  visibility = next;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

describe("the pause on the pool's sending, while the document hides and the page leaves", () => {
  useWaitRigHooks();
  beforeEach(() => {
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibility,
    );
  });
  afterEach(() => {
    act(() => {
      window.dispatchEvent(new Event("pageshow"));
    });
  });

  const noChange = () => undefined;

  /** The pool answered the first batch; the computer is seeded and behind. */
  async function openPausedReturn(name: string, beforeReturn: () => void) {
    const rig = await openAllOnPool(name, 1);
    const { artifactId } = rig.documents[0];
    const word = keyWords();
    await sendFirstBatch(rig, word);
    beforeReturn();
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, artifactId);
    await rig.poolAnswers(artifactId);
    return { rig, artifactId, word, computer };
  }

  /** One key typed now, and how many updates the pool is sent for it. */
  async function keyAndCountSent(
    rig: WaitRig,
    artifactId: string,
    word: () => string,
  ): Promise<number> {
    keyAll(rig, word);
    await rig.flush();
    return rig.poolTakes(artifactId);
  }

  async function expectSendsAndSaves(
    rig: WaitRig,
    artifactId: string,
    word: () => string,
  ): Promise<void> {
    expect(await keyAndCountSent(rig, artifactId, word), "sent").toBe(1);
    await rig.poolAnswers(artifactId);
    await waitFor(() => expect(rig.hasUnsyncedEdits()).toBe(false));
    expect(documentParagraphs(artifactId, rig.doc(artifactId).poolDoc)).toEqual(
      rig.shown(artifactId),
    );
  }

  it("holds the person's words while the window is shown, as a normal return does", async () => {
    const { rig, artifactId, word } = await openPausedReturn("shown", noChange);
    expect(await keyAndCountSent(rig, artifactId, word), "held").toBe(0);
    expect(rig.hasUnsyncedEdits()).toBe(true);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
  });

  it.each(["hidden", "pagehide"] as const)(
    "an active pause releases held words on %s and the pool answers them",
    async (event) => {
      const { rig, artifactId, word } = await openPausedReturn(
        event + "-active",
        noChange,
      );
      keyAll(rig, word);
      await rig.flush();
      expect(rig.poolTakes(artifactId), "held while shown").toBe(0);

      if (event === "hidden") setVisibility("hidden");
      else
        act(() => {
          window.dispatchEvent(new Event("pagehide"));
        });
      await rig.flush();
      expect(rig.poolTakes(artifactId), "sent once hidden").toBe(1);
      await rig.poolAnswers(artifactId);
      await waitFor(() => expect(rig.hasUnsyncedEdits()).toBe(false));
      expect(
        documentParagraphs(artifactId, rig.doc(artifactId).poolDoc),
      ).toEqual(rig.shown(artifactId));
      expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    },
  );

  it("releases a paused pool editor immediately when the returning computer refuses its task lane", async () => {
    const { rig, artifactId, word, computer } = await openPausedReturn(
      "computer-refusal",
      noChange,
    );
    expect(await keyAndCountSent(rig, artifactId, word)).toBe(0);

    const status = computer.session.status;
    if (status === null) throw new Error("expected the computer status lane");
    act(() => {
      status.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "INCOMPATIBLE",
            reason: "The computer cannot serve the task status lane",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
    });
    await rig.flush();
    expect(rig.presentation()).toMatchObject({
      kind: "ready",
      targetHostId: POOL_HOST_ID,
    });
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.poolTakes(artifactId)).toBe(1);
    await rig.poolAnswers(artifactId);
    await expectSendsAndSaves(rig, artifactId, word);
    expect(rig.spy.sessions).toHaveLength(3);
  });

  it("releases a paused pool editor as soon as the computer loses its task proofs", async () => {
    const { rig, artifactId, word, computer } = await openPausedReturn(
      "computer-proofs-lost",
      noChange,
    );
    expect(await keyAndCountSent(rig, artifactId, word)).toBe(0);

    setTaskLanes(rig, computer.index, "reconnecting");
    await rig.flush();
    expect(rig.poolTakes(artifactId)).toBe(1);
    await rig.poolAnswers(artifactId);
    await expectSendsAndSaves(rig, artifactId, word);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
    expect(rig.spy.sessions).toHaveLength(3);
  });

  it("the pool's sending is not paused for a return that begins while the document is hidden, and is when it is shown again", async () => {
    const { rig, artifactId, word } = await openPausedReturn(
      "hidden-first",
      () => setVisibility("hidden"),
    );
    await expectSendsAndSaves(rig, artifactId, word);

    setVisibility("visible");
    keyAll(rig, word);
    await rig.flush();
    expect(rig.poolTakes(artifactId), "paused again").toBe(0);
  });

  it("a page that left before the wait was created is not paused for, until it is shown again", async () => {
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    const { rig, artifactId, word } = await openPausedReturn(
      "pagehide-first",
      noChange,
    );
    await expectSendsAndSaves(rig, artifactId, word);

    act(() => {
      window.dispatchEvent(new Event("pageshow"));
    });
    keyAll(rig, word);
    await rig.flush();
    expect(rig.poolTakes(artifactId), "paused again").toBe(0);
  });
});
