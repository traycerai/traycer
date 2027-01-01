import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render as testingRender,
  screen,
} from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatProjection } from "@/components/chat/__tests__/agent-reference-chip-support";
import { ChatSendOffReasonContext } from "@/components/chat/chat-send-off-reason-context";
import { TextSegment } from "@/components/chat/segments/text-segment";
import type { EpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { TILE_NOT_PLACED } from "@/stores/epics/canvas/actions";

import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const KNOWN_AGENT_ID = "be923cf0-e487-4572-b76b-8c70cf6136dd";
const KNOWN_ROLE_CLAIM_ID = "e901561e-f565-461f-8f45-b9bd1c3dd07d";
const FIRST_AMBIGUOUS_ID = "abcdef12-1111-4111-8111-111111111111";
const SECOND_AMBIGUOUS_ID = "abcdef12-2222-4222-8222-222222222222";
const FIRST_NEXT_STEP = "Use /implementation-validation to validate the work";
const tileNavigationMocks = vi.hoisted(() => ({
  openTileReportingPlacement: vi.fn<
    EpicTileNavigation["openTileReportingPlacement"]
  >(() => ({ target: null, placement: TILE_NOT_PLACED })),
}));
vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    ...actual,
    useEpicArtifactRecords: () => [
      {
        id: KNOWN_AGENT_ID,
        parentId: null,
        name: "Planning Agent",
        type: "chat",
        status: null,
        hostId: "host-1",
      },
      {
        id: FIRST_AMBIGUOUS_ID,
        parentId: null,
        name: "First ambiguous agent",
        type: "chat",
        status: null,
        hostId: "host-1",
      },
      {
        id: SECOND_AMBIGUOUS_ID,
        parentId: null,
        name: "Second ambiguous agent",
        type: "chat",
        status: null,
        hostId: "host-1",
      },
    ],
  };
});

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({
    status: "reachable",
    hostLabel: "host-1",
    unavailability: null,
    basis: "directory",
  }),
}));

vi.mock("@/components/ui/tooltip-wrapper", () => ({
  TooltipWrapper: ({ children }: { readonly children: ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTileReportingPlacement: tileNavigationMocks.openTileReportingPlacement,
  }),
}));

const COMPLETE_BLOCK = [
  "<TRAYCER_NEXT_STEPS>",
  "Implementation is complete.",
  "",
  "- [] Use /implementation-validation to validate the work",
  "- [ ] Review the changed files with /review-files",
  "</TRAYCER_NEXT_STEPS>",
].join("\n");

let epicHandle: OpenedStoreForTest;

function render(ui: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return testingRender(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={epicHandle}>
          {children}
        </EpicSessionContext.Provider>
      </QueryClientProvider>
    ),
  });
}

describe("TextSegment next steps rendering", () => {
  let copiedText: string | null = null;

  beforeEach(() => {
    copiedText = null;
    epicHandle = openStoreForTest({
      epicId: "epic-1",
      userId: null,
      factories: silentLaneFactories(),
      // Explicit: `null` means this suite never writes, so a write in
      // one that said so fails rather than resolving quietly.
      writeCommand: null,
    });
    // The chip matches the task's chats from the list and the projection's
    // chats, and the tree records only join a chat the projection holds: the
    // task's projection lists each agent, owned by "user-1" on "host-1".
    const projectedChats = [
      chatProjection(KNOWN_AGENT_ID, "Planning Agent"),
      chatProjection(FIRST_AMBIGUOUS_ID, "First ambiguous agent"),
      chatProjection(SECOND_AMBIGUOUS_ID, "Second ambiguous agent"),
    ].map((chat) => ({ ...chat, userId: "user-1", hostId: "host-1" }));
    epicHandle.store.setState({
      chatRecordListAuthoritative: true,
      chats: {
        allIds: projectedChats.map((chat) => chat.id),
        byId: Object.fromEntries(projectedChats.map((chat) => [chat.id, chat])),
      },
    });
    tileNavigationMocks.openTileReportingPlacement.mockClear();
    const clipboard = {
      writeText: vi.fn((value: string) => {
        copiedText = value;
        return Promise.resolve();
      }),
    } satisfies Pick<Clipboard, "writeText">;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      writable: true,
      value: clipboard,
    });
  });

  afterEach(() => {
    cleanup();
    epicHandle.dispose();
  });

  it("renders prose and prompt options as action buttons", () => {
    render(
      <TextSegment
        findUnitId={null}
        markdown={COMPLETE_BLOCK}
        isStreaming={false}
        nextStepActions={{ canSend: true, onSend: () => true }}
      />,
    );

    expect(screen.getByText("Implementation is complete.")).toBeTruthy();
    expect(
      screen
        .getByText("Implementation is complete.")
        .closest(".md-prose")
        ?.classList.contains("prose-base"),
    ).toBe(true);
    expect(
      screen
        .getByText("Implementation is complete.")
        .closest(".md-prose")
        ?.getAttribute("data-quotable"),
    ).toBe("true");
    expect(
      screen.getByRole("button", {
        name: "Use /implementation-validation to validate the work",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Review the changed files with /review-files",
      }),
    ).toBeTruthy();
    expect(screen.queryByText(/TRAYCER_NEXT_STEPS/)).toBeNull();
  });

  it("spaces next-steps away from a preceding body that ends in a horizontal rule", () => {
    // Body markdown and next-steps prose are separate `.md-prose` trees. The
    // Tailmark first/last margin zeroing collapses both sides of that boundary,
    // so without an explicit wrapper the next-steps prose sits flush on the
    // trailing `---`.
    render(
      <TextSegment
        findUnitId={null}
        markdown={["Done with the work.", "", "---", "", COMPLETE_BLOCK].join(
          "\n",
        )}
        isStreaming={false}
        nextStepActions={{ canSend: true, onSend: () => true }}
      />,
    );

    const nextSteps = screen.getByTestId("traycer-next-steps");
    const section = nextSteps.parentElement;
    expect(section).not.toBeNull();
    expect(section?.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["mt-4", "first:mt-0"]),
    );
    expect(
      section?.contains(screen.getByText("Implementation is complete.")),
    ).toBe(true);
    // Body (with the rule) is a preceding sibling of the next-steps section,
    // not nested inside it.
    expect(section?.contains(screen.getByText("Done with the work."))).toBe(
      false,
    );
  });

  it("disables action buttons while a next steps block is still streaming", () => {
    render(
      <TextSegment
        findUnitId={null}
        markdown={COMPLETE_BLOCK.replace("\n</TRAYCER_NEXT_STEPS>", "")}
        isStreaming
        nextStepActions={{ canSend: true, onSend: () => true }}
      />,
    );

    const button = screen.getByRole("button", {
      name: "Use /implementation-validation to validate the work",
    });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps unsent options enabled after a successful send", () => {
    const onSend = vi.fn(() => true);
    render(
      <TextSegment
        findUnitId={null}
        markdown={COMPLETE_BLOCK}
        isStreaming={false}
        nextStepActions={{ canSend: true, onSend }}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Use /implementation-validation to validate the work",
      }),
    );

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: "Use /implementation-validation to validate the work",
      }).disabled,
    ).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: "Review the changed files with /review-files",
      }).disabled,
    ).toBe(false);

    fireEvent.click(
      screen.getByRole("button", {
        name: "Review the changed files with /review-files",
      }),
    );

    expect(onSend).toHaveBeenCalledTimes(2);
  });

  it("leaves a step already sent plainly disabled when the others say why", () => {
    const segment = (reason: string | null) => (
      <ChatSendOffReasonContext value={reason}>
        <TextSegment
          findUnitId={null}
          markdown={COMPLETE_BLOCK}
          isStreaming={false}
          nextStepActions={{ canSend: reason === null, onSend: () => true }}
        />
      </ChatSendOffReasonContext>
    );
    const { rerender } = render(segment(null));
    fireEvent.click(screen.getByRole("button", { name: FIRST_NEXT_STEP }));
    rerender(segment("Preparing Claude Code… 40%"));
    const sent = screen.getByRole<HTMLButtonElement>("button", {
      name: FIRST_NEXT_STEP,
    });
    const other = screen.getByRole("button", {
      name: "Review the changed files with /review-files",
    });
    const toastsBefore = toast.getToasts().length;

    expect(other.getAttribute("aria-disabled")).toBe("true");
    expect(sent.disabled).toBe(true);
    expect(sent.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(sent);
    expect(toast.getToasts().slice(toastsBefore)).toEqual([]);
  });

  it.each([true, false])(
    "locks a pending step only if the send is accepted (%s)",
    async (accepted) => {
      const send = Promise.withResolvers<boolean>();
      render(
        <TextSegment
          findUnitId={null}
          markdown={COMPLETE_BLOCK}
          isStreaming={false}
          nextStepActions={{
            canSend: true,
            onSend: () => send.promise,
          }}
        />,
      );
      const step = screen.getByRole("button", { name: FIRST_NEXT_STEP });

      fireEvent.click(step);

      expect(step.hasAttribute("disabled")).toBe(false);
      await act(async () => {
        send.resolve(accepted);
        await send.promise;
      });
      expect(
        screen
          .getByRole("button", { name: FIRST_NEXT_STEP })
          .hasAttribute("disabled"),
      ).toBe(accepted);
    },
  );

  it("copies a prompt from the trailing next step copy button", () => {
    const onSend = vi.fn(() => true);
    render(
      <TextSegment
        findUnitId={null}
        markdown={COMPLETE_BLOCK}
        isStreaming={false}
        nextStepActions={{ canSend: true, onSend }}
      />,
    );

    const copyButton = screen.getByRole("button", {
      name: `Copy next step: ${FIRST_NEXT_STEP}`,
    });

    expect(copyButton.className).toContain("opacity-0");
    expect(copyButton.className).toContain("group-hover/next-step:opacity-100");
    fireEvent.click(copyButton);

    expect(copiedText).toBe(FIRST_NEXT_STEP);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("renders blocks without prompt options as normal markdown without raw wrapper tags", () => {
    render(
      <TextSegment
        findUnitId={null}
        markdown={[
          "<TRAYCER_NEXT_STEPS>",
          "Readable prose survives.",
          "",
          "- []",
          "</TRAYCER_NEXT_STEPS>",
        ].join("\n")}
        isStreaming={false}
        nextStepActions={{ canSend: true, onSend: () => true }}
      />,
    );

    expect(screen.getByText("Readable prose survives.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/TRAYCER_NEXT_STEPS/)).toBeNull();
  });

  it("excludes next-step action groups from quote selection", () => {
    render(
      <TextSegment
        findUnitId={null}
        markdown={COMPLETE_BLOCK}
        isStreaming={false}
        nextStepActions={{ canSend: true, onSend: () => true }}
      />,
    );

    expect(
      screen
        .getByTestId("traycer-next-steps")
        .getAttribute("data-quote-exclude"),
    ).toBe("");
  });

  it("does not leak partial wrapper tags while streaming", () => {
    render(
      <TextSegment
        findUnitId={null}
        markdown="<TRAYCER_NEXT_STEPS"
        isStreaming
        nextStepActions={{ canSend: true, onSend: () => true }}
      />,
    );

    expect(screen.queryByText(/TRAYCER_NEXT_STEPS/)).toBeNull();
  });

  it("renders known agent ids as agent reference chips", () => {
    render(
      <TextSegment
        findUnitId={null}
        markdown={[
          `Replied to agent \`${KNOWN_AGENT_ID}\` with the repo orientation.`,
          "",
          `Plain text mention: ${KNOWN_AGENT_ID}.`,
        ].join("\n")}
        isStreaming={false}
        nextStepActions={null}
      />,
    );

    expect(
      screen.getAllByRole("button", { name: "Planning Agent" }),
    ).toBeTruthy();
    expect(screen.queryByText(KNOWN_AGENT_ID)).toBeNull();
  });

  it("resolves agent prefixes and leaves old claim ids as text", () => {
    render(
      <TextSegment
        findUnitId={null}
        markdown={[
          `Agent ${KNOWN_AGENT_ID.slice(0, 8)} accepted the handoff.`,
          `Role claim ${KNOWN_ROLE_CLAIM_ID.slice(0, 8)} owns the ceremony.`,
          `Full claim: \`${KNOWN_ROLE_CLAIM_ID}\`.`,
        ].join("\n\n")}
        isStreaming={false}
        nextStepActions={null}
      />,
    );

    expect(
      screen
        .getByRole("button", { name: "Planning Agent" })
        .getAttribute("data-agent-reference"),
    ).toBe(KNOWN_AGENT_ID);
    expect(
      screen.queryByRole("button", { name: "Master of Ceremonies" }),
    ).toBeNull();
    expect(screen.getByText(KNOWN_ROLE_CLAIM_ID)).toBeDefined();
  });

  it("leaves ambiguous UUID prefixes as plain text", () => {
    render(
      <TextSegment
        findUnitId={null}
        markdown="Ambiguous agent abcdef12 stays unresolved."
        isStreaming={false}
        nextStepActions={null}
      />,
    );

    expect(screen.getByText(/abcdef12/)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /ambiguous agent/i }),
    ).toBeNull();
  });
});
