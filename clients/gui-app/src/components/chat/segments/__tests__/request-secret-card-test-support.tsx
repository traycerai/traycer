// First: the Secrets page's module mocks must be registered before the card is imported.
import "@/components/settings/secrets/__tests__/secrets-page-environment-test-support";
import { render, type RenderResult } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, vi } from "vitest";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatRequestStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { RequestSecretCard } from "@/components/chat/segments/request-secret-card";
import {
  mountTeamPage,
  personalPoolSource,
  TEAM_TEST_VIEWER,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import type { HostRpcRegistry } from "@/lib/host";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  openRequestSession,
  REQUEST_IDS,
  stampOf,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";

const mockSession = vi.hoisted<{ handle: ChatSessionStoreHandle | null }>(
  () => ({ handle: null }),
);

vi.mock("@/lib/registries/chat-session-registry", () => ({
  useExistingChatSessionHandle: () => mockSession.handle,
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Priya",
}));

export const HOST_ID = "host-a";
const SCOPE = {
  epicId: REQUEST_IDS.epicId,
  chatId: REQUEST_IDS.chatId,
  hostId: HOST_ID,
  servingHostId: HOST_ID,
  computerOutOfReach: false,
  imageWaitsFor: null,
  hostVersion: null,
  client: null,
};
export const SECRET = {
  name: "STRIPE_KEY",
  reason: "To run the billing tests",
};
export const VALUE = "sk_test_secret_value_4242";
export const REQUEST: ChatRequest = {
  id: "secret-1",
  blockId: "block-secret-1",
  kind: "secret",
  responders: "owner",
  settlement: null,
  payload: { name: SECRET.name },
};

/** A real chat store on the card's scope, on a line that carries the save. */
export function openCardSession(): () => RequestSession {
  let session: RequestSession | null = null;
  beforeEach(() => {
    useAuthStore.setState({
      contextMetadata: {
        userId: TEAM_TEST_VIEWER,
        username: TEAM_TEST_VIEWER,
      },
    });
    session = openRequestSession(true);
    session.line.secretSaved = true;
    mockSession.handle = session.handle;
    recordNegotiatedHostMethods(HOST_ID, ["environment.status"]);
  });
  afterEach(() => {
    session?.handle.dispose();
    mockSession.handle = null;
    resetNegotiatedManifests();
    useAuthStore.setState({ contextMetadata: null });
  });
  return () => {
    if (session === null) throw new Error("Expected a session");
    return session;
  };
}

export function mountHarness(
  handlers: MockHandlerMap<HostRpcRegistry>,
): TeamPageHarness {
  return mountTeamPage(personalPoolSource(), handlers);
}

export function card(stamp: ChatRequestStamp): ReactNode {
  return (
    <ChatAttachmentScopeContext.Provider value={SCOPE}>
      <RequestSecretCard askedAt={null} stamp={stamp} secret={SECRET} />
    </ChatAttachmentScopeContext.Provider>
  );
}

export function stamp(
  settled: Parameters<typeof stampOf>[2],
): ChatRequestStamp {
  return { ...stampOf(REQUEST.id, null, settled), secret: SECRET };
}

/** Draws `children` as a chat does: under no Settings configuration. */
export function renderInChat(
  harness: TeamPageHarness,
  children: ReactNode,
): RenderResult {
  const wrap = (node: ReactNode): ReactNode => (
    <harness.Wrapper>
      <ConfigurationSourceContext.Provider value={{ kind: "host" }}>
        {node}
      </ConfigurationSourceContext.Provider>
    </harness.Wrapper>
  );
  const view = render(wrap(children));
  return { ...view, rerender: (node) => view.rerender(wrap(node)) };
}
