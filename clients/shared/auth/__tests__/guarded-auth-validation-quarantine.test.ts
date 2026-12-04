import { afterEach, expect, it, vi } from "vitest";
import { validateAuthTokenIdentityAccessOnlyGuarded } from "../auth-validation";

const AUTHN_BASE_URL = "http://127.0.0.1:43129";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("stops before the frozen-route fallback when guarded authority is revoked after negotiation", async () => {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL): Promise<Response> => {
      const url = input instanceof Request ? input.url : String(input);
      requests.push(url);
      return new Response("{}", {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-traycer-user-record-version": "999.0",
        },
      });
    },
  );
  let checks = 0;

  await expect(
    validateAuthTokenIdentityAccessOnlyGuarded(
      AUTHN_BASE_URL,
      "synthetic-token",
      () => {
        checks += 1;
        if (checks === 2) throw new Error("credential was quarantined");
      },
    ),
  ).rejects.toThrow("credential was quarantined");

  expect(checks).toBe(2);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toContain("/api/v3/user/negotiated");
});

it("stops a transient retry when guarded authority is revoked after the first fetch", async () => {
  const requests: string[] = [];
  let quarantinePublished = false;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL): Promise<Response> => {
      requests.push(input instanceof Request ? input.url : String(input));
      quarantinePublished = true;
      throw new Error("synthetic transient fetch failure");
    },
  );

  await expect(
    validateAuthTokenIdentityAccessOnlyGuarded(
      AUTHN_BASE_URL,
      "synthetic-token",
      () => {
        if (quarantinePublished) throw new Error("credential was quarantined");
      },
    ),
  ).rejects.toThrow("credential was quarantined");

  expect(requests).toHaveLength(1);
  expect(requests[0]).toContain("/api/v3/user/negotiated");
});
