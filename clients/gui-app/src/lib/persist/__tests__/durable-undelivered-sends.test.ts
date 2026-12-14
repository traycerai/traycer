import {
  USER,
  SENDS,
  STAGES,
  HANDOFFS,
  SANDBOX_HOST,
  COMPOSER_SURFACE,
  HASH,
  TARGET,
  IMAGE_CONTENT,
  openWindow,
  handSend,
  created,
  claim,
  dispatchFor,
  handoffFor,
  recordKey,
  seedLegacyHandoff,
  stored,
  SwitchableFs,
  prepareLegacyImportRetry,
  start,
  connect,
} from "./durable-undelivered-sends.fixture";

/// <reference types="node" />
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { UNDELIVERED_SEND_TOMBSTONE } from "@traycer-clients/shared/undelivered-sends-operations";
import {
  nodeUndeliveredSendsFs,
  type UndeliveredSendsFs,
} from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { StagedSandboxTarget } from "@/stores/composer/staged-sandbox-store";

const RESTING_TARGET: StagedSandboxTarget = {
  kind: "existing",
  hostId: SANDBOX_HOST,
  sandboxId: "sbx-1",
  name: "build-box",
  configuration: { kind: "personal" },
  verb: "resume",
};

describe("undelivered sends on the desktop", () => {
  it("continues the same run when main refuses the first write that marks a listed sandbox seen", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const renderer = await openWindow(main, "w1");
    const id = handSend(renderer, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    const owner = renderer.ownership.holdPendingSandboxSendOwnership(id);
    const port = await import("@/lib/persist/undelivered-sends-port");
    const bridge = main.bridgeFor("w1");
    let refused = false;
    port.installDesktopUndeliveredSends({
      onChange: (handler) => bridge.onChange(handler),
      call(request) {
        if (
          !refused &&
          request.kind === "write" &&
          request.writes.some(
            (write) =>
              write.kind === "put" &&
              write.key === recordKey(SENDS, id) &&
              write.value.includes('"rowSeen":true'),
          )
        ) {
          refused = true;
          return { kind: "unavailable", reason: "write failed" };
        }
        return bridge.call(request);
      },
    });
    const { runStagedSandbox } =
      await import("@/lib/sandboxes/staged-sandbox-run");
    const { harness } =
      await import("@/lib/sandboxes/__tests__/staged-sandbox-run-harness");
    const { auth, deps, directory } = harness({}, true, 1_000_000);
    const surface = renderer.pending.pendingSendSurfaceKey(id);
    const release = renderer.staged.holdHandoffOwner(
      surface,
      null,
      renderer.staged.ownerGoneOnUnmount,
    );
    try {
      await owner.ready;
      await runStagedSandbox(
        surface,
        false,
        { taskId: null, resume: false },
        { ...deps, userId: USER },
      );
      expect(refused).toBe(true);
      expect(auth.requests).toHaveLength(1);
      expect(renderer.staged.readStagedSandbox(surface)?.phase).toBe("handoff");
      expect(
        renderer.pending.usePendingSandboxSendStore.getState().sends[id]
          .createdSandbox?.rowSeen,
      ).toBe(true);
    } finally {
      release();
      owner.release();
      directory.dispose();
    }
  });

  it("says a Send was not saved while main cannot list stages, keeps it, and accepts it once main can", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const renderer = await openWindow(main, "w1");
    const port = await import("@/lib/persist/undelivered-sends-port");
    const bridge = main.bridgeFor("w1");
    let unavailable = true;
    port.installDesktopUndeliveredSends({
      onChange: (handler) => bridge.onChange(handler),
      call(request) {
        if (unavailable && request.kind === "list" && request.name === STAGES)
          return { kind: "unavailable", reason: "list failed" };
        return bridge.call(request);
      },
    });
    const stages = renderer.staged.useStagedSandboxStore;
    await stages.persist.rehydrate();
    expect(stages.persist.hasHydrated()).toBe(false);
    const { toast } = await import("sonner");
    const notices = toast.getHistory().length;

    expect(handSend(renderer, MESSAGE_CONTENT, true, 1_000)).toBeNull();

    expect(toast.getHistory().slice(notices)).toMatchObject([
      { title: "Your message couldn't be saved. Try again." },
    ]);
    // The composer keeps its stage, and nothing was half published.
    expect(renderer.staged.readStagedSandbox(COMPOSER_SURFACE)?.phase).toBe(
      "staged",
    );
    expect(
      renderer.pending.usePendingSandboxSendStore.getState().sends,
    ).toEqual({});
    unavailable = false;
    const id = handSend(renderer, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("The recovered store refused the send");
    expect(main.read(recordKey(SENDS, id))).toContain("fix the login bug");
  });

  it.each(["Open", "Send", "wake"] as const)(
    "keeps a composer action safe when main cannot list the queue at launch (%s)",
    async (press) => {
      const main = await start(null, nodeUndeliveredSendsFs);
      const renderer = await openWindow(main, "w1");
      const port = await import("@/lib/persist/undelivered-sends-port");
      const bridge = main.bridgeFor("w1");
      let unavailable = true;
      port.installDesktopUndeliveredSends({
        onChange: (handler) => bridge.onChange(handler),
        call(request) {
          if (unavailable && request.kind === "list" && request.name === STAGES)
            return { kind: "unavailable", reason: "list failed" };
          return bridge.call(request);
        },
      });
      const stages = renderer.staged.useStagedSandboxStore;
      await stages.persist.rehydrate();
      expect(stages.persist.hasHydrated()).toBe(false);
      const { startStagedTerminal } =
        await import("@/components/composer/use-staged-sandbox-send");
      const { newConversationSurfaceKey } =
        await import("@/stores/host/surface-host-selection-store");
      const { useNewConversationModalStore } =
        await import("@/stores/epics/new-conversation-modal-store");
      const { useNewConversationReturnedSandbox } =
        await import("@/hooks/sandboxes/use-returned-sandbox-stage");
      const { renderHook } = await import("@testing-library/react/pure");
      const surface = newConversationSurfaceKey("epic-1");
      const key = "accepted-before-reload";
      if (press === "wake") stages.getState().stage(surface, RESTING_TARGET);
      else {
        const modal = useNewConversationModalStore.getState();
        modal.setContent("epic-1", MESSAGE_CONTENT);
        modal.setReturnedSandbox("epic-1", {
          target: TARGET,
          clientRequestId: key,
        });
      }
      const view = renderHook(() =>
        useNewConversationReturnedSandbox("epic-1", null),
      );
      try {
        unavailable = press === "wake";
        if (press === "Send") {
          const id = renderer.handing.handPendingSandboxSend({
            fromSurfaceKey: surface,
            epicId: "epic-1",
            request: { kind: "chat", parentId: null, placement: null },
            content: MESSAGE_CONTENT,
            text: "fix the login bug",
            settings: PICKED_SETTINGS,
            epicConfirmed: true,
            now: 1_000,
          });
          if (id === null) throw new Error("Send was refused");
          expect(
            renderer.staged.readStagedSandbox(
              renderer.pending.pendingSendSurfaceKey(id),
            )?.clientRequestId,
          ).toBe(key);
        } else {
          const begun: Array<string | null> = [];
          expect(
            startStagedTerminal(surface, (fresh) => {
              begun.push(stages.getState().begin(surface, fresh, 1_000, false));
            }).kind,
          ).toBe("taken");
          expect(begun).toEqual([press === "wake" ? expect.any(String) : key]);
          expect(renderer.staged.readStagedSandbox(surface)?.phase).toBe(
            "creating",
          );
        }
      } finally {
        view.unmount();
      }
    },
  );

  it("leaves Open terminal available if another send's retry cannot be read during begin", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const renderer = await openWindow(main, "w1");
    const id = handSend(renderer, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("The first send was refused");
    const store = renderer.staged.useStagedSandboxStore.getState();
    store.stage(COMPOSER_SURFACE, RESTING_TARGET);
    const port = await import("@/lib/persist/undelivered-sends-port");
    const bridge = main.bridgeFor("w1");
    let unavailable = true;
    port.installDesktopUndeliveredSends({
      onChange: (handler) => bridge.onChange(handler),
      call(request) {
        if (
          unavailable &&
          request.kind === "get" &&
          request.key ===
            recordKey(
              STAGES,
              "retry-request:" + renderer.pending.pendingSendSurfaceKey(id),
            )
        ) {
          unavailable = false;
          return { kind: "unavailable", reason: "read failed" };
        }
        return bridge.call(request);
      },
    });
    expect(store.begin(COMPOSER_SURFACE, false, 2_000, false)).toBeNull();
    expect(renderer.staged.readStagedSandbox(COMPOSER_SURFACE)?.phase).toBe(
      "staged",
    );
    expect(store.begin(COMPOSER_SURFACE, false, 3_000, false)).not.toBeNull();
  });

  it("saves Open in main before starting and reuses the key after a Chromium wipe", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const first = await openWindow(main, "w1");
    const { startStagedTerminal } =
      await import("@/components/composer/use-staged-sandbox-send");
    const store = first.staged.useStagedSandboxStore.getState();
    store.stage(COMPOSER_SURFACE, TARGET);
    const keys: Array<string | null> = [];
    startStagedTerminal(COMPOSER_SURFACE, (fresh) => {
      const saved = first.staged.savedComposerCreate(COMPOSER_SURFACE, null);
      expect(saved?.openTerminal).toBe(true);
      const key = store.begin(COMPOSER_SURFACE, fresh, 1000, false);
      expect(key).toBe(saved?.clientRequestId);
      keys.push(key);
    });
    localStorage.clear();
    await main.close();
    const second = await openWindow(
      await start(main.directory, nodeUndeliveredSendsFs),
      "w1",
    );
    const after = await import("@/components/composer/use-staged-sandbox-send");
    second.staged.useStagedSandboxStore
      .getState()
      .stage(COMPOSER_SURFACE, TARGET);
    after.startStagedTerminal(COMPOSER_SURFACE, (fresh) => {
      keys.push(
        second.staged.useStagedSandboxStore
          .getState()
          .begin(COMPOSER_SURFACE, fresh, 2000, false),
      );
    });
    expect(keys).toEqual([expect.any(String), keys[0]]);
  });

  it("wakes an existing resting sandbox on Open while main cannot list stages at launch", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const bridgeFor = main.bridgeFor.bind(main);
    main.bridgeFor = (windowId) => {
      const bridge = bridgeFor(windowId);
      return {
        onChange: (handler) => bridge.onChange(handler),
        call(request) {
          if (request.kind === "list" && request.name === STAGES)
            return { kind: "unavailable", reason: "list failed" };
          return bridge.call(request);
        },
      };
    };
    const renderer = await openWindow(main, "w1");
    const stages = renderer.staged.useStagedSandboxStore;
    expect(stages.persist.hasHydrated()).toBe(false);
    stages.getState().stage(COMPOSER_SURFACE, RESTING_TARGET);
    const { startStagedTerminal } =
      await import("@/components/composer/use-staged-sandbox-send");
    const { toast } = await import("sonner");
    const notices = toast.getHistory().length;
    const begun: Array<string | null> = [];
    expect(
      startStagedTerminal(COMPOSER_SURFACE, (fresh) => {
        begun.push(
          stages.getState().begin(COMPOSER_SURFACE, fresh, 1000, false),
        );
      }).kind,
    ).toBe("taken");
    expect(begun).toEqual([expect.any(String)]);
    expect(toast.getHistory().slice(notices)).toEqual([]);
  });

  it("refuses Open while main cannot list a saved Open at launch, then rejoins its key", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const first = await openWindow(main, "w1");
    const { startStagedTerminal } =
      await import("@/components/composer/use-staged-sandbox-send");
    first.staged.useStagedSandboxStore
      .getState()
      .stage(COMPOSER_SURFACE, TARGET);
    const keys: Array<string | null> = [];
    startStagedTerminal(COMPOSER_SURFACE, (fresh) => {
      keys.push(
        first.staged.useStagedSandboxStore
          .getState()
          .begin(COMPOSER_SURFACE, fresh, 1000, false),
      );
    });
    await main.close();
    const relaunched = await start(main.directory, nodeUndeliveredSendsFs);
    const bridgeFor = relaunched.bridgeFor.bind(relaunched);
    let unavailable = true;
    relaunched.bridgeFor = (windowId) => {
      const bridge = bridgeFor(windowId);
      return {
        onChange: (handler) => bridge.onChange(handler),
        call(request) {
          if (unavailable && request.kind === "list" && request.name === STAGES)
            return { kind: "unavailable", reason: "list failed" };
          return bridge.call(request);
        },
      };
    };
    const second = await openWindow(relaunched, "w1");
    const stages = second.staged.useStagedSandboxStore;
    expect(stages.persist.hasHydrated()).toBe(false);
    stages.getState().stage(COMPOSER_SURFACE, TARGET);
    const after = await import("@/components/composer/use-staged-sandbox-send");
    const open = (): string =>
      after.startStagedTerminal(COMPOSER_SURFACE, (fresh) => {
        keys.push(
          stages.getState().begin(COMPOSER_SURFACE, fresh, 2000, false),
        );
      }).kind;
    const { toast } = await import("sonner");
    const notices = toast.getHistory().length;
    expect(open()).toBe("refused");
    expect(toast.getHistory().slice(notices)).toMatchObject([
      { title: "Couldn't save your draft." },
    ]);
    unavailable = false;
    expect(open()).toBe("taken");
    expect(keys).toEqual([expect.any(String), keys[0]]);
  });

  it("refuses Open before taking the pick if main cannot verify the reservation", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const renderer = await openWindow(main, "w1");
    const port = await import("@/lib/persist/undelivered-sends-port");
    const bridge = main.bridgeFor("w1");
    const { startStagedTerminal } =
      await import("@/components/composer/use-staged-sandbox-send");
    renderer.staged.useStagedSandboxStore
      .getState()
      .stage(COMPOSER_SURFACE, TARGET);
    const before = renderer.staged.readStagedSandbox(COMPOSER_SURFACE);
    let verificationFailed = false;
    port.installDesktopUndeliveredSends({
      onChange: (handler) => bridge.onChange(handler),
      call(request) {
        if (
          !verificationFailed &&
          request.kind === "get" &&
          request.key.startsWith(recordKey(STAGES, "composer-create:"))
        ) {
          verificationFailed = true;
          return { kind: "unavailable", reason: "read failed" };
        }
        return bridge.call(request);
      },
    });
    const startRun = vi.fn();
    expect(startStagedTerminal(COMPOSER_SURFACE, startRun).kind).toBe(
      "refused",
    );
    expect(verificationFailed).toBe(true);
    expect(startRun).not.toHaveBeenCalled();
    expect(renderer.staged.readStagedSandbox(COMPOSER_SURFACE)).toBe(before);
    await renderer.staged.useStagedSandboxStore.persist.rehydrate();
    expect(
      renderer.staged.savedComposerCreate(COMPOSER_SURFACE, null),
    ).toBeNull();
  });

  it("does not start a terminal or take a new pick when main refuses the write", async () => {
    const fs = new SwitchableFs();
    const main = await start(null, fs);
    const renderer = await openWindow(main, "w1");
    const { startStagedTerminal } =
      await import("@/components/composer/use-staged-sandbox-send");
    renderer.staged.useStagedSandboxStore
      .getState()
      .stage(COMPOSER_SURFACE, TARGET);
    const startRun = vi.fn();
    fs.failWrites = true;
    const result = startStagedTerminal(COMPOSER_SURFACE, startRun);
    fs.failWrites = false;
    expect(result.kind).toBe("refused");
    expect(startRun).not.toHaveBeenCalled();
    expect(renderer.staged.readStagedSandbox(COMPOSER_SURFACE)).toMatchObject({
      openTerminal: false,
      phase: "staged",
      clientRequestId: null,
    });
  });

  it("wakes an existing resting sandbox on Open, as main does, when main refuses the write", async () => {
    const fs = new SwitchableFs();
    const main = await start(null, fs);
    const renderer = await openWindow(main, "w1");
    const { startStagedTerminal } =
      await import("@/components/composer/use-staged-sandbox-send");
    const stages = renderer.staged.useStagedSandboxStore;
    stages.getState().stage(COMPOSER_SURFACE, RESTING_TARGET);
    const begun: Array<string | null> = [];
    fs.failWrites = true;
    try {
      expect(
        startStagedTerminal(COMPOSER_SURFACE, (fresh) => {
          begun.push(
            stages.getState().begin(COMPOSER_SURFACE, fresh, 1_000, false),
          );
        }).kind,
      ).toBe("taken");
    } finally {
      fs.failWrites = false;
    }
    expect(begun).toEqual([expect.any(String)]);
    expect(renderer.staged.readStagedSandbox(COMPOSER_SURFACE)).toMatchObject({
      openTerminal: true,
      phase: "creating",
    });
  });

  it.each(["picking it", "Settings' Open terminal"] as const)(
    "wakes an existing sandbox after %s while main refuses to retire the draft's hidden saved Open, which stays retired",
    async (press) => {
      const fs = new SwitchableFs();
      const main = await start(null, fs);
      const first = await openWindow(main, "w1");
      const { startStagedTerminal } =
        await import("@/components/composer/use-staged-sandbox-send");
      const { composerSurfaceKey } =
        await import("@/stores/host/surface-host-selection-store");
      const surface = composerSurfaceKey("w1");
      const earlier = first.staged.useStagedSandboxStore;
      earlier.getState().stage(surface, TARGET);
      const hidden: Array<string | null> = [];
      startStagedTerminal(surface, (fresh) => {
        hidden.push(earlier.getState().begin(surface, fresh, 1000, false));
      });
      expect(hidden).toEqual([expect.any(String)]);
      await main.close();

      const relaunched = await start(main.directory, fs);
      const second = await openWindow(relaunched, "w1");
      const after =
        await import("@/components/composer/use-staged-sandbox-send");
      const stages = second.staged.useStagedSandboxStore;
      expect(
        second.staged.savedComposerCreate(surface, null)?.clientRequestId,
      ).toBe(hidden[0]);
      const { runStagedSandbox } =
        await import("@/lib/sandboxes/staged-sandbox-run");
      const { harness, NEW_HOST_ID, SANDBOX_ID } =
        await import("@/lib/sandboxes/__tests__/staged-sandbox-run-harness");
      const { useLandingPanelStore } =
        await import("@/stores/home/landing-panel-store");
      const row = {
        ...RESTING_TARGET,
        hostId: NEW_HOST_ID,
        sandboxId: SANDBOX_ID,
      };
      const run = harness({}, true, Date.now());
      const runs: Promise<void>[] = [];
      const wake = (fresh: boolean): void => {
        runs.push(
          runStagedSandbox(
            surface,
            fresh,
            { taskId: null, resume: false, press: true },
            { ...run.deps, userId: USER, windowSurfaceKey: () => surface },
          ),
        );
      };
      fs.failWrites = true;
      try {
        if (press === "picking it") {
          await stages.getState().pick(surface, row, row.hostId);
          expect(after.startStagedTerminal(surface, wake).kind).toBe("taken");
        } else {
          expect(after.startPickedTerminal(surface, row, wake).kind).toBe(
            "taken",
          );
        }
        const key = second.staged.readStagedSandbox(surface)?.clientRequestId;
        await Promise.all(runs);
        expect(key).toEqual(expect.any(String));
        expect(key).not.toBe(hidden[0]);
        expect(fs.rejectedWriteData.length).toBeGreaterThan(0);
        expect(run.auth.requests).toHaveLength(0);
        expect(run.wake).toHaveBeenCalledExactlyOnceWith(
          NEW_HOST_ID,
          "open-terminal",
        );
        expect(useLandingPanelStore.getState().terminalRequest?.hostId).toBe(
          NEW_HOST_ID,
        );
        expect(second.staged.readStagedSandbox(surface)).toBeNull();
        expect(second.staged.savedComposerCreate(surface, null)).toBeNull();
      } finally {
        fs.failWrites = false;
        run.directory.dispose();
      }

      // The next write main accepts retires the hidden Open there too.
      stages.getState().stage(surface, TARGET);
      await relaunched.close();
      const third = await openWindow(await start(main.directory, fs), "w1");
      expect(third.staged.savedComposerCreate(surface, null)).toBeNull();
    },
  );

  it("keeps a claimed send and its create key across a Chromium wipe and a relaunch", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const first = await openWindow(main, "w1");
    const id = handSend(first, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    const key = created(first, id);
    expect(key).not.toBeNull();
    expect(await claim(first, id, "chat-1")).toBe(true);

    // Chromium loses its storage, and the app restarts.
    localStorage.clear();
    await main.close();
    const relaunched = await start(main.directory, nodeUndeliveredSendsFs);
    const after = await openWindow(relaunched, "w1");

    const surface = after.pending.pendingSendSurfaceKey(id);
    expect(
      after.staged.useStagedSandboxStore.getState().bySurface[surface],
    ).toMatchObject({ clientRequestId: key, createdSandboxId: "sbx-1" });
    expect(
      after.pending.usePendingSandboxSendStore.getState().sends[id],
    ).toMatchObject({
      text: "fix the login bug",
      dispatch: { input: { chatId: "chat-1" } },
      delivery: null,
    });
    // The relaunched window replays that one claim, never a second identity.
    expect(after.pending.pendingSandboxSendWithdrawalState(id)).toBe("claimed");
    expect(await claim(after, id, "chat-2")).toBe(false);
  });

  it("saves the stage account on the first write before it publishes the send", async () => {
    const snapshots: string[] = [];
    const fs: UndeliveredSendsFs = {
      ...nodeUndeliveredSendsFs,
      rename(from, to) {
        nodeUndeliveredSendsFs.rename(from, to);
        const text = nodeUndeliveredSendsFs.readFile(to);
        if (text.includes(recordKey(STAGES, "pending-send:")))
          snapshots.push(text);
      },
    };
    const main = await start(null, fs);
    const window = await openWindow(main, "w1");
    const id = handSend(window, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");

    const published = z
      .object({
        body: z.object({ entries: z.record(z.string(), z.string()) }),
      })
      .parse(JSON.parse(snapshots[0] ?? "null")).body.entries;
    expect(published).not.toHaveProperty(recordKey(SENDS, id));
    const stage =
      published[recordKey(STAGES, window.pending.pendingSendSurfaceKey(id))];
    expect(JSON.parse(stage)).toMatchObject({
      userId: USER,
      target: TARGET,
    });
  });

  it("lets no stale window roll back another window's create key or claim", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const owner = await openWindow(main, "w1");
    const stale = await openWindow(main, "w2");
    const id = handSend(owner, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    const surface = owner.pending.pendingSendSurfaceKey(id);
    const firstKey = created(owner, id);
    expect(
      stale.staged.useStagedSandboxStore.getState().bySurface[surface],
    ).toMatchObject({ clientRequestId: firstKey });

    // A fresh create key and the claim, whose notices have not reached the
    // second window yet.
    main.hold("w2");
    const freshKey = owner.staged.useStagedSandboxStore
      .getState()
      .begin(surface, true, 2_000, false);
    expect(freshKey).not.toBeNull();
    owner.staged.useStagedSandboxStore.getState().report(surface, {
      phase: "handoff",
      createdSandboxId: "sbx-1",
      createdHostId: SANDBOX_HOST,
    });
    expect(await claim(owner, id, "chat-1")).toBe(true);

    // The second window writes its whole stage from what it last saw.
    const reloaded = new Promise<void>((resolve) => {
      const stop = stale.staged.useStagedSandboxStore.persist.onFinishHydration(
        () => {
          stop();
          resolve();
        },
      );
    });
    stale.staged.useStagedSandboxStore
      .getState()
      .report(surface, { step: "booting" });
    expect(
      stale.pending.usePendingSandboxSendStore.getState().holdStop(id),
    ).toBe(false);

    expect(stored(main, STAGES, surface)).toMatchObject({
      clientRequestId: freshKey,
    });
    expect(stored(main, SENDS, id)).toMatchObject({
      dispatch: { input: { chatId: "chat-1" } },
    });
    expect(stored(main, SENDS, id)?.stopRequested).toBeUndefined();
    // The refused window loads what main has.
    await reloaded;
    expect(
      stale.staged.useStagedSandboxStore.getState().bySurface[surface],
    ).toMatchObject({ clientRequestId: freshKey });
  });

  it("lets the removing window replace its observed handoff while refusing a stale update", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const writer = await openWindow(main, "w1");
    const original = handoffFor("epic-reused", "action-original");
    expect(writer.handoffs.registerInitialChatHandoff(original)).toBe(true);
    await writer.handoffs.useInitialChatHandoffStore.persist.rehydrate();
    expect(
      writer.handoffs.useInitialChatHandoffStore.getState().handoffs[
        `${USER}\x1fepic-reused`
      ],
    ).toMatchObject({ clientActionId: "action-original" });

    const stale = await openWindow(main, "w2");
    expect(
      stale.handoffs.useInitialChatHandoffStore.getState().handoffs[
        `${USER}\x1fepic-reused`
      ],
    ).toMatchObject({ clientActionId: "action-original" });

    main.hold("w2");
    writer.handoffs.useInitialChatHandoffStore.persist.clearStorage();
    const key = recordKey(HANDOFFS, `${USER}\x1fepic-reused`);
    expect(main.read(key)).toBe(UNDELIVERED_SEND_TOMBSTONE);
    expect(
      stale.handoffs.useInitialChatHandoffStore
        .getState()
        .markFailed(
          { hostId: original.hostId, userId: USER, epicId: original.epicId },
          "late failure",
        ),
    ).toBe(true);
    expect(main.read(key)).toBe(UNDELIVERED_SEND_TOMBSTONE);

    const replacement = handoffFor("epic-reused", "action-replacement");
    expect(writer.handoffs.registerInitialChatHandoff(replacement)).toBe(true);
    expect(stored(main, HANDOFFS, `${USER}\x1fepic-reused`)).toMatchObject({
      clientActionId: "action-replacement",
    });
  });

  it("gives exactly one of two racing windows the claim", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const first = await openWindow(main, "w1");
    const second = await openWindow(main, "w2");
    const id = handSend(first, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    created(first, id);
    main.hold("w1");
    main.hold("w2");
    const sendRecordKey = recordKey(SENDS, id);
    const initialRecord = main.read(sendRecordKey);
    if (initialRecord === null) throw new Error("send was not stored");
    const windowsThatWrote = new Set<string>();
    const callMain = main.store.call.bind(main.store);
    // Each renderer decides from the same pre-claim record before its first
    // write; main still handles both writes and their read-backs normally.
    const mainCall = vi
      .spyOn(main.store, "call")
      .mockImplementation((request, caller) => {
        if (request.kind === "write" && caller.windowId !== null)
          windowsThatWrote.add(caller.windowId);
        const result = callMain(request, caller);
        if (
          request.kind === "get" &&
          request.key === sendRecordKey &&
          caller.windowId !== null &&
          !windowsThatWrote.has(caller.windowId) &&
          result.response.kind === "value"
        )
          return {
            ...result,
            response: { ...result.response, value: initialRecord },
          };
        return result;
      });

    const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: undefined,
    });
    const bothReady = Promise.withResolvers<void>();
    let readyCount = 0;
    const claimAtBarrier = async (
      window: typeof first,
      chatId: string,
    ): Promise<boolean> => {
      const ownership = window.ownership.holdPendingSandboxSendOwnership(id);
      await ownership.ready;
      readyCount += 1;
      if (readyCount === 2) bothReady.resolve();
      await bothReady.promise;
      try {
        return window.pending.usePendingSandboxSendStore
          .getState()
          .beginDispatch(id, dispatchFor(chatId));
      } finally {
        ownership.release();
      }
    };

    try {
      const claims = await Promise.all([
        claimAtBarrier(first, "chat-1"),
        claimAtBarrier(second, "chat-2"),
      ]);
      expect([...windowsThatWrote].sort()).toEqual(["w1", "w2"]);
      expect(claims.filter(Boolean)).toHaveLength(1);
      expect(stored(main, SENDS, id)).toMatchObject({
        dispatch: { input: { chatId: claims[0] ? "chat-1" : "chat-2" } },
      });
    } finally {
      if (originalLocks === undefined)
        Reflect.deleteProperty(navigator, "locks");
      else Object.defineProperty(navigator, "locks", originalLocks);
      mainCall.mockRestore();
    }
  });

  it("imports Local Storage once, and never a copy left behind", async () => {
    const legacy = pendingSend({ id: "legacy-1", userId: USER });
    const handoffKey = `${USER}\x1fepic-legacy`;
    const seedLocalStorage = (text: string): void => {
      localStorage.setItem(
        SENDS,
        JSON.stringify({
          state: { sends: {} },
          version: 1,
          recordStorage: true,
        }),
      );
      localStorage.setItem(
        recordKey(SENDS, "legacy-1"),
        JSON.stringify({ ...legacy, text }),
      );
      localStorage.setItem(
        HANDOFFS,
        JSON.stringify({
          state: {
            handoffs: {
              [handoffKey]: {
                key: handoffKey,
                hostId: "host-a",
                userId: USER,
                epicId: "epic-legacy",
                chatId: "chat-legacy",
                status: "pending",
                content: MESSAGE_CONTENT,
                settings: PICKED_SETTINGS,
                worktreeIntent: null,
                placement: null,
                clientActionId: "action-legacy",
                messageId: "message-legacy",
                failureReason: null,
                createdAt: 1,
                updatedAt: 1,
              },
            },
          },
          version: 4,
        }),
      );
    };
    seedLocalStorage("sent before the upgrade");
    const main = await start(null, nodeUndeliveredSendsFs);
    const first = await openWindow(main, "w1");

    expect(
      first.pending.usePendingSandboxSendStore.getState().sends["legacy-1"],
    ).toMatchObject({ text: "sent before the upgrade" });
    expect(
      first.handoffs.useInitialChatHandoffStore.getState().handoffs[handoffKey],
    ).toMatchObject({ chatId: "chat-legacy" });
    expect(localStorage.getItem(recordKey(SENDS, "legacy-1"))).toBeNull();
    expect(localStorage.getItem(HANDOFFS)).toBeNull();

    // A copy that comes back is never read.
    seedLocalStorage("a stale copy");
    const second = await openWindow(main, "w2");
    expect(
      second.pending.usePendingSandboxSendStore.getState().sends["legacy-1"],
    ).toMatchObject({ text: "sent before the upgrade" });
    await main.close();
    const relaunched = await start(main.directory, nodeUndeliveredSendsFs);
    expect(stored(relaunched, SENDS, "legacy-1")).toMatchObject({
      text: "sent before the upgrade",
    });
  });

  it("imports the old handoff once the import index recovers in the same window", async () => {
    const retry = prepareLegacyImportRetry();
    const initial = await start(null, nodeUndeliveredSendsFs);
    await initial.close();
    const index = join(initial.directory, "import.json");
    await writeFile(index, "{unreadable");
    const id = seedLegacyHandoff();
    const main = await start(initial.directory, nodeUndeliveredSendsFs);
    const renderer = await openWindow(main, "w1");
    expect(
      renderer.handoffs.useInitialChatHandoffStore.getState().handoffs,
    ).toEqual({});
    expect(
      main.store.call({ kind: "get", key: HANDOFFS }, { windowId: null })
        .response.kind,
    ).toBe("unavailable");
    expect(localStorage.getItem(HANDOFFS)).toContain("message-legacy");

    await rm(index);
    main.clock.advance(30_000);
    await main.service.flush();
    await retry.finish();
    expect(
      renderer.handoffs.useInitialChatHandoffStore.getState().handoffs[id]
        ?.content,
    ).toEqual(MESSAGE_CONTENT);
    expect(localStorage.getItem(HANDOFFS)).toBeNull();
    expect(stored(main, HANDOFFS, id)).toMatchObject({
      content: MESSAGE_CONTENT,
    });
  });

  it("leaves an unreadable first-launch Local Storage handoff unmarked and imports it when readable", async () => {
    const retry = prepareLegacyImportRetry();
    const id = seedLegacyHandoff();
    const main = await start(null, nodeUndeliveredSendsFs);
    const getItem = localStorage.getItem.bind(localStorage);
    const read = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation((key) => {
        if (key === HANDOFFS) throw new Error("unreadable source");
        return getItem(key);
      });
    try {
      const renderer = await openWindow(main, "w1");
      expect(retry.remove).not.toHaveBeenCalledWith(HANDOFFS);
      expect(
        await main.service.importLegacy({
          family: "sends",
          scan: { kind: "status" },
        }),
      ).toMatchObject({ kind: "kept" });
      expect(main.read(HANDOFFS)).toBeNull();
      read.mockRestore();

      await retry.finish();
      expect(
        renderer.handoffs.useInitialChatHandoffStore.getState().handoffs[id]
          ?.content,
      ).toEqual(MESSAGE_CONTENT);
      expect(localStorage.getItem(HANDOFFS)).toBeNull();
      expect(stored(main, HANDOFFS, id)).toMatchObject({
        content: MESSAGE_CONTENT,
      });
    } finally {
      read.mockRestore();
    }
  });

  it("Clear local app state removes them; a refused clear keeps them", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const window = await openWindow(main, "w1");
    const id = handSend(window, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    await main.close();

    // The ledger cannot be read, so main refuses the clear.
    await writeFile(join(main.directory, "import.json"), "{ not json");
    const refusing = await start(main.directory, nodeUndeliveredSendsFs);
    const blocked = await openWindow(refusing, "w1");
    await blocked.preferences.openDesktopPreferences(connect(refusing));
    await expect(
      blocked.wipe.clearAllPersistedStores({ hostClear: null }),
    ).rejects.toThrow();
    await refusing.close();
    await rm(join(main.directory, "import.json"));

    const kept = await start(main.directory, nodeUndeliveredSendsFs);
    expect(stored(kept, SENDS, id)).not.toBeNull();
    const clearing = await openWindow(kept, "w1");
    await clearing.preferences.openDesktopPreferences(connect(kept));
    await clearing.wipe.clearAllPersistedStores({ hostClear: null });
    expect(stored(kept, SENDS, id)).toBeNull();
    await kept.close();

    const reopened = await start(main.directory, nodeUndeliveredSendsFs);
    expect(stored(reopened, SENDS, id)).toBeNull();
    expect(stored(reopened, STAGES, `pending-send:${id}`)).toBeNull();
  });

  it("follows another window's handoff, so a side chat in that epic starts", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const first = await openWindow(main, "w1");
    const second = await openWindow(main, "w2");
    expect(
      first.handoffs.registerInitialChatHandoff(
        handoffFor("epic-1", "action-1"),
      ),
    ).toBe(true);
    expect(
      Object.values(
        second.handoffs.useInitialChatHandoffStore.getState().handoffs,
      ),
    ).toMatchObject([{ clientActionId: "action-1" }]);

    expect(
      second.handoffs.registerInitialChatHandoff(
        handoffFor("epic-1", "action-2"),
      ),
    ).toBe(true);
    expect(
      Object.values(
        first.handoffs.useInitialChatHandoffStore.getState().handoffs,
      ),
    ).toMatchObject([{ clientActionId: "action-2" }]);
  });

  it("empties every window's handoffs on a clear, and the next one is saved", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const first = await openWindow(main, "w1");
    const second = await openWindow(main, "w2");
    first.handoffs.registerInitialChatHandoff(handoffFor("epic-1", "action-1"));

    await first.preferences.openDesktopPreferences(connect(main));
    await first.wipe.clearAllPersistedStores({ hostClear: null });

    expect(
      second.handoffs.useInitialChatHandoffStore.getState().handoffs,
    ).toEqual({});
    expect(
      second.handoffs.registerInitialChatHandoff(
        handoffFor("epic-2", "action-2"),
      ),
    ).toBe(true);
  });

  it("creates and sends nothing for a message main did not save", async () => {
    const fs = new SwitchableFs();
    const main = await start(null, fs);
    const window = await openWindow(main, "w1");
    fs.failWrites = true;

    expect(handSend(window, MESSAGE_CONTENT, true, 1_000)).toBeNull();
    // The composer keeps its stage; nothing was handed.
    expect(
      window.staged.useStagedSandboxStore.getState().bySurface[
        COMPOSER_SURFACE
      ],
    ).toMatchObject({ target: TARGET });
    expect(window.pending.usePendingSandboxSendStore.getState().sends).toEqual(
      {},
    );
    expect(
      window.handoffs.registerInitialChatHandoff(
        handoffFor("epic-2", "action-2"),
      ),
    ).toBe(false);
    expect(
      window.handoffs.useInitialChatHandoffStore.getState().handoffs,
    ).toEqual({});

    fs.failWrites = false;
    const id = handSend(window, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    const surface = window.pending.pendingSendSurfaceKey(id);
    const handedKey = stored(main, STAGES, surface)?.clientRequestId;
    fs.failWrites = true;
    // No create may name a key main did not save.
    expect(
      window.staged.useStagedSandboxStore
        .getState()
        .begin(surface, true, 2_000, false),
    ).toBeNull();
    expect(stored(main, STAGES, surface)?.clientRequestId).toBe(handedKey);

    fs.failWrites = false;
    const createdKey = created(window, id);
    expect(createdKey).not.toBeNull();
    expect(stored(main, STAGES, surface)).toMatchObject({
      clientRequestId: createdKey,
      phase: "handoff",
      createdSandboxId: "sbx-1",
      createdHostId: SANDBOX_HOST,
      failure: null,
    });
    expect(
      window.staged.useStagedSandboxStore.getState().bySurface[surface],
    ).toMatchObject({
      phase: "handoff",
      createdSandboxId: "sbx-1",
      createdHostId: SANDBOX_HOST,
      failure: null,
    });

    const rejectedWritesBeforeDispatch = fs.rejectedWriteData.length;
    fs.failWrites = true;
    expect(await claim(window, id, "chat-1")).toBe(false);
    const rejectedDispatches = fs.rejectedWriteData
      .slice(rejectedWritesBeforeDispatch)
      .flatMap((data) => {
        const envelope = z
          .object({
            body: z.object({ entries: z.record(z.string(), z.string()) }),
          })
          .parse(JSON.parse(data));
        const sendKey = recordKey(SENDS, id);
        if (!Object.hasOwn(envelope.body.entries, sendKey)) return [];
        const serializedSend = envelope.body.entries[sendKey];
        const send = z
          .object({ dispatch: z.unknown() })
          .loose()
          .parse(JSON.parse(serializedSend));
        return [send.dispatch];
      });
    expect(rejectedDispatches).toContainEqual(dispatchFor("chat-1"));
    fs.failWrites = false;
    await main.close();
    const relaunched = await start(main.directory, nodeUndeliveredSendsFs);
    expect(stored(relaunched, SENDS, id)).toMatchObject({ dispatch: null });
  });

  it("does not bring an ordinary composer Send's stage back after a relaunch", async () => {
    const fs = new SwitchableFs();
    const main = await start(null, fs);
    const window = await openWindow(main, "w1");
    window.staged.useStagedSandboxStore
      .getState()
      .stage(COMPOSER_SURFACE, TARGET);
    const staged = window.staged.readStagedSandbox(COMPOSER_SURFACE);
    if (staged === null) throw new Error("nothing staged");

    expect(
      window.staged.takeComposerStage(COMPOSER_SURFACE, staged, false, {
        sendTaken: true,
      }),
    ).toBe(true);
    expect(
      window.staged.useStagedSandboxStore
        .getState()
        .begin(COMPOSER_SURFACE, false, 1_000, false),
    ).not.toBeNull();

    await main.close();
    const relaunched = await openWindow(
      await start(main.directory, nodeUndeliveredSendsFs),
      "w2",
    );
    expect(
      Object.keys(relaunched.staged.useStagedSandboxStore.getState().bySurface),
    ).toEqual([]);
  });

  it("refuses a first message's handoff when main can neither prove its save nor put it back", async () => {
    // The next folder sync fails after its rename landed, and so does the
    // rollback's write; every later call works.
    let fault: "idle" | "sync" | "rollback" = "idle";
    const fs: UndeliveredSendsFs = {
      ...nodeUndeliveredSendsFs,
      writeFile(path, data) {
        if (fault === "rollback") {
          fault = "idle";
          throw Object.assign(new Error("EIO"), { code: "EIO" });
        }
        nodeUndeliveredSendsFs.writeFile(path, data);
      },
      syncDirectory(path) {
        if (fault === "sync") {
          fault = "rollback";
          throw Object.assign(new Error("EIO"), { code: "EIO" });
        }
        nodeUndeliveredSendsFs.syncDirectory(path);
      },
    };
    const main = await start(null, fs);
    const window = await openWindow(main, "w1");
    expect(
      window.handoffs.registerInitialChatHandoff(
        handoffFor("epic-saved", "action-saved"),
      ),
    ).toBe(true);
    const heard: string[] = [];
    main.bridgeFor("w2").onChange((keys) => heard.push(...keys));
    const key = recordKey(HANDOFFS, `${USER}\x1fepic-unproven`);

    fault = "sync";
    expect(
      window.handoffs.registerInitialChatHandoff(
        handoffFor("epic-unproven", "action-unproven"),
      ),
    ).toBe(false);
    expect(fault).toBe("idle");
    // Main serves the change it could not prove, and the other window hears it.
    expect(main.read(key)).not.toBeNull();
    expect(heard).toEqual([key]);
  });

  it("tells a writer when main could neither save nor put back its change", async () => {
    vi.resetModules();
    const port = await import("@/lib/persist/undelivered-sends-port");
    port.installDesktopUndeliveredSends({
      call: () => ({ kind: "undecided", reason: "not settled" }),
      onChange: () => ({ dispose: () => undefined }),
    });
    const write = (): unknown =>
      port.writeUndeliveredSends(
        [
          {
            kind: "put",
            key: recordKey(SENDS, "s1"),
            value: "{}",
            expected: null,
          },
        ],
        0,
      );
    expect(write).toThrow(port.UndeliveredSendsUndecidedError);
    // Every caller that builds nothing on an unsaved write builds nothing here.
    expect(write).toThrow(port.UndeliveredSendsUnavailableError);
  });

  it("does not publish stage or dispatch retry mailboxes while the desktop journal is unread", async () => {
    const fs = new SwitchableFs();
    fs.failRead = true;
    const main = await start(null, fs);
    await openWindow(main, "w1");
    const retryStorage = await import("@/lib/sandboxes/pending-stage-storage");

    try {
      expect(
        retryStorage.requestPendingStageRetry({
          name: STAGES,
          surfaceKey: "surface-1",
          userId: USER,
          clientRequestId: "request-1",
          sendId: "send-1",
          action: "retry-stage",
        }),
      ).toBeNull();
      expect(
        retryStorage.requestPendingDispatchRetry({
          id: "send-1",
          userId: USER,
          chatId: "chat-1",
          hostId: SANDBOX_HOST,
        }),
      ).toBeNull();
      fs.failRead = false;
      await main.service.flush();
      expect(stored(main, STAGES, "retry-request:surface-1")).toBeNull();
      expect(stored(main, SENDS, "retry-request:send-1")).toBeNull();
    } finally {
      await main.close();
    }
  });

  it("holds image collection while the sends cannot be read, then serves them", async () => {
    const first = await start(null, nodeUndeliveredSendsFs);
    const window = await openWindow(first, "w1");
    const id = handSend(window, IMAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    await first.close();

    const fs = new SwitchableFs();
    fs.failRead = true;
    const held = await start(first.directory, fs);
    const reopened = await openWindow(held, "w1");
    expect(() => reopened.budget.landingLiveImageRootHashes()).toThrow(
      reopened.budget.LandingImageRootsUnreadableError,
    );

    fs.failRead = false;
    held.clock.advance(1_000);
    expect(
      reopened.pending.usePendingSandboxSendStore.getState().sends[id],
    ).toMatchObject({ text: "fix the login bug" });
    expect(reopened.budget.landingLiveImageRootHashes().has(HASH)).toBe(true);
  });
});
