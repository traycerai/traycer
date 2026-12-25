// The panel reads through the window's own host. Mocked at the scope boundary,
// as the other Personal suites do, because they render bare, without the host
// runtime the real scope composes.
const scopeOverrides = vi.hoisted((): { current: Record<string, unknown> } => ({
  current: {},
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const useHostScope = () => hostScopeFixture(scopeOverrides.current);
  return { useHostScope, usePersonalHostScope: useHostScope };
});

// The secrets list names its environment through the surface's client.
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => scopeOverrides.current.client,
}));

// The page itself is `secrets-page.test.tsx`'s subject: here it says only what
// it calls the hosts it lists.
vi.mock("@/components/settings/secrets/secrets-page", () => ({
  SecretsPage: (props: { readonly hostName: (hostId: string) => string }) => (
    <div data-testid="secrets-page">
      {props.hostName("host-a")}, {props.hostName("host-unlisted")}
    </div>
  ),
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { SecretsSettingsPanel } from "@/components/settings/panels/secrets-settings-panel";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";

const HOST_ID = "host-a";

afterEach(() => {
  cleanup();
  scopeOverrides.current = {};
});

function renderPanel(options: { readonly hasClient: boolean }): void {
  const host = hostScopeOptionFixture({ hostId: HOST_ID, name: "Old laptop" });
  scopeOverrides.current = {
    host,
    hosts: [host],
    hostId: HOST_ID,
    status: "ready",
    client: options.hasClient
      ? buildEnvironmentClient({ hostId: HOST_ID, handlers: {} }).client
      : null,
  };
  // The panel reads the secrets list to decide whether it has a subtitle.
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SecretsSettingsPanel />
    </QueryClientProvider>,
  );
}

describe("<SecretsSettingsPanel /> on a computer that runs Personal", () => {
  it("shows the page, with the listed hosts by name and any other as a sandbox", () => {
    renderPanel({ hasClient: true });

    expect(screen.getByTestId("secrets-page").textContent).toBe(
      "Old laptop, a sandbox",
    );
  });

  it("shows the page loading while there is no client to read through", () => {
    renderPanel({ hasClient: false });

    expect(screen.getByTestId("secrets-loading")).toBeTruthy();
    expect(screen.queryByTestId("secrets-page")).toBeNull();
  });
});
