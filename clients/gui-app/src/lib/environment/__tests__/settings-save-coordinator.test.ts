import "../../../../__tests__/test-browser-apis";
import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import type {
  EnvironmentCloud,
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentProposalsResponse } from "@traycer/protocol/host/environment/settings-proposals";
import type { SettingsSaveMapping } from "@traycer/protocol/host/environment/settings-save-mapping";
import type { SettingsShownCopy } from "@traycer/protocol/host/environment/settings-shown-copy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settingValueDigest } from "@traycer-clients/shared/environment/environment-review";
import * as environmentReview from "@traycer-clients/shared/environment/environment-review";
import {
  createSettingsSaveCoordinator,
  type SettingsSaveContext,
  type SettingsSaveCoordinator,
  type SettingsSaveTicket,
} from "@/lib/environment/settings-save-coordinator";
import { settingsSaveMemoryKey } from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { SettingsSaveMemoryPersistLifecycleBridge } from "@/providers/settings-save-memory-persist-lifecycle-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsSaveMemoryStore } from "@/stores/settings/settings-save-memory-store";

const ACCOUNT_ID = "account-a";
const ENVIRONMENT_ID = "environment-a";
const HOST_ID = "host-a";
const SHARING_GENERATION = 3;
const SHOWN_COPY: SettingsShownCopy = {
  environmentId: ENVIRONMENT_ID,
  bindingGeneration: 1,
  sharingGeneration: SHARING_GENERATION,
  revision: 7,
};
const KEY = "memory";
const KIND = "agent_memory";

type Value = { readonly enabled: boolean };

const noFollowUp = (): (() => void) => () => undefined;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function mappingAtKey(value: Value, key: string): SettingsSaveMapping {
  return {
    kind: "proposal",
    edit: {
      kind: KIND,
      key,
      os: null,
      operation: "put",
      value,
      canonicalValue: JSON.stringify(value),
    },
  };
}

function variableMappingAtOs(
  value: Value,
  os: "linux" | null,
): SettingsSaveMapping {
  return {
    kind: "proposal",
    edit: {
      kind: "variable",
      key: "API_URL",
      os,
      operation: "put",
      value,
      canonicalValue: JSON.stringify(value),
    },
  };
}

function mapping(value: Value): SettingsSaveMapping {
  return mappingAtKey(value, KEY);
}

const context: SettingsSaveContext = {
  accountId: ACCOUNT_ID,
  environmentId: ENVIRONMENT_ID,
  hostId: HOST_ID,
  sharingGeneration: SHARING_GENERATION,
  expectedLiveRevision: 7,
};

function proposals(proposalId: string) {
  return {
    proposals: [
      {
        proposal: {
          proposalId,
          environmentId: ENVIRONMENT_ID,
          hostId: HOST_ID,
          sharingGeneration: SHARING_GENERATION,
          kind: KIND,
          key: KEY,
          os: null,
          operation: "put",
          state: "proposed",
        },
        localOverride: false,
        deliveredRevision: 7,
        copy: SHOWN_COPY,
      },
    ],
  } satisfies EnvironmentProposalsResponse;
}

function review(
  value: Value,
  proposalIds: readonly string[],
): EnvironmentTransportAnswer {
  return {
    status: 200,
    text: JSON.stringify({
      review: {
        hosts: [],
        needsYou: [
          {
            type: "held",
            heldId: "held-a",
            revision: 2,
            kind: KIND,
            key: KEY,
            os: null,
            hostId: HOST_ID,
            sharingGeneration: SHARING_GENERATION,
            hostName: "Host",
            heldAt: 100,
            live: null,
            op: "put",
            value,
            proposalIds,
          },
        ],
      },
    }),
  };
}

function makeCloud(
  send: (
    request: EnvironmentTransportRequest,
  ) => Promise<EnvironmentTransportAnswer>,
): EnvironmentCloud {
  return {
    authnBaseUrl: "https://authn.example/",
    bearer: { kind: "cloud", getBearerToken: () => "test-bearer" },
    transport: send,
    onOriginSignIn: () => true,
  };
}

function currentRecord() {
  return (
    Object.values(useSettingsSaveMemoryStore.getState().records).find(
      (record) =>
        record.environmentId === ENVIRONMENT_ID &&
        record.hostId === HOST_ID &&
        record.sharingGeneration === SHARING_GENERATION &&
        record.kind === KIND &&
        record.key === KEY &&
        record.os === null,
    ) ?? null
  );
}

function setSignedInAccount(userId: string): void {
  useAuthStore.setState({
    ...useAuthStore.getInitialState(),
    status: "signed-in",
    profile: { userId, userName: userId, email: `${userId}@example.test` },
    contextMetadata: { userId, username: userId },
  });
}

async function beginTicket(
  coordinator: SettingsSaveCoordinator,
  value: Value,
): Promise<SettingsSaveTicket> {
  const beginning = await coordinator.begin(
    mapping(value),
    context,
    () => undefined,
  );
  if (beginning.kind !== "remembered") {
    throw new Error(`Expected a remembered save, got ${beginning.kind}`);
  }
  return beginning.ticket;
}

beforeEach(() => {
  window.localStorage.clear();
  useSettingsSaveMemoryStore.persist.setOptions({
    name: settingsSaveMemoryKey(null),
  });
  useSettingsSaveMemoryStore.persist.clearStorage();
  useSettingsSaveMemoryStore.setState({ records: {}, inFlight: {} });
  setSignedInAccount(ACCOUNT_ID);
  render(
    createElement(SettingsSaveMemoryPersistLifecycleBridge, {
      children: createElement("div"),
    }),
  );
  if (
    useSettingsSaveMemoryStore.persist.getOptions().name !==
    settingsSaveMemoryKey(ACCOUNT_ID)
  ) {
    throw new Error("Expected the signed-in account's save memory");
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useSettingsSaveMemoryStore.persist.clearStorage();
  useSettingsSaveMemoryStore.setState({ records: {}, inFlight: {} });
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  window.localStorage.clear();
});

describe("settings save edit fence", () => {
  it("retires a based save at the newer intent before its digest resolves", async () => {
    const coordinator = createSettingsSaveCoordinator({
      accountId: () => ACCOUNT_ID,
      cloud: () => null,
      readProposals: () => Promise.resolve({ proposals: [] }),
      now: () => 100,
      schedule: noFollowUp,
    });
    await beginTicket(coordinator, { enabled: false });
    const digestGate = deferred<string>();
    const digestSpy = vi
      .spyOn(environmentReview, "settingValueDigest")
      .mockImplementationOnce(() => digestGate.promise);

    const newer = coordinator.begin(
      mapping({ enabled: true }),
      context,
      () => undefined,
    );

    expect(digestSpy).toHaveBeenCalledTimes(1);
    expect(currentRecord()).toBeNull();
    digestGate.resolve(await settingValueDigest({ enabled: true }));
    const result = await newer;

    expect(result.kind).toBe("remembered");
    expect(currentRecord()?.valueDigest).toBe(
      await settingValueDigest({ enabled: true }),
    );
  });

  it("retires an earlier per-OS save when the newer save's OS is unknown", async () => {
    const coordinator = createSettingsSaveCoordinator({
      accountId: () => ACCOUNT_ID,
      cloud: () => null,
      readProposals: () => Promise.resolve({ proposals: [] }),
      now: () => 100,
      schedule: noFollowUp,
    });
    await coordinator.begin(
      variableMappingAtOs({ enabled: false }, "linux"),
      context,
      () => undefined,
    );
    const digestGate = deferred<string>();
    const digestSpy = vi
      .spyOn(environmentReview, "settingValueDigest")
      .mockImplementationOnce(() => digestGate.promise);

    const newer = coordinator.begin(
      variableMappingAtOs({ enabled: true }, null),
      context,
      () => undefined,
    );

    expect(digestSpy).toHaveBeenCalledTimes(1);
    expect(useSettingsSaveMemoryStore.getState().records).toEqual({});
    digestGate.resolve(await settingValueDigest({ enabled: true }));
    const result = await newer;

    expect(result.kind).toBe("remembered");
    const records = Object.values(
      useSettingsSaveMemoryStore.getState().records,
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      os: null,
      key: "API_URL",
      valueDigest: await settingValueDigest({ enabled: true }),
    });
  });

  it("sends nothing for an Apply retired while it is on its way", async () => {
    const applyStarted = deferred<void>();
    const allowApply = deferred<void>();
    const sent: EnvironmentTransportRequest[] = [];
    let proposalId = "";
    const originalApply = environmentReview.applyHeldChange;
    const applySpy = vi
      .spyOn(environmentReview, "applyHeldChange")
      .mockImplementationOnce(async (...args) => {
        applyStarted.resolve(undefined);
        await allowApply.promise;
        return originalApply(...args);
      });
    const coordinator = createSettingsSaveCoordinator({
      accountId: () => ACCOUNT_ID,
      cloud: () =>
        makeCloud((request) => {
          sent.push(request);
          return request.method === "GET"
            ? Promise.resolve(review({ enabled: false }, [proposalId]))
            : Promise.resolve({ status: 200, text: "" });
        }),
      readProposals: () => Promise.resolve(proposals(proposalId)),
      now: () => 100,
      schedule: noFollowUp,
    });
    const first = await beginTicket(coordinator, { enabled: false });
    proposalId = first.id;
    const reconciling = coordinator.reconcile(HOST_ID);
    await applyStarted.promise;
    const newer = await beginTicket(coordinator, { enabled: true });
    allowApply.resolve(undefined);
    await reconciling;

    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(sent.filter((request) => request.method === "POST")).toEqual([]);
    expect(currentRecord()?.editId).toBe(newer.id);
  });

  it("does not remember an older save whose digest finishes after a newer intent", async () => {
    const digestGate = deferred<string>();
    const digestSpy = vi
      .spyOn(environmentReview, "settingValueDigest")
      .mockImplementationOnce(() => digestGate.promise);
    const coordinator = createSettingsSaveCoordinator({
      accountId: () => ACCOUNT_ID,
      cloud: () => null,
      readProposals: () => Promise.resolve({ proposals: [] }),
      now: () => 100,
      schedule: noFollowUp,
    });

    const older = coordinator.begin(
      mapping({ enabled: false }),
      context,
      () => undefined,
    );
    expect(digestSpy).toHaveBeenCalledTimes(1);
    const newer = await coordinator.begin(
      mapping({ enabled: true }),
      context,
      () => undefined,
    );
    if (newer.kind !== "remembered") {
      throw new Error("Expected the newer save to be remembered");
    }
    digestGate.resolve(await settingValueDigest({ enabled: false }));
    const olderResult = await older;

    expect(olderResult).toEqual({ kind: "nothing_to_remember" });
    expect(currentRecord()?.editId).toBe(newer.ticket.id);
    expect(currentRecord()?.valueDigest).toBe(
      await settingValueDigest({ enabled: true }),
    );
  });

  it("does not apply A's proposal after B replaces A during the proposals read", async () => {
    const reading = deferred<void>();
    const proposalsAnswer = deferred<EnvironmentProposalsResponse>();
    const sent: EnvironmentTransportRequest[] = [];
    const coordinator = createSettingsSaveCoordinator({
      accountId: () => ACCOUNT_ID,
      cloud: () =>
        makeCloud((request) => {
          sent.push(request);
          if (request.method === "GET") {
            return Promise.resolve(review({ enabled: false }, []));
          }
          return Promise.resolve({ status: 200, text: "" });
        }),
      readProposals: async () => {
        reading.resolve(undefined);
        return proposalsAnswer.promise;
      },
      now: () => 100,
      schedule: noFollowUp,
    });

    await beginTicket(coordinator, { enabled: false });
    const reconciling = coordinator.reconcile(HOST_ID);
    await reading.promise;
    await beginTicket(coordinator, { enabled: true });
    proposalsAnswer.resolve(proposals("proposal-" + KEY));
    await reconciling;

    expect(sent.filter((request) => request.method === "POST")).toHaveLength(0);
    expect(currentRecord()?.valueDigest).toBe(
      await settingValueDigest({ enabled: true }),
    );
  });

  it("does not apply A's proposal after B replaces A during the holds read", async () => {
    const reading = deferred<void>();
    const holdsAnswer = deferred<EnvironmentTransportAnswer>();
    const sent: EnvironmentTransportRequest[] = [];
    const coordinator = createSettingsSaveCoordinator({
      accountId: () => ACCOUNT_ID,
      cloud: () =>
        makeCloud(async (request) => {
          sent.push(request);
          if (request.method === "GET") {
            reading.resolve(undefined);
            return holdsAnswer.promise;
          }
          return { status: 200, text: "" };
        }),
      readProposals: () => Promise.resolve(proposals("proposal-" + KEY)),
      now: () => 100,
      schedule: noFollowUp,
    });

    await beginTicket(coordinator, { enabled: false });
    const reconciling = coordinator.reconcile(HOST_ID);
    await reading.promise;
    await beginTicket(coordinator, { enabled: true });
    holdsAnswer.resolve(review({ enabled: false }, []));
    await reconciling;

    expect(sent.filter((request) => request.method === "POST")).toHaveLength(0);
    expect(currentRecord()?.valueDigest).toBe(
      await settingValueDigest({ enabled: true }),
    );
  });

  it("keeps B when A's apply answers", async () => {
    const applying = deferred<void>();
    const applyAnswer = deferred<EnvironmentTransportAnswer>();
    let ticketId = "";
    const coordinator = createSettingsSaveCoordinator({
      accountId: () => ACCOUNT_ID,
      cloud: () =>
        makeCloud(async (request) => {
          if (request.method === "GET") {
            return review({ enabled: false }, [ticketId]);
          }
          applying.resolve(undefined);
          return applyAnswer.promise;
        }),
      readProposals: () => Promise.resolve(proposals(ticketId)),
      now: () => 100,
      schedule: noFollowUp,
    });

    const ticket = await beginTicket(coordinator, { enabled: false });
    ticketId = ticket.id;
    const reconciling = coordinator.reconcile(HOST_ID);
    await applying.promise;
    await beginTicket(coordinator, { enabled: true });
    applyAnswer.resolve({ status: 200, text: "" });
    await reconciling;

    expect(currentRecord()?.valueDigest).toBe(
      await settingValueDigest({ enabled: true }),
    );
  });

  it("continues after A's unanswered apply when B replaced its row", async () => {
    const otherKey = "memory-other";
    const applyStarted = deferred<void>();
    const applyAnswer = deferred<EnvironmentTransportAnswer>();
    let firstTicketId = "";
    let otherTicketId = "";
    const proposalsForBoth = (): EnvironmentProposalsResponse => ({
      proposals: [
        ...proposals(firstTicketId).proposals,
        {
          proposal: {
            proposalId: otherTicketId,
            environmentId: ENVIRONMENT_ID,
            hostId: HOST_ID,
            sharingGeneration: SHARING_GENERATION,
            kind: KIND,
            key: otherKey,
            os: null,
            operation: "put",
            state: "proposed",
          },
          localOverride: false,
          deliveredRevision: 7,
          copy: SHOWN_COPY,
        },
      ],
    });
    const reviewForBoth = (): EnvironmentTransportAnswer => ({
      status: 200,
      text: JSON.stringify({
        review: {
          hosts: [],
          needsYou: [
            {
              type: "held",
              heldId: "held-a",
              revision: 2,
              kind: KIND,
              key: KEY,
              os: null,
              hostId: HOST_ID,
              sharingGeneration: SHARING_GENERATION,
              hostName: "Host",
              heldAt: 100,
              live: null,
              op: "put",
              value: { enabled: false },
              proposalIds: [firstTicketId],
            },
            {
              type: "held",
              heldId: "held-c",
              revision: 3,
              kind: KIND,
              key: otherKey,
              os: null,
              hostId: HOST_ID,
              sharingGeneration: SHARING_GENERATION,
              hostName: "Host",
              heldAt: 100,
              live: null,
              op: "put",
              value: { enabled: true },
              proposalIds: [otherTicketId],
            },
          ],
        },
      }),
    });
    let applyCount = 0;
    const coordinator = createSettingsSaveCoordinator({
      accountId: () => ACCOUNT_ID,
      cloud: () =>
        makeCloud(async (request) => {
          if (request.method === "GET") return reviewForBoth();
          applyCount += 1;
          if (applyCount === 1) {
            applyStarted.resolve(undefined);
            return applyAnswer.promise;
          }
          return { status: 200, text: "" };
        }),
      readProposals: () => Promise.resolve(proposalsForBoth()),
      now: () => 100,
      schedule: noFollowUp,
    });

    firstTicketId = (await beginTicket(coordinator, { enabled: false })).id;
    const otherBeginning = await coordinator.begin(
      mappingAtKey({ enabled: true }, otherKey),
      context,
      () => undefined,
    );
    expect(otherBeginning.kind).toBe("remembered");
    if (otherBeginning.kind === "remembered") {
      otherTicketId = otherBeginning.ticket.id;
    }

    const reconciling = coordinator.reconcile(HOST_ID);
    await applyStarted.promise;
    await beginTicket(coordinator, { enabled: true });
    applyAnswer.reject(new Error("no answer"));
    await reconciling;

    expect(applyCount).toBe(2);
    expect(currentRecord()?.unanswered).toBeNull();
    expect(
      Object.values(useSettingsSaveMemoryStore.getState().records).some(
        (record) => record.key === otherKey,
      ),
    ).toBe(false);
  });

  it("keeps B when A's unlisted proposal is forgotten after its grace", async () => {
    let now = 0;
    const reading = deferred<void>();
    const proposalsAnswer = deferred<EnvironmentProposalsResponse>();
    const coordinator = createSettingsSaveCoordinator({
      accountId: () => ACCOUNT_ID,
      cloud: () => makeCloud(() => Promise.resolve({ status: 200, text: "" })),
      readProposals: async () => {
        reading.resolve();
        return proposalsAnswer.promise;
      },
      now: () => now,
      schedule: noFollowUp,
    });

    const original = await beginTicket(coordinator, { enabled: false });
    await coordinator.settle(original, false);
    now = 60_001;
    const reconciling = coordinator.reconcile(HOST_ID);
    await reading.promise;
    const replacement = await beginTicket(coordinator, { enabled: true });
    await coordinator.settle(replacement, false);
    proposalsAnswer.resolve({ proposals: [] });
    await reconciling;

    expect(currentRecord()?.valueDigest).toBe(
      await settingValueDigest({ enabled: true }),
    );
  });

  it("reads proposals after a save answer without using a save receipt", async () => {
    const reads: string[] = [];
    const coordinator = createSettingsSaveCoordinator({
      accountId: () => ACCOUNT_ID,
      cloud: () => makeCloud(() => Promise.resolve({ status: 200, text: "" })),
      readProposals: (hostId) => {
        reads.push(hostId);
        return Promise.resolve({ proposals: [] });
      },
      now: () => 100,
      schedule: noFollowUp,
    });

    const ticket = await beginTicket(coordinator, { enabled: true });
    await coordinator.settle(ticket, true);

    expect(reads).toEqual([HOST_ID]);
  });

  it("persists a second edit at an address after its earlier row was forgotten", async () => {
    const name = settingsSaveMemoryKey(ACCOUNT_ID);
    useSettingsSaveMemoryStore.persist.setOptions({ name });
    useSettingsSaveMemoryStore.persist.clearStorage();
    await useSettingsSaveMemoryStore.persist.rehydrate();
    const record = {
      editId: "edit-a",
      environmentId: ENVIRONMENT_ID,
      hostId: HOST_ID,
      sharingGeneration: SHARING_GENERATION,
      kind: KIND,
      key: KEY,
      os: null,
      operation: "put" as const,
      valueDigest: "digest-a",
      expectedLiveRevision: 7,
      writtenAt: 100,
      unanswered: null,
      receiptBase: null,
    };

    const firstId = useSettingsSaveMemoryStore.getState().remember(record);
    useSettingsSaveMemoryStore.getState().forget(firstId);
    useSettingsSaveMemoryStore.getState().remember({
      ...record,
      editId: "edit-b",
      valueDigest: "digest-b",
    });
    await useSettingsSaveMemoryStore.persist.rehydrate();

    expect(
      Object.values(useSettingsSaveMemoryStore.getState().records),
    ).toEqual([
      expect.objectContaining({ editId: "edit-b", valueDigest: "digest-b" }),
    ]);
  });

  it("applies a version-1 persisted save after adding its null receipt base", async () => {
    const name = settingsSaveMemoryKey(ACCOUNT_ID);
    const id = "legacy-edit";
    const legacyRecord = {
      editId: id,
      environmentId: ENVIRONMENT_ID,
      hostId: HOST_ID,
      sharingGeneration: SHARING_GENERATION,
      kind: KIND,
      key: KEY,
      os: null,
      operation: "put" as const,
      valueDigest: await settingValueDigest({ enabled: true }),
      expectedLiveRevision: 7,
      writtenAt: 100,
      unanswered: null,
    };
    useSettingsSaveMemoryStore.persist.setOptions({ name });
    window.localStorage.setItem(
      name,
      JSON.stringify({
        state: { records: {} },
        version: 1,
        recordStorage: true,
      }),
    );
    window.localStorage.setItem(
      recordMapStorageKey(name, id),
      JSON.stringify(legacyRecord),
    );
    await useSettingsSaveMemoryStore.persist.rehydrate();
    expect(useSettingsSaveMemoryStore.getState().records[id]).toMatchObject({
      receiptBase: null,
      expectedLiveRevision: 7,
    });

    const applyBodies: unknown[] = [];
    const coordinator = createSettingsSaveCoordinator({
      accountId: () => ACCOUNT_ID,
      cloud: () =>
        makeCloud((request) => {
          if (request.method === "GET") {
            return Promise.resolve(review({ enabled: true }, [id]));
          }
          applyBodies.push(request.body);
          return Promise.resolve({ status: 200, text: "" });
        }),
      readProposals: () => Promise.resolve(proposals(id)),
      now: () => 100,
      schedule: noFollowUp,
    });
    await coordinator.reconcile(HOST_ID);

    expect(applyBodies).toEqual([
      expect.objectContaining({
        expectedLiveRevision: 7,
      }),
    ]);
    expect(useSettingsSaveMemoryStore.getState().records).toEqual({});
  });
});
