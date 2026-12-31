import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useReferenceChipLabels } from "@/components/chat/use-reference-chip-labels";
import {
  coolAllEpics,
  rowAhead,
  warmEpicAhead,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { TraycerChatReference } from "@/markdown/components/traycer-chat-reference";
import type { ReferenceChipLabels } from "@/markdown/drawn-markdown";
import { useAuthStore } from "@/stores/auth/auth-store";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const host = vi.hoisted(() => {
  const request = () => Promise.resolve({ chat: { title: "Nightly triage" } });
  return {
    client: {
      getActiveHostId: () => "host-test",
      getRequestContextUserId: () => "user-test",
      onChange: () => () => undefined,
      request,
      requestWithSignal: request,
    },
  };
});
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useOptionalHostClient: () => host.client,
}));
// Opening the chat is not under test.
vi.mock("@/markdown/components/use-traycer-reference-open", () => ({
  useTraycerReferenceOpenHandler: () => ({
    onOpen: () => undefined,
    sameEpicNodeRef: null,
  }),
}));

const TASK_ID = "epic-live";
const TITLED_ID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const UNTITLED_ID = "9e8d7c6b-5a49-4382-9170-6f5e4d3c2b1a";

function chat(id: string, title: string): ChatProjection {
  return {
    id,
    title,
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    userId: null,
    ownedByViewer: true,
    hostId: "host-a",
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
  };
}

function labelsIn(handle: OpenEpicStoreHandle | null): ReferenceChipLabels {
  const { result } = renderHook(() => useReferenceChipLabels(), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>{props.children}</EpicSessionContext>
      </QueryClientProvider>
    ),
  });
  return result.current();
}

/** The labels as read with a task of one titled and one untitled chat open. */
function labelsOfOpenTask(): ReferenceChipLabels {
  const handle = newEmptyEpicSession(TASK_ID, "host-a").handle;
  handle.store.setState({
    chats: {
      allIds: [TITLED_ID, UNTITLED_ID],
      byId: {
        [TITLED_ID]: chat(TITLED_ID, "Release plan"),
        [UNTITLED_ID]: chat(UNTITLED_ID, ""),
      },
    },
  });
  return labelsIn(handle);
}

afterEach(() => {
  cleanup();
  coolAllEpics();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
});

describe("useReferenceChipLabels with an open task", () => {
  it("names a chat by its title, and an untitled one as its chip does", () => {
    const labels = labelsOfOpenTask();

    expect(labels.ofChat(TASK_ID, TITLED_ID)).toBe("Release plan");
    expect(labels.ofChat(TASK_ID, UNTITLED_ID)).toBe("New bot");
    expect(labels.ofReference(UNTITLED_ID, "text")).toBe("New bot");
  });

  it("names the chats that came ahead of the task's list as that will name them", () => {
    const { listed } = warmEpicAhead(TASK_ID, [
      rowAhead(TITLED_ID, { title: "Release plan" }),
      rowAhead(UNTITLED_ID, { title: "", chatKind: "thread" }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(TASK_ID);
    const names = () =>
      [TITLED_ID, UNTITLED_ID].map((id) =>
        labelsIn(handle).ofChat(TASK_ID, id),
      );
    expect(names()).toEqual(["Release plan", "New thread"]);

    listed();
    expect(names()).toEqual(["Release plan", "New thread"]);
  });

  it("has no title for a chat nothing here names", () => {
    const labels = labelsOfOpenTask();

    expect(labels.ofChat(TASK_ID, "no-such-chat")).toBeNull();
    expect(labels.ofChat("another-task", TITLED_ID)).toBeNull();
  });
});

/** A window whose computer knows one chat's title. */
function connectToTitles(): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-test", userName: "U", email: "u@example.com" },
      { userId: "user-test", username: "U" },
      [],
    );
  recordNegotiatedHostMethods("host-test", ["epic.getChatTitle"]);
}

describe("useReferenceChipLabels for a task this window has not mounted", () => {
  it("names a chat by the title its chip looked up", async () => {
    const queryClient = new QueryClient();
    connectToTitles();
    const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>{props.children}</TooltipProvider>
      </QueryClientProvider>
    );
    render(
      <TraycerChatReference data-epic-id="elsewhere" data-chat-id="chat-9">
        written name
      </TraycerChatReference>,
      { wrapper },
    );
    await screen.findByRole("button", { name: "Nightly triage" });

    const { result } = renderHook(() => useReferenceChipLabels(), { wrapper });

    expect(result.current().ofChat("elsewhere", "chat-9")).toBe(
      "Nightly triage",
    );
  });
});
