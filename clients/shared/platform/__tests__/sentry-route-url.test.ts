import { describe, expect, it } from "vitest";
import { reduceUrlToRoute } from "../sentry-route-url";

const ROUTES: ReadonlyArray<{
  readonly url: string;
  readonly route: string;
}> = [
  {
    url: "https://authn.example/api/env-7f3a",
    route: "https://authn.example/api/*",
  },
  {
    url: "https://authn.example/api/v3/auth/link/status?code=ABCD-1234#token",
    route: "https://authn.example/api/v3/auth/link/status",
  },
  {
    url: "https://user:pass@authn.example/api/v3/user",
    route: "https://authn.example/api/v3/user",
  },
  {
    url: "/api/v3/environments/env-7f3a/people/user-42",
    route: "/api/v3/environments/*/people/*",
  },
  {
    url: "not-a-url",
    route: "*",
  },
  {
    url: "capacitor://localhost/api/v3/environments/env-7f3a/secrets",
    route: "capacitor://localhost/api/v3/environments/*/secrets",
  },
];

describe("reduceUrlToRoute", () => {
  it.each(ROUTES)("reduces $url to $route", ({ url, route }) => {
    expect(reduceUrlToRoute(url)).toBe(route);
  });
});
