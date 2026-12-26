import { expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { hostRpcRegistry } from "@traycer/protocol/host";
import type {
  DraftDocument,
  DraftWrite,
} from "@traycer/protocol/host/drafts/schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { drivenDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { DRAFT_LIST_OPTIONS } from "@/lib/drafts/draft-capability";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { confirmTaskMessage } from "./chat-draft-send-recovery.fixture";
import {
  createMirroredDraftDeliveryHarness,
  address,
  composerDoc,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";

function plainText(content: JsonContent | null | undefined): string {
  if (!content) return "";
  return (content.content ?? [])
    .map((paragraph) =>
      (paragraph.content ?? []).map((node) => node.text ?? "").join(""),
    )
    .join("\n");
}

function textOf(renderer: Renderer): string {
  return plainText(
    renderer.composer.readComposerDraftSnapshot(address).content,
  );
}

function typeInWindow(renderer: Renderer, text: string): void {
  renderer.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, composerDoc(text), {
      from: text.length + 1,
      to: text.length + 1,
    });
  renderer.composer.recordComposerAuthoredEdit(address);
}

function makeComposerDraft(
  draftId: string,
  revision: number,
  text: string,
  hostId: string,
): DraftDocument {
  return {
    draftId,
    kind: "chat-composer",
    target: { ...address, blockId: null },
    revision,
    lastTouchedAt: revision * 10,
    workspace: null,
    supersedes: null,
    ownerHostId: hostId,
    origin: "own",
    adoption: { state: "adopted", hostId },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content: composerDoc(text),
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

class SharedDraftHost {
  readonly rows = new Map<string, DraftDocument>();
  readonly writes: Array<{
    readonly windowId: string;
    readonly expectedRevision: number | undefined;
    readonly text: string;
    readonly outcome: "conflict" | "saved";
  }> = [];
  private sequence = 1;
  private nextWrite: {
    readonly started: PromiseWithResolvers<void>;
    readonly release: PromiseWithResolvers<void>;
  } | null = null;

  private readonly tombstones = new Map<string, number>();
  private readonly storeId = crypto.randomUUID();
  offline = false;

  constructor(
    initial: DraftDocument | null,
    readonly hostId: string,
  ) {
    if (initial) this.rows.set(initial.draftId, initial);
  }

  remove(draftId: string) {
    const revision = (this.rows.get(draftId)?.revision ?? 0) + 1;
    this.tombstones.set(draftId, revision);
    this.rows.delete(draftId);
    this.sequence++;
    return {
      kind: "delete" as const,
      draftId,
      revision,
      hasBinaryPayload: false,
      storeSeq: this.sequence,
    };
  }

  replaceFromOtherDevice(draftId: string, text: string): DraftDocument {
    const previous = this.rows.get(draftId);
    if (previous === undefined) throw new Error("expected a live host draft");
    const next = makeComposerDraft(
      draftId,
      previous.revision + 1,
      text,
      this.hostId,
    );
    this.sequence += 1;
    this.rows.set(draftId, next);
    return next;
  }

  holdNextWrite(): {
    readonly started: Promise<void>;
    readonly release: () => void;
  } {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    this.nextWrite = { started, release };
    return { started: started.promise, release: () => release.resolve() };
  }

  async attach(renderer: Renderer, windowId: string) {
    // Each renderer has a separate module graph, including the negotiation registry.
    const { recordNegotiatedHostManifest, resetNegotiatedManifests } =
      await import("@traycer-clients/shared/host-transport/negotiated-manifest-registry");
    harness.cleanup.push(resetNegotiatedManifests);
    recordNegotiatedHostManifest(this.hostId, {
      "drafts.list": { major: 2, minor: 2 },
      "drafts.upsert": { major: 2, minor: 1 },
      "drafts.deleteChecked": { major: 1, minor: 0 },
    });

    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => crypto.randomUUID(),
      handlers: {},
    });
    messenger.setHandlerAtVersion(
      "drafts.list",
      DRAFT_LIST_OPTIONS.callerVersion,
      () => ({
        storeId: this.storeId,
        drafts: [...this.rows.values()],
        tombstones: [...this.tombstones].map(([draftId, revision]) => ({
          draftId,
          revision,
        })),
        snapshotSeq: this.sequence,
      }),
    );

    const handleWrite = async ({
      draft,
      expectedRevision,
    }: {
      draft: DraftWrite;
      expectedRevision?: number | undefined;
    }) => {
      const text =
        draft.kind === "chat-composer"
          ? plainText(draft.portable.content)
          : "<non-composer>";
      const held = this.nextWrite;
      this.nextWrite = null;
      if (held) {
        held.started.resolve();
        await held.release.promise;
      }
      if (this.offline) throw new Error("host offline");
      const deleted = this.tombstones.get(draft.draftId);
      if (deleted !== undefined)
        return {
          outcome: "deleted" as const,
          tombstone: { draftId: draft.draftId, revision: deleted },
        };
      const current = this.rows.get(draft.draftId);
      if (
        expectedRevision !== undefined &&
        (current?.revision ?? 0) !== expectedRevision
      ) {
        this.writes.push({
          windowId,
          expectedRevision,
          text,
          outcome: "conflict",
        });
        const latest = current;
        if (latest === undefined)
          throw new Error("conflicted draft disappeared");
        return { outcome: "conflict" as const, draft: latest };
      }
      const saved = makeComposerDraft(
        draft.draftId,
        (current?.revision ?? 0) + 1,
        text,
        this.hostId,
      );
      this.rows.set(saved.draftId, saved);
      this.sequence += 1;
      this.writes.push({
        windowId,
        expectedRevision,
        text,
        outcome: "saved",
      });
      return { draft: saved };
    };

    messenger.setHandlerAtVersion(
      "drafts.upsert",
      { major: 2, minor: 1 },
      handleWrite,
    );
    const entry = { ...mockLocalHostEntry, hostId: this.hostId };
    const client = new HostClient({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(new QueryClient()),
      findHostById: (id) => (id === this.hostId ? entry : null),
      messenger,
    });
    client.setRequestContext(
      createRequestContextFixture({
        identity: {
          userId: target.accountId,
          username: target.accountId,
          providerHandle: null,
        },
        origin: "renderer",
      }),
    );
    const subscribed = Promise.withResolvers<void>();
    const stream = drivenDraftStreamClient(subscribed.resolve);
    const session = renderer.mirror.acquireDraftMirrorSession({
      hostId: this.hostId,
      streamClient: stream.client,
      timing: { debounceMs: 60_000, maxWaitMs: 120_000, retryBackoffMs: 20 },
      client: client.createRequester(entry),
    });
    renderer.mirror.bindComposerDraftHost(address, this.hostId);
    harness.cleanup.push(() => session.close());
    await subscribed.promise;
    return { session, stream };
  }
}

const harness = createMirroredDraftDeliveryHarness();

async function preparePair(draftId: string) {
  const { main, ledger, renderer: w1 } = await harness.start();
  const host = new SharedDraftHost(
    makeComposerDraft(draftId, 1, "hello world", target.hostId),
    target.hostId,
  );
  const first = await host.attach(w1, "w1");
  const w2 = await harness.openRenderer(main, ledger, "w2");
  const second = await host.attach(w2, "w2");
  await main.flush();
  return { main, ledger, w1, w2, host, first, second };
}

it("merges a checked conflict into both windows when the sibling refreshes during the held write", async () => {
  const { main, w1, w2, host, first, second } =
    await preparePair("shared-race");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  expect(textOf(w2)).toBe("hello world locally");

  host.replaceFromOtherDevice("shared-race", "hello brave world");
  const heldConflict = host.holdNextWrite();
  const authorFlush = first.session.flush(["shared-race"]);
  await Promise.race([heldConflict.started, authorFlush]);
  await second.session.refresh();
  expect(host.writes).toHaveLength(0);
  const siblingFlush = second.session.flush(["shared-race"]);
  heldConflict.release();
  await Promise.all([authorFlush, siblingFlush]);
  await main.flush();
  expect(textOf(w1)).toBe("hello brave world locally");
  expect(textOf(w2)).toBe("hello brave world locally");
  expect(host.writes).toContainEqual({
    windowId: "w1",
    expectedRevision: 1,
    text: "hello world locally",
    outcome: "conflict",
  });
  expect(host.writes.filter((write) => write.outcome === "saved")).toEqual([
    {
      windowId: "w2",
      expectedRevision: 2,
      text: "hello brave world locally",
      outcome: "saved",
    },
  ]);
});

it("lets the sibling take over a projected edit after its author closes", async () => {
  const { main, ledger, w1, w2, host, first, second } =
    await preparePair("shared-takeover");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  expect(textOf(w2)).toBe("hello world locally");

  host.replaceFromOtherDevice("shared-takeover", "hello brave world");
  first.session.close();
  ledger.closeWindow("w1");
  main.closeWindow("w1");
  await second.session.refresh();
  await second.session.flush(["shared-takeover"]);
  await main.flush();

  expect(textOf(w2)).toBe("hello brave world locally");
  expect(host.writes.filter((write) => write.outcome === "saved")).toHaveLength(
    1,
  );
  expect(
    host.writes.filter((write) => write.outcome === "saved")[0],
  ).toMatchObject({
    windowId: "w2",
    expectedRevision: 2,
    text: "hello brave world locally",
  });
});

it("sends the merged projection immediately after the sibling lists the newer host revision", async () => {
  const { main, w1, w2, host, second } = await preparePair("shared-send");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  host.replaceFromOtherDevice("shared-send", "hello brave world");

  await second.session.refresh();
  await main.flush();
  expect(textOf(w2)).toBe("hello brave world locally");

  sendFromWindow(w2);
  await main.flush();

  expect(textOf(w2)).toBe("");
  expect(textOf(w1)).toBe("");
  expect(host.writes).toEqual([]);
});

it("keeps a second window from publishing the author's edit while its save is in flight", async () => {
  const { main, w1, w2, first, second, host } = await preparePair("pending");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  expect(textOf(w2)).toBe("hello world locally");
  const held = host.holdNextWrite();
  const authorFlush = first.session.flush(["pending"]);
  await Promise.race([held.started, authorFlush]);
  try {
    await second.session.refresh();
    expect(host.writes).toEqual([]);
  } finally {
    held.release();
    await authorFlush;
  }
  expect(host.writes).toEqual([
    {
      windowId: "w1",
      text: "hello world locally",
      expectedRevision: 1,
      outcome: "saved",
    },
  ]);
});

it("projects a streamed join before either window flushes", async () => {
  const { main, w1, w2, first, host } = await preparePair("on-stream");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  const draft = host.replaceFromOtherDevice("on-stream", "hello brave world");
  const changed = Promise.withResolvers<void>();
  const stop = w2.composer.useComposerDraftStore.subscribe(() => {
    if (w2.composer.readComposerDraftSnapshot(address).hostRevision === 2)
      changed.resolve();
  });
  harness.cleanup.push(stop);
  first.stream.emitFrame({
    kind: "upsert",
    hasBinaryPayload: false,
    storeSeq: 2,
    draftId: draft.draftId,
    revision: draft.revision,
    draft,
  });
  await changed.promise;
  expect(textOf(w1)).toBe("hello brave world locally");
  expect(textOf(w2)).toBe("hello brave world locally");
  expect(host.writes).toEqual([]);
});

it("joins an incoming host document delivered after the other window typed", async () => {
  const { main, w1, w2, host } = await preparePair("read-before-typing");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  const newer = host.replaceFromOtherDevice(
    "read-before-typing",
    "hello brave world",
  );
  await w2.mirror.applyIncomingDraftDocument(newer);
  await main.flush();
  expect(textOf(w2)).toBe("hello brave world locally");
  expect(textOf(w1)).toBe("hello brave world locally");
  expect(host.writes).toEqual([]);
});

it("schedules the surviving window's save when the author closes without another listing", async () => {
  const { main, ledger, w1, w2, first, second, host } =
    await preparePair("orphan");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  expect(textOf(w2)).toBe("hello world locally");
  first.session.close();
  ledger.closeWindow("w1");
  main.closeWindow("w1");
  await second.session.flush(null);
  expect(host.writes).toEqual([
    {
      windowId: "w2",
      expectedRevision: 1,
      text: "hello world locally",
      outcome: "saved",
    },
  ]);
});

function sendFromWindow(w2: Renderer) {
  const boxContent = w2.composer.readComposerDraftSnapshot(address).content;
  const dispatched = w2.session.handle.store.getState().sendMessage({
    content: sendable(boxContent),
    sender: { type: "user", userId: target.accountId },
    settings: PICKED_SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: {
      content: boxContent,
      browserAnnotations: [],
      ...w2.mirror.captureComposerDraftDeliveries(address, target.hostId),
    },
  });
  if (dispatched === null) throw new Error("expected a chat send");
  w2.composer.detachComposerDraftAfterDispatch(address);
  confirmTaskMessage(w2, dispatched.messageId);
}

it("saves a new edit from the other window after the author closes the tab", async () => {
  const { main, ledger, renderer: w1 } = await harness.start();
  const host = new SharedDraftHost(null, target.hostId);
  const first = await host.attach(w1, "w1");
  const w2 = await harness.openRenderer(main, ledger, "w2");
  const second = await host.attach(w2, "w2");
  typeInWindow(w1, "brand new unsaved draft");
  await main.flush();
  w1.mirror.unbindComposerDraftHost(address, target.hostId);
  await first.session.flush(null);
  await second.session.flush(null);
  expect(host.writes).toEqual([
    {
      windowId: "w2",
      text: "brand new unsaved draft",
      outcome: "saved",
      expectedRevision: 0,
    },
  ]);
});

it("saves an offline edit when only the other window reconnects to the task", async () => {
  const { main, host, w1, first, second } = await preparePair("offline");
  host.offline = true;
  typeInWindow(w1, "hello world while offline");
  await main.flush();
  await first.session.flush(["offline"]);
  w1.mirror.unbindComposerDraftHost(address, target.hostId);
  w1.mirror.releaseDraftMirrorSession(target.hostId);
  host.offline = false;
  await second.session.refresh();
  await second.session.flush(null);
  expect(host.writes).toEqual([
    {
      windowId: "w2",
      text: "hello world while offline",
      outcome: "saved",
      expectedRevision: 1,
    },
  ]);
});

it("saves on the destination computer when only the second window opens the moved task", async () => {
  const { main, w1, w2 } = await preparePair("move");
  const destination = new SharedDraftHost(null, "host-b");
  typeInWindow(w1, "hello moved only w2 open");
  await main.flush();
  w1.mirror.unbindComposerDraftHost(address, target.hostId);
  w1.mirror.releaseDraftMirrorSession(target.hostId);
  w2.mirror.unbindComposerDraftHost(address, target.hostId);
  const moved = await destination.attach(w2, "w2");
  await moved.session.flush(null);
  expect(destination.writes).toEqual([
    {
      windowId: "w2",
      text: "hello moved only w2 open",
      outcome: "saved",
      expectedRevision: 0,
    },
  ]);
});

it("shares one replacement after a remote deletion and clears it everywhere on send", async () => {
  const { main, ledger, w1, w2, host, first, second } =
    await preparePair("removed");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  host.remove("removed");
  await second.session.refresh();
  await first.session.refresh();
  await main.flush();
  await Promise.all([first.session.flush(null), second.session.flush(null)]);
  await main.flush();
  expect(textOf(w1)).toBe(" locally");
  expect(textOf(w2)).toBe(" locally");
  const id = w2.composer.readComposerDraftSnapshot(address).draftId;
  expect(id).not.toBe("removed");
  expect(w1.composer.readComposerDraftSnapshot(address).draftId).toBe(id);
  expect([...host.rows.keys()]).toEqual([id]);
  expect(host.writes.filter((write) => write.outcome === "saved")).toHaveLength(
    1,
  );
  const before = await harness.openRenderer(main, ledger, "w3");
  expect(textOf(before)).toBe(" locally");
  sendFromWindow(w2);
  await main.flush();
  expect(textOf(w1)).toBe("");
  expect(textOf(w2)).toBe("");
  const after = await harness.openRenderer(main, ledger, "w4");
  expect(textOf(after)).toBe("");
});

it("acknowledges the saved edit when the computer normalized its paragraph breaks", async () => {
  const { main, ledger, renderer: w1 } = await harness.start();
  const host = new SharedDraftHost(
    makeComposerDraft("leg-1", 2, "hello brave world", target.hostId),
    target.hostId,
  );
  w1.composer.useComposerDraftStore.setState({
    drafts: {
      [chatDraftKey(address)]: {
        ...w1.composer.readComposerDraftSnapshot(address),
        draftId: "leg-1",
        content: composerDoc("hello world locally"),
        hostRevision: 1,
        ownerHostId: target.hostId,
        origin: "own",
        generation: 1,
        syncedGeneration: 0,
      },
    },
  });
  w1.composer.recordComposerAuthoredEdit(address);
  await main.flush();

  const w2 = await harness.openRenderer(main, ledger, "w2");
  const second = await host.attach(w2, "w2");
  // The first flush installs the join. Save it and prove a later
  // flush has nothing left to send even after a round trip through main.
  await second.session.flush(["leg-1"]);
  expect(textOf(w2)).toBe("hello brave world\nhello world locally");
  await second.session.flush(["leg-1"]);
  await main.flush();
  const snapshot = w2.composer.readComposerDraftSnapshot(address);
  expect(snapshot.syncedGeneration).toBe(snapshot.generation);
  await second.session.flush(["leg-1"]);
  expect(host.writes.filter((write) => write.outcome === "saved")).toHaveLength(
    1,
  );
  expect(w2.composer.readComposerDraftSnapshot(address).hostRevision).toBe(3);
});

it("keeps an acknowledged join when its dirty desktop projection arrives late", async () => {
  const { main, w1, w2, host, second } = await preparePair("late");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  host.replaceFromOtherDevice("late", "hello brave world");
  await second.session.refresh();
  const store = w2.composer.useComposerDraftStore;
  const { partialize, merge } = store.persist.getOptions();
  if (!partialize || !merge) throw new Error("expected a persisted composer");
  const delayed = partialize(store.getState());
  expect(w2.composer.readComposerDraftSnapshot(address).hostRevision).toBe(2);
  await second.session.flush(["late"]);
  await main.flush();
  expect(w2.composer.readComposerDraftSnapshot(address).hostRevision).toBe(3);
  store.setState(merge(delayed, store.getState()));
  expect(w2.composer.readComposerDraftSnapshot(address).hostRevision).toBe(3);
  await second.session.flush(["late"]);
  expect(host.writes).toHaveLength(1);
});

it("removes the sent text from a shared edit on stream before either window flushes", async () => {
  const { main, w1, w2, host, second } = await preparePair("stream-delete");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  second.stream.emitFrame(host.remove("stream-delete"));
  await main.flush();
  expect(textOf(w2)).toBe(" locally");
  expect(textOf(w1)).toBe(" locally");
  expect(host.writes).toEqual([]);
});

it("releases a shared deleted draft with only local removals and lets the next edit start fresh", async () => {
  const { main, w1, w2, host, second } = await preparePair("no-additions");
  typeInWindow(w1, "hello");
  await main.flush();
  host.remove("no-additions");
  await second.session.refresh();
  await main.flush();
  expect(textOf(w1)).toBe("");
  expect(textOf(w2)).toBe("");
  expect(host.writes).toEqual([]);
  typeInWindow(w2, "new draft");
  await main.flush();
  const id = w2.composer.readComposerDraftSnapshot(address).draftId;
  if (!id) throw new Error("expected a new draft");
  expect(id).not.toBe("no-additions");
  await second.session.flush([id]);
  expect([...host.rows.keys()]).toEqual([id]);
});
