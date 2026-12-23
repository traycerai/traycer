import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setProfileRecordEnabledViaHttp } from "../provider-profile-enablement";
import { WriteSignInEndedError } from "../../environment/expected-host";

const AUTHN = "https://authn.example.test/";
const ENVIRONMENT_ID = "environment-1";
const HARNESS_ID = "claude-code";
const PROFILE_ID = "profile-1";
const ITEM_KEY = `${HARNESS_ID}:${PROFILE_ID}`;

const managedProfile = {
  kind: "managed_profile",
  key: ITEM_KEY,
  os: "linux",
  value: {
    enabled: true,
    displayName: "Account",
    retained: { source: "person" },
  },
  revision: 17,
};

function response(status: number, body: string): Response {
  return new Response(status === 204 ? null : body, { status });
}

function fetchMockFor(...responses: Response[]) {
  const queue = [...responses];
  return vi.fn((_input: RequestInfo | URL, _init: RequestInit | undefined) => {
    const next = queue.shift();
    if (next === undefined) throw new Error("Unexpected fetch request");
    return Promise.resolve(next);
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("setProfileRecordEnabledViaHttp on a sign-in that ends", () => {
  async function pressWith(signInCurrent: () => boolean) {
    return setProfileRecordEnabledViaHttp(
      AUTHN,
      "session-token",
      signInCurrent,
      ENVIRONMENT_ID,
      HARNESS_ID,
      PROFILE_ID,
      false,
      null,
      null,
    );
  }

  it("sends no PUT once the sign-in ended while the GET was held, and rejects as ended", async () => {
    let current = true;
    let releaseGet: (answer: Response) => void = () => undefined;
    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, _init: RequestInit | undefined) =>
        new Promise<Response>((resolve) => {
          releaseGet = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const pending = pressWith(() => current);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    current = false;
    releaseGet(response(200, JSON.stringify({ items: [managedProfile] })));

    await expect(pending).rejects.toBeInstanceOf(WriteSignInEndedError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends the PUT when the predicate stays true across a token change", async () => {
    const fetchMock = fetchMockFor(
      response(200, JSON.stringify({ items: [managedProfile] })),
      response(204, ""),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(pressWith(() => true)).resolves.toEqual({
      kind: "ok",
      enabled: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
