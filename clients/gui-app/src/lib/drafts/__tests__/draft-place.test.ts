/**
 * Where the drafts for a computer are kept, and which peer each call reaches.
 *
 * Real: `draftPlace`, the host clients' routing, the host directory and the
 * negotiated manifests. Faked: the pool's and the computer's draft methods.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type DraftWrite } from "@traycer/protocol/host";
import type { HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  CLOUD_DRAFT_STORE_ID,
  cloudSaveRefusal,
  draftPlace,
  type DraftPlace,
} from "@/lib/drafts/draft-place";
import {
  draftPlaceKind,
  rememberDraftPlace,
} from "@/lib/drafts/draft-place-kind";
import { isDraftsCapabilityMissing } from "@/lib/drafts/draft-capability";
import { composerDocument } from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  forgetDraftComputers,
  registerDraftComputers,
} from "@/lib/drafts/__tests__/draft-computers";
import {
  draftRpcError,
  FakeDraftCloud,
} from "@/lib/drafts/__tests__/fake-draft-cloud";
import { useAuthStore } from "@/stores/auth/auth-store";

const binding = vi.hoisted(() => ({ current: null as object | null }));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => binding.current,
}));
const build = vi.hoisted(() => ({ withoutPool: false }));
vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    return {
      ...original,
      readProcessHostRpcTierPlan: () =>
        build.withoutPool
          ? original.NO_POOL_HOST_RPC_TIER_PLAN
          : original.readProcessHostRpcTierPlan(),
    };
  },
);

const COMPUTER = "host-place-computer";
const OTHER_COMPUTER = "host-place-other";

/** The computer's own draft methods; `calls` names every one it was sent. */
class FakeComputer {
  readonly calls: string[] = [];
  listRefusal: Error | null = null;
  checkedAnswer: "deleted" | "conflict" = "deleted";
  readonly client: HostClient<HostRpcRegistry>;

  constructor(userId: string) {
    const host = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (id) => remoteEntry(id, null),
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => crypto.randomUUID(),
        handlers: {
          "drafts.list": () => {
            this.calls.push("drafts.list");
            if (this.listRefusal !== null) throw this.listRefusal;
            return {
              scopeId: "scp_computerdraftsscopeid01",
              storeId: "0b0f7c1e-0a53-4a5e-9d53-2a5f4a2c9b10",
              drafts: [],
              tombstones: [],
              snapshotSeq: 0,
            };
          },
          "drafts.upsert": ({ draft }) => {
            this.calls.push("drafts.upsert");
            return {
              draft: {
                ...composerDocument(draft.draftId, draft.revision + 1, {
                  epicId: "epic-1",
                  chatId: "chat-1",
                }),
              },
            };
          },
          "drafts.delete": () => {
            this.calls.push("drafts.delete");
            return { deleted: true };
          },
          "drafts.deleteChecked": ({ operationId }) => {
            this.calls.push("drafts.deleteChecked");
            return { operationId, status: this.checkedAnswer };
          },
          "drafts.retract": () => {
            this.calls.push("drafts.retract");
            return { retracted: true };
          },
        },
      }),
    });
    host.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        identity: { userId, username: userId, providerHandle: null },
      }),
    );
    this.client = host.createRequesterForHostId(COMPUTER);
  }
}

let cloud: FakeDraftCloud;
let computer: FakeComputer;

const OWNERS = {
  team: { kind: "team", id: "team-1", name: "Team" },
  person: { kind: "user", id: "user-1" },
  unknown: null,
} as const;

function ownedBy(owner: keyof typeof OWNERS): void {
  registerDraftComputers(new Map([[COMPUTER, OWNERS[owner]]]));
}

/** The computer's last handshake, with or without the method newer ones serve. */
function handshake(traycer: "current" | "older"): void {
  recordNegotiatedHostManifest(COMPUTER, {
    "drafts.list": { major: 2, minor: 2 },
    "drafts.deleteChecked": { major: 1, minor: 0 },
    ...(traycer === "current"
      ? { "drafts.findFiles": { major: 1, minor: 0 } }
      : {}),
  });
}

function place(): DraftPlace {
  const found = draftPlace(COMPUTER, computer.client);
  if (found === null) throw new Error("the drafts have no place");
  return found;
}

function writeOf(draftId: string, revision: number): DraftWrite {
  const {
    ownerHostId: _owner,
    origin: _origin,
    adoption: _adoption,
    publication: _publication,
    ...write
  } = composerDocument(draftId, revision, {
    epicId: "epic-1",
    chatId: "chat-1",
  });
  return write;
}

function save(target: DraftPlace, draft: DraftWrite) {
  const signal = new AbortController().signal;
  return target.save(draft, { signal, dispatchSignal: signal }, null);
}

function signal(): AbortSignal {
  return new AbortController().signal;
}

function checkedCommand(draftId: string, expectedRevision: number) {
  return {
    operationId: "4a1c8f0e-2f0b-4c35-a8a6-6e8f1f4d2b71",
    draftId,
    hostId: COMPUTER,
    storeId: CLOUD_DRAFT_STORE_ID,
    expectedRevision,
  };
}

/** One of each call that goes to a place for a draft. */
async function sendEachCall(target: DraftPlace): Promise<void> {
  await target.list(null);
  await save(target, writeOf("draft-1", 0));
  await target.delete("draft-1", signal());
  await target.retract("draft-2", signal());
}

function cloudCalls(): number {
  return cloud.listings.length + cloud.saves.length + cloud.deletes.length;
}

beforeEach(() => {
  window.localStorage.clear();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
  cloud = new FakeDraftCloud("user-1");
  computer = new FakeComputer("user-1");
  binding.current = { hostClient: cloud.hostClient };
});

afterEach(() => {
  resetNegotiatedManifests();
  forgetDraftComputers();
  useAuthStore.getState().setSignedOut();
  binding.current = null;
  build.withoutPool = false;
});

describe("a team's computer", () => {
  beforeEach(() => ownedBy("team"));

  it("keeps its drafts in the pool: nothing is sent to the computer", async () => {
    const target = place();
    expect(target).toMatchObject({
      kind: "cloud",
      // The id its images are confirmed under, on the pool's client.
      hostId: POOL_HOST_ID,
    });
    expect(target.client.getActiveHostId()).toBe(POOL_HOST_ID);

    await sendEachCall(target);
    await target.deleteChecked(checkedCommand("draft-3", 4), signal());

    expect(cloud.listings.map(({ hostId }) => hostId)).toEqual([COMPUTER]);
    expect(cloud.saves.map(({ hostId }) => hostId)).toEqual([COMPUTER]);
    expect(cloud.deletes.map(({ draftId }) => draftId)).toEqual([
      "draft-1",
      "draft-2",
      "draft-3",
    ]);
    expect(computer.calls).toEqual([]);
  });

  it.each(["not answered yet", "current"] as const)(
    "keeps them in the cloud when its Traycer is %s",
    (traycer) => {
      if (traycer === "current") handshake("current");
      expect(draftPlaceKind(COMPUTER)).toBe("cloud");
    },
  );

  it("keeps them itself when its Traycer is older, whatever this device saved last", async () => {
    rememberDraftPlace(COMPUTER, "cloud");
    handshake("older");

    await sendEachCall(place());

    expect(computer.calls).toEqual([
      "drafts.list",
      "drafts.upsert",
      "drafts.delete",
      "drafts.retract",
    ]);
    // Another device can have saved one to the cloud before it knew that.
    expect(cloud.deletes.map(({ draftId }) => draftId)).toEqual([
      "draft-1",
      "draft-2",
    ]);
    expect([...cloud.listings, ...cloud.saves]).toEqual([]);
  });

  it("deletes a checked one in the cloud too, once the computer has", async () => {
    handshake("older");
    const target = place();
    computer.checkedAnswer = "conflict";
    await expect(
      target.deleteChecked(checkedCommand("draft-1", 1), signal()),
    ).resolves.toBe("conflict");
    expect(cloud.deletes).toEqual([]);

    computer.checkedAnswer = "deleted";
    await expect(
      target.deleteChecked(checkedCommand("draft-1", 2), signal()),
    ).resolves.toBe("deleted");
    expect(cloud.deletes.map(({ draftId }) => draftId)).toEqual(["draft-1"]);

    cloud.handlers.delete = () => {
      throw draftRpcError("RPC_ERROR", "drafts.deleteForHost");
    };
    await expect(
      target.deleteChecked(checkedCommand("draft-1", 2), signal()),
    ).resolves.toBe("failed");
  });

  it("is known as one that keeps them until it answers again", () => {
    handshake("older");
    rememberDraftPlace(COMPUTER, "host");
    resetNegotiatedManifests();
    expect(draftPlaceKind(COMPUTER)).toBe("host");

    handshake("current");
    expect(draftPlaceKind(COMPUTER)).toBe("cloud");
  });

  it("sends a checked delete with the listed revision", async () => {
    cloud.put({
      ...composerDocument("draft-1", 3, { epicId: "epic-1", chatId: "chat-1" }),
      ownerHostId: COMPUTER,
    });

    await expect(
      place().deleteChecked(checkedCommand("draft-1", 2), signal()),
    ).resolves.toBe("conflict");
    expect(cloud.document("draft-1")?.revision).toBe(3);
    await expect(
      place().deleteChecked(checkedCommand("draft-1", 3), signal()),
    ).resolves.toBe("deleted");

    expect(
      cloud.deletes.map(({ expectedRevision }) => expectedRevision),
    ).toEqual([2, 3]);
    expect(cloud.document("draft-1")).toBeNull();
  });

  it("refuses a checked delete for another store", async () => {
    await expect(
      place().deleteChecked(
        {
          ...checkedCommand("draft-1", 1),
          storeId: "0b0f7c1e-0a53-4a5e-9d53-2a5f4a2c9b10",
        },
        signal(),
      ),
    ).resolves.toBe("failed");
    expect(cloud.deletes).toEqual([]);
  });

  it("refuses a checked delete once another person is signed in", async () => {
    const target = place();
    useAuthStore.setState({
      contextMetadata: { userId: "user-2", username: "user-2" },
    });
    await expect(
      target.deleteChecked(checkedCommand("draft-1", 1), signal()),
    ).resolves.toBe("failed");
    expect(cloud.deletes).toEqual([]);
  });

  it("has no place without a pool", () => {
    build.withoutPool = true;
    expect(draftPlace(COMPUTER, computer.client)).toBeNull();
    expect(computer.calls).toEqual([]);
  });
});

describe("a person's computer", () => {
  it.each(["not answered yet", "current", "older"] as const)(
    "keeps its drafts itself when its Traycer is %s",
    async (traycer) => {
      ownedBy("person");
      rememberDraftPlace(COMPUTER, "cloud");
      if (traycer !== "not answered yet") handshake(traycer);
      expect(draftPlaceKind(COMPUTER)).toBe("host");

      await save(place(), writeOf("draft-1", 0));

      expect(computer.calls).toEqual(["drafts.upsert"]);
      expect(cloudCalls()).toBe(0);
    },
  );
});

describe("a computer whose owner is not known", () => {
  beforeEach(() => ownedBy("unknown"));

  it("is sent nothing but a listing until that listing is answered", async () => {
    computer.listRefusal = draftRpcError("E_HOST_UNSUPPORTED", "drafts.list");
    const target = place();
    expect(target.kind).toBe("unconfirmed-host");

    for (const send of [
      () => save(target, writeOf("draft-1", 0)),
      () => target.delete("draft-1", signal()),
      () => target.retract("draft-1", signal()),
    ]) {
      const refused = await send().then(
        () => null,
        (error: unknown) => error,
      );
      // Not the answer that settles a pending delete: it stays owed.
      expect(refused).toBeInstanceOf(Error);
      expect(isDraftsCapabilityMissing(refused)).toBe(false);
    }
    expect(computer.calls).toEqual([
      "drafts.list",
      "drafts.list",
      "drafts.list",
    ]);

    computer.listRefusal = null;
    computer.calls.length = 0;
    await save(target, writeOf("draft-1", 0));
    await target.delete("draft-1", signal());
    expect(computer.calls).toEqual([
      "drafts.list",
      "drafts.upsert",
      "drafts.delete",
    ]);
  });

  it("goes where this device last saved, per account and computer", () => {
    rememberDraftPlace(COMPUTER, "cloud");
    expect(draftPlaceKind(COMPUTER)).toBe("cloud");
    expect(draftPlaceKind(OTHER_COMPUTER)).toBe("unconfirmed-host");

    useAuthStore.setState({
      contextMetadata: { userId: "user-2", username: "user-2" },
    });
    expect(draftPlaceKind(COMPUTER)).toBe("unconfirmed-host");

    useAuthStore.setState({
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    rememberDraftPlace(COMPUTER, "host");
    expect(draftPlaceKind(COMPUTER)).toBe("unconfirmed-host");
  });

  it("lists first when its Traycer is older, although this device saved to the cloud", async () => {
    rememberDraftPlace(COMPUTER, "cloud");
    handshake("older");
    const target = place();
    expect(target.kind).toBe("unconfirmed-host");

    await save(target, writeOf("draft-1", 0));

    expect(computer.calls).toEqual(["drafts.list", "drafts.upsert"]);
    expect(cloudCalls()).toBe(0);
  });
});

describe("why the cloud did not take a save", () => {
  beforeEach(() => ownedBy("team"));

  async function refusalOfSave(draft: DraftWrite) {
    return cloudSaveRefusal(
      await save(place(), draft).then(
        () => null,
        (error: unknown) => error,
      ),
    );
  }

  it("names the stored revision of a conflict", async () => {
    cloud.put({
      ...composerDocument("draft-1", 7, { epicId: "epic-1", chatId: "chat-1" }),
      ownerHostId: COMPUTER,
    });
    await expect(refusalOfSave(writeOf("draft-1", 2))).resolves.toEqual({
      kind: "conflict",
      storedRevision: 7,
    });
  });

  it.each([
    ["DRAFT_ID_SPENT", "spent"],
    ["E_INVALID_ARGUMENT", "invalid"],
    ["NOT_FOUND", "image-missing"],
  ] as const)("reads %s as %s", async (code, kind) => {
    cloud.handlers.save = () => {
      throw draftRpcError(code, "drafts.saveForHost");
    };
    await expect(refusalOfSave(writeOf("draft-1", 0))).resolves.toEqual({
      kind,
    });
  });

  it("answers null for a failure that sending again may cure", () => {
    expect(
      cloudSaveRefusal(
        new HostTransportFailureError({
          // A code that names a refusal, on a failure of the transport.
          code: "NOT_FOUND",
          message: "the socket dropped",
          requestId: "request-1",
          method: "drafts.saveForHost",
          fatalDetails: null,
        }),
      ),
    ).toBeNull();
  });
});
