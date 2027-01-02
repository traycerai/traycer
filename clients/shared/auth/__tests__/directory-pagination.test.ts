import { afterEach, describe, expect, it, vi } from "vitest";
import {
  directory,
  user31Bytes,
} from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { authenticatedUserResponseRecordV310 } from "@traycer/protocol/auth/registry";
import {
  followSignInDirectory,
  validateAuthTokenIdentityAccessOnly,
} from "../auth-validation";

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
  const versions: string[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    calls.push(input);
    if (input === negotiated)
      versions.push(
        new Headers(init.headers).get("x-traycer-user-record-majors") ?? "",
      );
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer token");
    const response = responses.shift();
    if (!response) throw new Error("Unexpected request");
    return response;
  });
  return { calls, versions };
}

async function readDirectory() {
  const validated = await validateAuthTokenIdentityAccessOnly(
    base,
    "token",
    null,
  );
  if (validated.kind !== "valid") throw new Error("Expected valid identity");
  return followSignInDirectory(base, "token", validated, null);
}

afterEach(() => vi.unstubAllGlobals());

describe("negotiated directory pagination", () => {
  it("encodes an opaque cursor and includes a later page's Default", async () => {
    const { calls } = installFetch([
      identity(first, method),
      Response.json(last),
    ]);
    const result = await readDirectory();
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
    const { calls } = installFetch([identity(first, null)]);
    const result = await readDirectory();
    expect(result.kind).toBe("valid");
    expect(calls).toEqual([negotiated]);
  });
  it.each(["unversioned", "1.0", "3.0", "truncated", "503"])(
    "retains the first identity and cursor after a %s restart",
    async (format) => {
      const old = {
        ...user,
        actingAs: null,
        environments: { personal: null, teams: [] },
      };
      function restart() {
        if (format === "503") return new Response(null, { status: 503 });
        if (format === "truncated")
          return new Response("{", {
            headers: { "x-traycer-user-record-version": "3.1" },
          });
        return Response.json(old, {
          headers:
            format === "unversioned"
              ? {}
              : { "x-traycer-user-record-version": format },
        });
      }
      const { calls, versions } = installFetch([
        identity(first, method),
        new Response(null, { status: 409 }),
        restart(),
      ]);
      const validated = await validateAuthTokenIdentityAccessOnly(
        base,
        "token",
        null,
      );
      if (validated.kind !== "valid")
        throw new Error("Expected valid identity");
      expect(calls).toEqual([negotiated]);
      const result = await followSignInDirectory(
        base,
        "token",
        validated,
        null,
      );
      expect(versions).toEqual(["1,2,3", "1,2,3"]);
      expect(result).toBe(validated);
      expect(result.user.environments.teams).toEqual(user.environments.teams);
      expect(result.user.environments.directory?.nextCursor).toBe(
        first.nextCursor,
      );
      expect(calls).toEqual([
        negotiated,
        continuation + "page%2B2%2Fopaque%3D%3D",
        negotiated,
      ]);
    },
  );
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
      const { calls } = installFetch([
        identity(first, method),
        reason === "409"
          ? new Response(null, { status: 409 })
          : Response.json(changed),
        identity(fresh, method),
        Response.json(changed),
      ]);
      const result = await readDirectory();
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
