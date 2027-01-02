import { afterEach, expect, it } from "vitest";
import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import {
  environmentCreateDraftSchema,
  environmentCreateSchema,
  statusRequestSchema,
} from "@traycer/protocol/environment/operation-codecs";
import type {
  EnvironmentCloud,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import { useAuthStore } from "@/stores/auth/auth-store";
import { creationChoices, createEnvironment } from "../environment-creation";

const previous = useAuthStore.getState();
afterEach(() => useAuthStore.setState(previous, true));

function session(capabilities: string[]) {
  const page = directoryPageSchema.parse({
    ...directory,
    owners: [{ ...directory.owners[0], capabilities, total: 1 }],
    authorized: [
      {
        ...directory.authorized[0],
        capabilities: ["read", "shareFrom", "readPeople"],
      },
    ],
  });
  const owner = page.owners[0];
  const methods = new Map(
    ["members", "previewCreate", "create"].map(
      (name) => ["scoped.environment." + name, { major: 1, minor: 0 }] as const,
    ),
  );
  const scopedMethods = new Map<string, { major: number; minor: number }>(
    methods,
  );
  scopedMethods.set("scoped.operation.status", { major: 1, minor: 0 });
  const identity = {
    directory: page,
    scopedMethods,
    userId: "person",
    username: "Meera",
  };
  useAuthStore.setState({ status: "signed-in", contextMetadata: identity });
  const calls: string[] = [];
  const requests: EnvironmentTransportRequest[] = [];
  const replies = {
    roster: true,
    matchingPreview: true,
    matchingReceipt: true,
  };

  const people = [
    {
      seatId: "seat",
      memberId: "person",
      name: "Meera",
      teamRole: "editor",
      environmentNames: [],
    },
    {
      seatId: "seat2",
      memberId: "person2",
      name: "Jon",
      teamRole: "viewer",
      environmentNames: ["Default"],
    },
  ];
  const ok = (data: unknown) => ({ status: 200, text: JSON.stringify(data) });
  function respond({ url, body }: EnvironmentTransportRequest) {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path.endsWith("/candidates")) return ok(people);
    if (path.endsWith("/roster"))
      return !replies.roster
        ? { status: 404, text: null }
        : ok([
            {
              seatId: "seat2",
              memberId: "person2",
              name: "Jon",
              teamRole: "viewer",
              role: "editor",
              provenance: "explicit",
            },
          ]);
    if (path.endsWith("/preview")) {
      const draft = environmentCreateDraftSchema.parse(body);
      return ok({
        operationId: replies.matchingPreview ? draft.operationId : "different",
        previewRef: "preview",
        everywhere: [],
        shared: [],
        copied: [],
        peopleCount: 2,
        roleCounts: { editor: 2 },
        capabilities: [],
      });
    }
    if (path.endsWith("/status")) {
      const request = statusRequestSchema.parse(body);
      return ok({
        kind: "applied",
        operationId: replies.matchingReceipt
          ? request.operationId
          : "different",
        receiptId: "receipt",
        effectIds: ["env_00000000000000000000000002"],
        environmentId: "env_00000000000000000000000002",
      });
    }
    return { status: 503, text: null };
  }
  const cloud: EnvironmentCloud = {
    authnBaseUrl: "https://example.invalid",
    bearer: { kind: "cloud", getBearerToken: () => "test" },
    onOriginSignIn: () => true,
    transport: (request) => {
      requests.push(request);
      return Promise.resolve(respond(request));
    },
  };
  return { cloud, identity, owner, calls, scopedMethods, replies, requests };
}

it("binds a zero limit and selected people to the preview and retrieves the result without repeating creation", async () => {
  const { cloud, identity, owner, calls, requests } = session([
    "createEnvironment",
    "manageBilling",
  ]);
  const choices = await creationChoices(cloud, identity, owner);
  const { input } = await choices.prepare({
    name: "Production",
    audience: choices.fromDefault ?? new Map(),
    copySettings: true,
    monthlyLimit: "0",
  });
  expect(environmentCreateSchema.parse(input)).toMatchObject({
    initialLimit: "0",
    expectedDirectoryRevision: "4",
    previewRef: "preview",
    chosen: [{ seatId: "seat2", memberId: "person2", role: "editor" }],
    copyFrom: { environmentId: directory.authorized[0]?.environmentId },
  });
  await expect(createEnvironment(cloud, identity, input)).resolves.toBe(
    "env_00000000000000000000000002",
  );
  const draft = environmentCreateDraftSchema.parse(requests[2].body);
  expect(requests.slice(3)).toMatchObject([
    { method: "POST", body: { ...draft, previewRef: "preview" } },
    {
      method: "POST",
      body: {
        operationId: draft.operationId,
        fingerprint: draft.fingerprint,
        actor: draft.actor,
      },
    },
  ]);
  expect(calls.slice(2)).toEqual([
    "/api/v3/environments/preview",
    "/api/v3/environments",
    "/api/v3/environments/operations/status",
  ]);
});

it("refuses a new limit without billing rights and stops before writing after the account changes", async () => {
  const { cloud, identity, owner, calls } = session(["createEnvironment"]);
  const choices = await creationChoices(cloud, identity, owner);
  const form = {
    name: "Production",
    audience: "everyone",
    copySettings: false,
    monthlyLimit: null,
  } as const;
  await expect(
    choices.prepare({ ...form, monthlyLimit: "5" }),
  ).rejects.toThrow();
  const { input } = await choices.prepare(form);
  expect(input.initialLimit).toBeNull();
  useAuthStore.setState({ contextMetadata: null });
  await expect(createEnvironment(cloud, identity, input)).rejects.toThrow();
  expect(calls.slice(2)).toEqual(["/api/v3/environments/preview"]);
});

it("does not load candidate names without creation rights", async () => {
  const { cloud, identity, owner, calls } = session([]);
  await expect(creationChoices(cloud, identity, owner)).rejects.toThrow();
  expect(calls).toEqual([]);
});

const everyone = {
  name: "Analytics",
  audience: "everyone",
  monthlyLimit: null,
  copySettings: false,
} as const;

it("keeps manual choices available without a roster and binds a fractional limit exactly", async () => {
  const { cloud, identity, owner, replies } = session([
    "createEnvironment",
    "manageBilling",
  ]);
  replies.roster = false;
  const choices = await creationChoices(cloud, identity, owner);
  expect(choices.fromDefault).toBeNull();
  const { input } = await choices.prepare({
    ...everyone,
    audience: new Map([["seat2", "Viewer"]]),
    monthlyLimit: "1.000001",
  });
  expect(input).toMatchObject({
    initialLimit: "1000001",
    copyFrom: null,
    audience: "chosen",
    chosen: [{ seatId: "seat2", memberId: "person2", role: "viewer" }],
  });
  await expect(
    choices.prepare({ ...everyone, monthlyLimit: "0.0000001" }),
  ).rejects.toThrow();
});

it("refuses a mismatched preview and a receipt from a different operation", async () => {
  const { cloud, identity, owner, replies } = session(["createEnvironment"]);
  const choices = await creationChoices(cloud, identity, owner);
  replies.matchingPreview = false;
  await expect(choices.prepare(everyone)).rejects.toThrow();
  replies.matchingPreview = true;
  const { input } = await choices.prepare(everyone);
  replies.matchingReceipt = false;
  await expect(createEnvironment(cloud, identity, input)).rejects.toThrow();
});

it("does not fetch candidates if receipt lookup was not negotiated", async () => {
  const { cloud, identity, owner, scopedMethods, calls } = session([
    "createEnvironment",
  ]);
  scopedMethods.delete("scoped.operation.status");
  await expect(creationChoices(cloud, identity, owner)).rejects.toThrow();
  expect(calls).toEqual([]);
});
