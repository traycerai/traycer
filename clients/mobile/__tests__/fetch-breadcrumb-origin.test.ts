/**
 * The phone's report trail keeps only the origin of each network call.
 *
 * On this release line every request the phone makes goes through `fetch`,
 * which CapacitorHttp patches to the native layer before the app starts, so
 * the trail's network entries are the ones the SDK's own fetch breadcrumbs
 * record. These cases are main's `native-environment-transport.test.ts`
 * cases for that path; main's native-request cases do not apply here.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  arrayOf,
  capturedEvent,
  fieldOf,
  resetSentry,
  startClientWithFetchBreadcrumbs,
} from "./sentry-test-support";

// Sentry wraps `fetch` once per process. A later stub replaces that wrapper
// and the SDK then records nothing, so every test shares this one.
const fetchCalls = vi.fn(
  (_input: RequestInfo | URL, _init: RequestInit | undefined) =>
    Promise.resolve(new Response("ok", { status: 200 })),
);
vi.stubGlobal("fetch", fetchCalls);

// `beforeBreadcrumb` stores the bare origin. `beforeSend` runs the shared
// scrub again, and a bare origin's pathname is `/`, so the sent url keeps it.
const AUTHN_ORIGIN = "https://authn.example/";
const SERVER_ORIGIN = "https://server.example/";
const LINK_STATUS = `${AUTHN_ORIGIN}/api/v3/auth/link/status`;
const SIGN_IN_CODE = "ABCD-1234";
const RELATIVE_PERSON = "/api/v3/environments/env-7f3a/people/user-42";
const REDACTED = "<redacted>";

const ID_ROUTES: ReadonlyArray<{
  readonly url: string;
  readonly origin: string;
  readonly hidden: readonly string[];
}> = [
  {
    url: `${AUTHN_ORIGIN}${RELATIVE_PERSON}`,
    origin: AUTHN_ORIGIN,
    hidden: [RELATIVE_PERSON, "env-7f3a", "user-42"],
  },
  {
    url: `${SERVER_ORIGIN}/api/traycer/chat-auto-archive/teams/team-acme`,
    origin: SERVER_ORIGIN,
    hidden: ["/api/traycer/chat-auto-archive/teams/team-acme", "team-acme"],
  },
  {
    url: `${SERVER_ORIGIN}/api/organization/automation`,
    origin: SERVER_ORIGIN,
    hidden: ["/api/organization/automation", "automation"],
  },
];

function fetchBreadcrumbUrl(event: unknown): unknown {
  const matches = arrayOf(fieldOf(event, "breadcrumbs")).filter(
    (crumb) =>
      fieldOf(crumb, "category") === "fetch" &&
      fieldOf(crumb, "type") === "http",
  );
  expect(matches).toHaveLength(1);
  return fieldOf(fieldOf(matches[0], "data"), "url");
}

afterEach(async () => {
  fetchCalls.mockClear();
  await resetSentry();
});

describe("a fetch breadcrumb the SDK records on the phone", () => {
  it.each(ID_ROUTES)(
    "reduces $url to its origin and leaves the path out of the event",
    async ({ url, origin, hidden }) => {
      const sent = startClientWithFetchBreadcrumbs("production");

      await fetch(url);

      const event = await capturedEvent(sent);
      const serialized = JSON.stringify(event);
      for (const id of hidden) {
        expect(serialized).not.toContain(id);
      }
      expect(fetchBreadcrumbUrl(event)).toBe(origin);
    },
  );

  it("drops the link-login code", async () => {
    const sent = startClientWithFetchBreadcrumbs("production");

    await fetch(`${LINK_STATUS}?code=${SIGN_IN_CODE}`);

    const event = await capturedEvent(sent);
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain(SIGN_IN_CODE);
    expect(serialized).not.toContain("/api/v3/auth/link/status");
    expect(fetchBreadcrumbUrl(event)).toBe(AUTHN_ORIGIN);
  });

  it("redacts a relative url", async () => {
    const sent = startClientWithFetchBreadcrumbs("production");

    await fetch(RELATIVE_PERSON);

    const event = await capturedEvent(sent);
    expect(JSON.stringify(event)).not.toContain("user-42");
    expect(fetchBreadcrumbUrl(event)).toBe(REDACTED);
  });
});
