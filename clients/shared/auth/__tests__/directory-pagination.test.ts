import { afterEach, describe, expect, it, vi } from "vitest";
import {
  directory,
  user31Bytes,
} from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { authenticatedUserResponseRecordV310 } from "@traycer/protocol/auth/registry";
import { validateAuthTokenIdentityAccessOnly } from "../auth-validation";

const base = "https://authn.example.test";
const negotiated = base + "/api/v3/user/negotiated";
const continuation = base + "/api/v3/environments/directory?cursor=";
const user = authenticatedUserResponseRecordV310.schema.parse(
  JSON.parse(user31Bytes),
);
const original = directory.authorized[0];
const sibling = {
  ...original,
  environmentId: "env_00000000000000000000000002",
  name: "Production",
  isDefault: false,
  orderKey: "b",
};
const first = {
  ...directory,
  authorized: [sibling],
  nextCursor: "page+2/opaque==",
};
const last = { ...directory, nextCursor: null };
const method = "scoped.directory.list@1.0";

function identity(page: typeof first, advertisement: string | null): Response {
  return Response.json(
    {
      ...user,
      actingAs: null,
      environments: { ...user.environments, directory: page },
    },
    {
      headers: {
        "x-traycer-user-record-version": "3.1",
        ...(advertisement === null
          ? {}
          : { "x-traycer-scoped-methods": advertisement }),
      },
    },
  );
}

function installFetch(responses: Response[]) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    calls.push(input);
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer token");
    const response = responses.shift();
    if (!response) throw new Error("Unexpected request");
    return response;
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("negotiated directory pagination", () => {
  it("encodes an opaque cursor and includes a later page's Default", async () => {
    const calls = installFetch([identity(first, method), Response.json(last)]);
    const result = await validateAuthTokenIdentityAccessOnly(
      base,
      "token",
      null,
    );
    expect(calls).toEqual([
      negotiated,
      continuation + "page%2B2%2Fopaque%3D%3D",
    ]);
    expect(result).toMatchObject({
      kind: "valid",
      user: {
        environments: {
          directory: { ...last, authorized: [sibling, original] },
        },
      },
    });
  });
  it("never sends the continuation to a responder without list support", async () => {
    const calls = installFetch([identity(first, null)]);
    const result = await validateAuthTokenIdentityAccessOnly(
      base,
      "token",
      null,
    );
    expect(result.kind).toBe("valid");
    expect(calls).toEqual([negotiated]);
  });
  it.each(["409", "different revision"])(
    "discards all prior pages on %s and negotiates again",
    async (reason) => {
      const changed = {
        ...last,
        owners: directory.owners.map((owner) => ({
          ...owner,
          directoryRevision: "5",
        })),
        authorized: [{ ...original, directoryRevision: "5" }],
      };
      const fresh = {
        ...first,
        owners: changed.owners,
        authorized: [{ ...sibling, directoryRevision: "5", name: "Finance" }],
        nextCursor: "fresh",
      };
      const calls = installFetch([
        identity(first, method),
        reason === "409"
          ? new Response(null, { status: 409 })
          : Response.json(changed),
        identity(fresh, method),
        Response.json(changed),
      ]);
      const result = await validateAuthTokenIdentityAccessOnly(
        base,
        "token",
        null,
      );
      expect(calls).toEqual([
        negotiated,
        continuation + "page%2B2%2Fopaque%3D%3D",
        negotiated,
        continuation + "fresh",
      ]);
      expect(result).toMatchObject({
        kind: "valid",
        user: {
          environments: {
            directory: {
              ...changed,
              authorized: [...fresh.authorized, ...changed.authorized],
            },
          },
        },
      });
    },
  );
});
