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
import {
  createMirroredDraftDeliveryHarness,
  address,
  composerDoc,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";

export function plainText(content: JsonContent | null | undefined): string {
  if (!content) return "";
  return (content.content ?? [])
    .map((paragraph) =>
      (paragraph.content ?? []).map((node) => node.text ?? "").join(""),
    )
    .join("\n");
}

export function textOf(renderer: Renderer): string {
  return plainText(
    renderer.composer.readComposerDraftSnapshot(address).content,
  );
}

export function typeInWindow(renderer: Renderer, text: string): void {
  renderer.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, composerDoc(text), {
      from: text.length + 1,
      to: text.length + 1,
    });
  renderer.composer.recordComposerAuthoredEdit(address);
}

export function makeComposerDraft(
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

export class SharedDraftHost {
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

  async attach(
    renderer: Renderer,
    windowId: string,
    cleanup: Array<() => void>,
  ) {
    // Each renderer has a separate module graph, including the negotiation registry.
    const { recordNegotiatedHostManifest, resetNegotiatedManifests } =
      await import("@traycer-clients/shared/host-transport/negotiated-manifest-registry");
    cleanup.push(resetNegotiatedManifests);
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
    cleanup.push(() => session.close());
    await subscribed.promise;
    return { session, stream };
  }
}

export function createSharedDraftRaceHarness() {
  const harness = createMirroredDraftDeliveryHarness();
  const createHost = (initial: DraftDocument | null, hostId: string) =>
    new SharedDraftHost(initial, hostId);

  async function preparePair(draftId: string) {
    const { main, ledger, renderer: w1 } = await harness.start();
    const host = createHost(
      makeComposerDraft(draftId, 1, "hello world", target.hostId),
      target.hostId,
    );
    const first = await host.attach(w1, "w1", harness.cleanup);
    const w2 = await harness.openRenderer(main, ledger, "w2");
    const second = await host.attach(w2, "w2", harness.cleanup);
    await main.flush();
    return { main, ledger, w1, w2, host, first, second };
  }

  return { harness, createHost, preparePair };
}
