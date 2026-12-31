/**
 * An agent of the open task named by its storage id, whose host answer has no
 * public id and whose row the task's list lacks: its row is read, the listed
 * chat's chip replaces the host's, and the row stays while that chip shows.
 */
import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  fireEvent,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import { AgentReferenceChip } from "@/components/chat/agent-reference-chip";
import { LocatedAgentReferenceChip } from "@/components/chat/located-agent-reference-chip";
import {
  createReferenceHostClient,
  referencedAgent,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  LOOKUP_EPIC_ID,
  LOOKUP_HOST_ID,
  LOOKUP_VIEWER,
  lookupComputer,
  lookupRow,
  negotiateChatList,
  openLookupSession,
  rowsAnswer,
  signInLookupViewer,
  type LookupComputer,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  attachChatLookupSender,
  chatWantSeq,
  rowsBesideList,
} from "@/lib/chats/ensure-chats-held";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

/** The addresses the chip asked to open. */
const host = vi.hoisted((): { opened: string[] } => ({ opened: [] }));

// The host's answer and its check of an address are not under test.
vi.mock("@/hooks/agent/use-agent-reference-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-agent-reference-query")
  >()),
  useAgentReferenceQuery: () => ({
    isEnabled: true,
    isError: false,
    data: { result: { match: "agent", agent: AGENT } },
  }),
}));
vi.mock("@/components/chat/use-agent-address-open", () => ({
  useAgentAddressOpen:
    (options: { source: string }) =>
    (_event: unknown, agent: ReferencedAgent) => {
      host.opened.push(`${options.source}:${agent.identity.chatId}`);
    },
}));
// The lookup of a task by this id, which finds none and asks the host for an agent.
vi.mock("@/components/chat/task-reference-chip", () => ({
  TaskReferenceChip: (props: { readonly referenceId: string }) => (
    <LocatedAgentReferenceChip
      publicId={props.referenceId}
      hostClient={createReferenceHostClient(vi.fn(), "host-test")}
      fallback={null}
    />
  ),
}));

const AGENT_ID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
/** The host's answer: the same agent, with no public id. */
const AGENT = referencedAgent({
  taskId: LOOKUP_EPIC_ID,
  chatId: AGENT_ID,
  ownerUserId: LOOKUP_VIEWER,
  ownerHostId: LOOKUP_HOST_ID,
  title: "Host agent",
  publicId: null,
});

let session: OpenedStoreForTest;
let computer: LookupComputer;
let detach: () => void;

beforeEach(() => {
  signInLookupViewer(LOOKUP_VIEWER);
  negotiateChatList(17);
  session = openLookupSession();
  session.store.getState().markChatRecordListAuthoritative();
  __getOpenEpicRegistryForTests().acquire(LOOKUP_EPIC_ID, () => session);
  computer = lookupComputer(LOOKUP_VIEWER);
  computer.answer = () =>
    rowsAnswer({
      chats: [lookupRow(AGENT_ID, { publicId: null, title: "Read agent" })],
    });
  detach = attachChatLookupSender(session, {
    client: computer.client,
    viewerUserId: LOOKUP_VIEWER,
  });
});

afterEach(() => {
  cleanup();
  detach();
  __getOpenEpicRegistryForTests().disposeAll();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
  host.opened.length = 0;
});

function Providers(props: { readonly children: ReactNode }): ReactNode {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={session}>
          {props.children}
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

describe("an agent reference whose row the task's list lacks", () => {
  it("reads the row, draws its chip, and holds it while that shows", async () => {
    render(<AgentReferenceChip agentId={AGENT_ID} display="text" />, {
      wrapper: Providers,
    });

    await waitFor(() => {
      expect(screen.getByRole("button").textContent).toBe("Read agent");
    });
    fireEvent.click(screen.getByRole("button"));
    expect(host.opened).toEqual([`list:${AGENT_ID}`]);

    for (let poll = 0; poll < 2; poll += 1) {
      const sent = {
        wantSeq: chatWantSeq(session),
        refsSeq: session.store.getState().chatRecordRefs.seq,
      };
      expect(rowsBesideList(session, [], sent).ended).toEqual([]);
    }
    expect(computer.asked()).toEqual([[AGENT_ID]]);
  });
});
