import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  type RenderResult,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  ProviderId,
  ProvidersClaudeArtifactsResponse,
} from "@traycer/protocol/host/provider-schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";

const state = vi.hoisted(
  (): { client: HostClient<HostRpcRegistry> | null } => ({ client: null }),
);

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => state.client,
}));

import { ClaudeArtifactsGroup } from "@/components/settings/panels/claude-artifacts-group";

const HOST_ID = mockLocalHostEntry.hostId;
const BOTH_METHODS = {
  "providers.claudeArtifacts.get": { major: 1, minor: 0 },
  "providers.claudeArtifacts.set": { major: 1, minor: 0 },
};

/** `answerSet` answers the write, which the mock host holds until then. */
function renderGroup(providerId: ProviderId): RenderResult & {
  readonly answerSet: (response: ProvidersClaudeArtifactsResponse) => void;
} {
  let answerSet: (response: ProvidersClaudeArtifactsResponse) => void = () =>
    undefined;
  const setResponse = new Promise<ProvidersClaudeArtifactsResponse>(
    (resolve) => {
      answerSet = resolve;
    },
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "claude-artifacts-request",
      handlers: {
        "providers.claudeArtifacts.get": () => ({ allowed: false }),
        "providers.claudeArtifacts.set": () => setResponse,
      },
    }),
    findHostById: (hostId) => (hostId === HOST_ID ? mockLocalHostEntry : null),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  state.client = spine.createRequester(mockLocalHostEntry);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClaudeArtifactsGroup providerId={providerId} hostId={HOST_ID} />
    </QueryClientProvider>,
  );
  return { ...view, answerSet };
}

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
});

describe("<ClaudeArtifactsGroup />", () => {
  it("renders nothing when the host lacks the methods", () => {
    recordNegotiatedHostManifest(HOST_ID, {});

    const { container } = renderGroup("claude-code");

    expect(container.childElementCount).toBe(0);
  });

  it("renders nothing for a provider other than Claude Code", () => {
    recordNegotiatedHostManifest(HOST_ID, BOTH_METHODS);

    const { container } = renderGroup("codex");

    expect(container.childElementCount).toBe(0);
  });

  it("shows the switch off when the host reads artifacts as not allowed", async () => {
    recordNegotiatedHostManifest(HOST_ID, BOTH_METHODS);

    renderGroup("claude-code");

    const toggle = await screen.findByTestId("claude-artifacts-switch");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("shows the requested value while the write is pending, then the host's answer", async () => {
    recordNegotiatedHostManifest(HOST_ID, BOTH_METHODS);
    const { answerSet } = renderGroup("claude-code");
    const toggle = await screen.findByTestId("claude-artifacts-switch");

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(toggle.getAttribute("aria-checked")).toBe("true");
    });
    answerSet({ allowed: false });
    await waitFor(() => {
      expect(toggle.getAttribute("aria-checked")).toBe("false");
    });
  });
});
