import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type DraftDocument,
  type DraftWrite,
  type DraftsDeleteForHostRequest,
  type DraftsDeleteForHostResponse,
  type DraftsListForHostRequest,
  type DraftsListForHostResponse,
  type DraftsSaveForHostRequest,
  type DraftsSaveForHostResponse,
} from "@traycer/protocol/host";
import type { HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

const SCOPE_ID = "scp_testdraftsscopeid000001";

interface CloudRow {
  readonly hostId: string;
  readonly document: DraftDocument;
}

/** The document the cloud stores for `write`, at `revision`. */
export function cloudDocumentFor(
  hostId: string,
  write: DraftWrite,
  revision: number,
): DraftDocument {
  return {
    ...write,
    revision,
    ownerHostId: hostId,
    origin: "own",
    adoption: { state: "adopted", hostId },
    publication: {
      status: "current",
      lastPublishedAt: 1,
      publishedRevision: revision,
      halted: null,
    },
  };
}

export function draftRpcError(
  code: HostRpcError["code"],
  method: string,
): HostRpcError {
  return new HostRpcError({
    code,
    message: `synthetic ${code}`,
    requestId: "fake-draft-cloud",
    method,
    fatalDetails: null,
  });
}

/**
 * The person's cloud drafts, as the pool serves them for a computer that keeps
 * none. A test replaces a handler to delay or refuse one call, and can still
 * answer it through `serve`.
 */
export class FakeDraftCloud {
  private readonly rows = new Map<string, CloudRow>();
  private readonly deleted = new Set<string>();
  readonly listings: DraftsListForHostRequest[] = [];
  readonly saves: DraftsSaveForHostRequest[] = [];
  readonly deletes: DraftsDeleteForHostRequest[] = [];
  readonly uploads: string[] = [];
  /** The pool's client, over the real routing and queueing. */
  readonly client: HostClient<HostRpcRegistry>;
  /** The surface client a host binding would hold. */
  readonly hostClient: HostClient<HostRpcRegistry>;

  readonly serve = {
    list: (request: DraftsListForHostRequest): DraftsListForHostResponse => {
      const held = new Map(
        request.held.map(({ draftId, revision }) => [draftId, revision]),
      );
      const live = [...this.rows.values()].filter(
        ({ hostId }) => hostId === request.hostId,
      );
      const unchanged = live.filter(
        ({ document }) => held.get(document.draftId) === document.revision,
      );
      return {
        scopeId: SCOPE_ID,
        drafts: live
          .filter((row) => !unchanged.includes(row))
          .map(({ document }) => document),
        unchanged: unchanged.map(({ document }) => document.draftId),
        tombstones: [...held.keys()]
          .filter((draftId) => this.deleted.has(draftId))
          .map((draftId) => ({ draftId, revision: 1_000 })),
        complete: true,
      };
    },
    save: (request: DraftsSaveForHostRequest): DraftsSaveForHostResponse => {
      const { draft, hostId } = request;
      if (this.deleted.has(draft.draftId))
        throw draftRpcError("DRAFT_ID_SPENT", "drafts.saveForHost");
      const stored = this.rows.get(draft.draftId)?.document;
      if ((stored?.revision ?? 0) !== draft.revision && stored !== undefined)
        return { outcome: "conflict", draft: stored, change: null };
      const document = cloudDocumentFor(hostId, draft, draft.revision + 1);
      this.rows.set(draft.draftId, { hostId, document });
      if (draft.supersedes !== null) this.remove(draft.supersedes);
      return { outcome: "saved", draft: document, change: null };
    },
    delete: (
      request: DraftsDeleteForHostRequest,
    ): DraftsDeleteForHostResponse => {
      const stored = this.rows.get(request.draftId)?.document;
      if (
        stored !== undefined &&
        request.expectedRevision !== null &&
        stored.revision !== request.expectedRevision
      )
        return { outcome: "conflict", draft: stored };
      this.remove(request.draftId);
      return { outcome: "deleted", change: null };
    },
  };

  handlers = {
    list: (
      request: DraftsListForHostRequest,
    ): DraftsListForHostResponse | Promise<DraftsListForHostResponse> =>
      this.serve.list(request),
    save: (
      request: DraftsSaveForHostRequest,
    ): DraftsSaveForHostResponse | Promise<DraftsSaveForHostResponse> =>
      this.serve.save(request),
    delete: (
      request: DraftsDeleteForHostRequest,
    ): DraftsDeleteForHostResponse | Promise<DraftsDeleteForHostResponse> =>
      this.serve.delete(request),
  };

  constructor(userId: string) {
    // The first plan a process settles stays: this file's build has a pool.
    settleProcessHostRpcTierPlan(poolEntry);
    this.hostClient = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (id) => (id === poolEntry.hostId ? poolEntry : null),
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => crypto.randomUUID(),
        handlers: {
          "drafts.listForHost": (params) => {
            this.listings.push(params);
            return this.handlers.list(params);
          },
          "drafts.saveForHost": (params) => {
            this.saves.push(params);
            return this.handlers.save(params);
          },
          "drafts.deleteForHost": (params) => {
            this.deletes.push(params);
            return this.handlers.delete(params);
          },
          "drafts.putBlob": ({ sha256 }) => {
            this.uploads.push(sha256);
            return { ok: true };
          },
        },
      }),
    });
    this.hostClient.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        identity: { userId, username: userId, providerHandle: null },
      }),
    );
    this.client = this.hostClient.createRequesterForHostId(POOL_HOST_ID);
  }

  /** A draft another device saved. */
  put(document: DraftDocument): void {
    this.rows.set(document.draftId, {
      hostId: document.ownerHostId,
      document,
    });
  }

  /** A draft deleted, here or elsewhere. Its id is never live again. */
  remove(draftId: string): void {
    this.rows.delete(draftId);
    this.deleted.add(draftId);
  }

  document(draftId: string): DraftDocument | null {
    return this.rows.get(draftId)?.document ?? null;
  }
}
