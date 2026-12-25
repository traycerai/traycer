import {
  cleanup,
  render as renderWithoutQueryClient,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  resolveChatSandbox,
  type ChatSandboxLine,
  type ChatSandboxState,
} from "@/lib/sandboxes/chat-sandbox-state";

const h = vi.hoisted(() => ({
  mutate: vi.fn<(verb: string) => void>(),
  verbSandboxId: [] as string[],
}));

vi.mock("@/hooks/sandboxes/use-sandbox-verb-mutation", () => ({
  useSandboxVerb: (sandbox: { readonly id: string }) => {
    h.verbSandboxId.push(sandbox.id);
    return { mutate: h.mutate, isPending: false };
  },
}));

vi.mock("@/hooks/sandboxes/use-configuration-billing-url", () => ({
  useConfigurationBillingUrl: () => "https://example.test/billing",
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => () => undefined,
}));

import { ChatSandboxFooter } from "@/components/chat/chat-sandbox-footer";
import {
  sandboxFrozenCause,
  sandboxFrozenClock,
} from "@/lib/sandboxes/sandbox-row-lines";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  clearSandboxPageRequest,
  useSandboxPageRequestStore,
} from "@/stores/sandboxes/sandbox-page-request-store";
import {
  HOST_FROZEN_WORD,
  hostSandboxStateWord,
} from "@traycer/protocol/host/host-status";

function render(ui: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  return renderWithoutQueryClient(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

function resting(
  state: "suspended" | "stopped",
  options: {
    readonly team: boolean;
    readonly wakePayer?: {
      readonly userId: string;
      readonly displayName: string;
    } | null;
  },
): ChatSandboxState {
  return {
    kind: "resting",
    sandbox: sandboxSummaryFixture({
      id: "sbx-r",
      displayName: "e2e-sbx-rest",
      state,
      ...(options.wakePayer === undefined
        ? {}
        : { wakePayer: options.wakePayer }),
      priceMcPerHour: { awakeMc: 210, suspendedMc: 4, stoppedMc: 2 },
    }),
    configuration: options.team
      ? { kind: "team", teamId: "team-a", teamName: "Acme" }
      : { kind: "personal" },
  };
}

/** The line the resolver hands the footer, for a viewer who may wake it. */
function lineOf(state: ChatSandboxState): ChatSandboxLine | null {
  return resolveChatSandbox(state, {
    reachable: false,
    ownedByViewer: true,
    environmentOwned: false,
    startAsked: false,
  }).line;
}

function unreachable(lastContactMinutes: number | null): ChatSandboxState {
  return {
    kind: "unreachable",
    sandbox: sandboxSummaryFixture({
      id: "sbx-u",
      displayName: "e2e-sbx-live",
      state: "awake",
    }),
    lastSeenAt:
      lastContactMinutes === null
        ? null
        : Date.now() - lastContactMinutes * 60_000 - 20_000,
  };
}

beforeEach(() => {
  h.mutate.mockReset();
  h.verbSandboxId.length = 0;
});

afterEach(() => {
  cleanup();
  clearSandboxPageRequest();
});

describe("<ChatSandboxFooter /> a resting sandbox", () => {
  it("keeps payer actions and own-credit wording out while configuration is unknown", () => {
    const knownState = resting("suspended", { team: false });
    if (knownState.kind !== "resting") {
      throw new Error("expected a resting sandbox fixture");
    }
    const unresolved = { ...knownState, configuration: null };
    const line = lineOf(unresolved);

    expect(line?.place).toBe("slot");
    expect(line?.text).toBe("e2e-sbx-rest is suspended");
    render(<ChatSandboxFooter line={line} />);
    expect(screen.queryByRole("button", { name: "Add credits ↗" })).toBeNull();
    expect(screen.queryByText(/uses your credits/)).toBeNull();
  });

  it.each([
    [
      "suspended",
      "e2e-sbx-rest is suspended · your next message resumes it · $0.21 an hour while awake · uses your credits",
    ],
    [
      "stopped",
      "e2e-sbx-rest is stopped · your next message starts it from a cold boot · $0.21 an hour while awake · uses your credits",
    ],
  ] as const)(
    "says a %s sandbox wakes on the next message, what it costs and whose credits",
    (state, line) => {
      render(
        <ChatSandboxFooter line={lineOf(resting(state, { team: false }))} />,
      );

      expect(document.body.textContent).toContain(line);
    },
  );

  it.each(["suspended", "stopped"] as const)(
    "shows the offered range for an auto-sized sandbox that is %s",
    (state) => {
      const base = resting(state, { team: false });
      if (base.kind !== "resting")
        throw new Error("Expected a resting sandbox");
      const growing = {
        ...base.sandbox,
        diskMb: 51_200,
        grows: { cpus: 16, memoryMb: 65_536 },
        // Last awake at 4/8; the range starts at the 2/4 quote.
        priceMcPerHour: {
          awakeMc: 263,
          suspendedMc: 7,
          stoppedMc: 7,
          offer: { startAwakeMc: 135, ceilingAwakeMc: 1_444 },
        },
      };
      const { unmount } = render(
        <ChatSandboxFooter line={lineOf({ ...base, sandbox: growing })} />,
      );

      expect(document.body.textContent).toContain(
        "$0.14–$1.44 an hour while awake · uses your credits",
      );

      unmount();
      const team = resting(state, { team: true });
      if (team.kind !== "resting")
        throw new Error("Expected a team resting sandbox");
      render(
        <ChatSandboxFooter
          line={lineOf({ ...team, sandbox: { ...team.sandbox, ...growing } })}
        />,
      );
      expect(document.body.textContent).toContain(
        "$0.14–$1.44 an hour while awake · uses Acme's credits",
      );
    },
  );

  it("names Acme's credits for a team sandbox regardless of its wake payer", () => {
    const { unmount } = render(
      <ChatSandboxFooter
        line={lineOf(
          resting("suspended", {
            team: true,
            wakePayer: { userId: "priya", displayName: "Priya" },
          }),
        )}
      />,
    );
    expect(document.body.textContent).toContain("uses Acme's credits");
    expect(document.body.textContent).not.toContain("Storage while");
    expect(document.body.textContent).not.toContain("Other members can use it");
    unmount();

    render(
      <ChatSandboxFooter
        line={lineOf(resting("suspended", { team: true, wakePayer: null }))}
      />,
    );
    expect(document.body.textContent).toContain("uses Acme's credits");
    expect(document.body.textContent).not.toContain("Storage while");
    expect(document.body.textContent).not.toContain("Other members can use it");
  });

  it("offers no action and no offline or clone wording: the next message is the wake", () => {
    render(
      <ChatSandboxFooter line={lineOf(resting("stopped", { team: false }))} />,
    );

    expect(screen.queryByRole("button")).toBeNull();
    expect(document.body.textContent).not.toMatch(
      /offline|clone|unreachable|destroyed/i,
    );
  });
});

describe("<ChatSandboxFooter /> a frozen sandbox", () => {
  const FROZEN_AT = Date.UTC(2026, 9, 20, 6, 21);

  function frozen(team: boolean): ChatSandboxState {
    const base = resting("suspended", { team });
    if (base.kind !== "resting") throw new Error("expected a resting state");
    return {
      ...base,
      sandbox: { ...base.sandbox, frozen: true, frozenAt: FROZEN_AT },
    };
  }

  it("says the personal sandbox is frozen out of credits instead of promising the next message wakes it, and offers Add credits", () => {
    render(<ChatSandboxFooter line={lineOf(frozen(false))} />);

    const text = document.body.textContent;
    const stateLine = `${hostSandboxStateWord("suspended")} · ${HOST_FROZEN_WORD}`;
    expect(screen.getByText(stateLine).textContent).toBe(stateLine);
    const consequence = screen.getByText("Your credits ran out.");
    expect(consequence.className).toContain("wrap-anywhere");
    const clock = sandboxFrozenClock(FROZEN_AT);
    if (clock === null) throw new Error("expected a removal clock");
    const removal = screen.getByText(clock);
    expect(removal.textContent).toBe(clock);
    expect(removal.textContent).not.toContain(" at ");
    expect(text).not.toContain("your next message resumes it");
    expect(
      screen.queryByRole("link", { name: /add credits/i }) ??
        screen.queryByRole("button", { name: /add credits/i }),
    ).not.toBeNull();
  });

  it("omits the removal paragraph when the server sent no frozenAt", () => {
    const base = resting("suspended", { team: false });
    if (base.kind !== "resting") throw new Error("expected a resting state");
    render(
      <ChatSandboxFooter
        line={lineOf({
          ...base,
          sandbox: { ...base.sandbox, frozen: true, frozenAt: null },
        })}
      />,
    );

    const stateLine = `${hostSandboxStateWord("suspended")} · ${HOST_FROZEN_WORD}`;
    const stateParagraph = screen.getByText(stateLine);
    expect(stateParagraph.textContent).toBe(stateLine);
    const footer = stateParagraph.parentElement;
    if (footer === null) throw new Error("expected the frozen footer");
    expect(footer.querySelectorAll("p")).toHaveLength(2);
  });

  it("names the team's credits when frozen and offers Resume without payer wording", () => {
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: "viewer", userName: "V", email: "v@example.com" },
      contextMetadata: { userId: "viewer", username: "V" },
    });
    const base = frozen(true);
    if (base.kind !== "resting") throw new Error("expected a resting state");
    const state = {
      ...base,
      sandbox: {
        ...base.sandbox,
        wakePayer: { userId: "priya", displayName: "Priya" },
      },
    };
    render(<ChatSandboxFooter line={lineOf(state)} />);

    const payerLine = sandboxFrozenCause({
      kind: "team",
      teamId: "team-a",
      teamName: "Acme",
      environmentId: "team-a",
    });
    const paragraph = screen.getByText(payerLine);
    expect(paragraph.className).toContain("wrap-anywhere");
    expect(paragraph.parentElement?.className).toContain("flex-col");
    expect(screen.getByRole("button", { name: "Resume" }).textContent).toBe(
      "Resume",
    );
    expect(document.body.textContent).toContain("Acme's credits ran out.");
    expect(document.body.textContent).not.toContain(
      "Resuming changes the payer",
    );
  });
});

describe("<ChatSandboxFooter /> an awake sandbox that cannot be reached", () => {
  it("says it is running but not connected, with the last contact, and offers Stop and Details", async () => {
    render(<ChatSandboxFooter line={lineOf(unreachable(7))} />);

    expect(document.body.textContent).toContain(
      "e2e-sbx-live is running, but Traycer can’t connect · last contact 7 min ago",
    );

    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(h.mutate).toHaveBeenCalledTimes(1);
    expect(h.mutate.mock.calls[0]?.[0]).toBe("stop");
    expect(h.verbSandboxId).toContain("sbx-u");

    await userEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(useSandboxPageRequestStore.getState().request).toEqual({
      sandboxId: "sbx-u",
      created: null,
      returnTo: null,
    });
  });

  it("leaves the last contact out when none is known", () => {
    render(<ChatSandboxFooter line={lineOf(unreachable(null))} />);

    const text = document.body.textContent;
    expect(text).toContain(
      "e2e-sbx-live is running, but Traycer can’t connect",
    );
    expect(text).not.toContain("last contact");
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  });
});

describe("<ChatSandboxFooter /> no footer line", () => {
  const unresolved = resting("suspended", { team: true });

  it.each([
    ["none", { kind: "none" }],
    ["an unknown state", { kind: "pending", name: "e2e-sbx-p1" }],
    [
      "a resting sandbox before its configuration resolves, whose slot line says it",
      unresolved.kind === "resting"
        ? { ...unresolved, configuration: null }
        : unresolved,
    ],
  ] as const)("renders nothing for %s", (_case, state) => {
    const { container } = render(<ChatSandboxFooter line={lineOf(state)} />);

    expect(container.textContent).toBe("");
  });
});
