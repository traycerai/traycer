import {
  cleanup,
  act,
  fireEvent,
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
  openLink: vi.fn<(url: string) => Promise<void>>(),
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
  useOpenLink: () => h.openLink,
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
import { RunnerHostContext } from "@/providers/runner-host-context";
import {
  BUYING_CASES,
  SAYS_OF_BUYING,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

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
    configuration: null,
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
  h.openLink.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  clearSandboxPageRequest();
  leaveBuyingCase();
});

describe("<ChatSandboxFooter /> a resting sandbox", () => {
  it("offers the sandbox page to change a lost payer only after membership is known", () => {
    const { status, shareableTeams } = useAuthStore.getState();
    const base = resting("suspended", { team: false });
    if (base.kind !== "resting") throw new Error("expected a resting state");
    const line = lineOf({
      ...base,
      sandbox: { ...base.sandbox, payerTeamId: "former" },
    });
    try {
      useAuthStore.setState({ status: "unverified", shareableTeams: [] });
      render(<ChatSandboxFooter line={line} typingStarts changeHost={null} />);
      expect(screen.queryByText(/The team no longer pays/)).toBeNull();
      act(() => useAuthStore.setState({ status: "signed-in" }));
      expect(
        screen.getByText(/The team no longer pays for this sandbox/),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Change who pays" }));
      expect(useSandboxPageRequestStore.getState().request?.sandboxId).toBe(
        base.sandbox.id,
      );
    } finally {
      act(() => useAuthStore.setState({ status, shareableTeams }));
    }
  });

  it("keeps payer actions and own-credit wording out while configuration is unknown", () => {
    const knownState = resting("suspended", { team: false });
    if (knownState.kind !== "resting") {
      throw new Error("expected a resting sandbox fixture");
    }
    const unresolved = { ...knownState, configuration: null };
    const line = lineOf(unresolved);

    expect(line?.place).toBe("slot");
    expect(line?.text).toBe("e2e-sbx-rest is suspended");
    render(<ChatSandboxFooter line={line} typingStarts changeHost={null} />);
    expect(screen.queryByRole("button", { name: "Add credits ↗" })).toBeNull();
    expect(screen.queryByText(/uses your credits/)).toBeNull();
  });

  it.each([
    [
      "suspended",
      "e2e-sbx-rest is suspended · resumes when you type · $0.21 an hour while awake · uses your credits",
      "e2e-sbx-rest is suspended · $0.21 an hour while awake · uses your credits",
    ],
    [
      "stopped",
      "e2e-sbx-rest is stopped · starts from a cold boot when you type · $0.21 an hour while awake · uses your credits",
      "e2e-sbx-rest is stopped · $0.21 an hour while awake · uses your credits",
    ],
  ] as const)(
    "says a %s sandbox starts on typing only over a message box, with what it costs and whose credits",
    (state, typing, noBox) => {
      const line = lineOf(resting(state, { team: false }));
      const { unmount } = render(
        <ChatSandboxFooter line={line} typingStarts changeHost={null} />,
      );

      expect(screen.getByRole("paragraph").textContent).toBe(typing);
      unmount();
      render(
        <ChatSandboxFooter
          line={line}
          typingStarts={false}
          changeHost={null}
        />,
      );
      expect(screen.getByRole("paragraph").textContent).toBe(noBox);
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
        <ChatSandboxFooter
          line={lineOf({ ...base, sandbox: growing })}
          typingStarts
          changeHost={null}
        />,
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
          typingStarts
          changeHost={null}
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
        typingStarts
        changeHost={null}
      />,
    );
    expect(document.body.textContent).toContain("uses Acme's credits");
    expect(document.body.textContent).not.toContain("Storage while");
    expect(document.body.textContent).not.toContain("Other members can use it");
    unmount();

    render(
      <ChatSandboxFooter
        line={lineOf(resting("suspended", { team: true, wakePayer: null }))}
        typingStarts
        changeHost={null}
      />,
    );
    expect(document.body.textContent).toContain("uses Acme's credits");
    expect(document.body.textContent).not.toContain("Storage while");
    expect(document.body.textContent).not.toContain("Other members can use it");
  });

  it.each([
    ["suspended", "Resume", "resume"],
    ["stopped", "Start", "start"],
  ] as const)(
    "offers %s sandbox one action, %s, and no offline or clone wording",
    async (state, label, verb) => {
      render(
        <ChatSandboxFooter
          line={lineOf(resting(state, { team: false }))}
          typingStarts
          changeHost={null}
        />,
      );

      expect(screen.getAllByRole("button")).toHaveLength(1);
      expect(document.body.textContent).not.toMatch(
        /offline|clone|unreachable|destroyed/i,
      );
      await userEvent.click(screen.getByRole("button", { name: label }));

      expect(h.mutate.mock.calls).toEqual([[verb]]);
      expect(h.verbSandboxId).toContain("sbx-r");
    },
  );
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

  it("says the personal sandbox is frozen out of credits instead of promising that typing starts it, and offers Add credits", () => {
    render(
      <ChatSandboxFooter
        line={lineOf(frozen(false))}
        typingStarts
        changeHost={null}
      />,
    );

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
    expect(text).not.toContain("when you type");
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
        typingStarts
        changeHost={null}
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
    render(
      <ChatSandboxFooter line={lineOf(state)} typingStarts changeHost={null} />,
    );

    const payerLine = sandboxFrozenCause({ kind: "team", teamName: "Acme" });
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

  const PERSONAL_CAUSE = {
    link: "Your credits ran out.",
    words: "Your credits ran out. You can add credit on our website.",
    nothing: "Your credits ran out.",
  } as const;

  it.each(BUYING_CASES)(
    "says as much about buying as $name may, for the person's own credits and a team's",
    (buyingCase) => {
      const runnerHost = createFakeRunnerHost({
        appStorefront: enterBuyingCase(buyingCase),
      });
      const footer = (team: boolean): ReactNode => (
        <RunnerHostContext value={runnerHost}>
          <ChatSandboxFooter
            line={lineOf(frozen(team))}
            typingStarts
            changeHost={null}
          />
        </RunnerHostContext>
      );
      const { unmount } = render(footer(false));

      expect(screen.getByText(PERSONAL_CAUSE[buyingCase.offer])).toBeTruthy();
      const add = screen.queryByRole("button", { name: "Add credits ↗" });
      if (buyingCase.offer === "link") {
        expect(add).not.toBeNull();
        expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Add credits ↗" }));
        expect(h.openLink.mock.calls.map(([url]) => url)).toEqual([
          "https://example.test/billing",
        ]);
      } else {
        expect(add).toBeNull();
        expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
      }
      if (buyingCase.offer === "nothing") {
        expect(document.body.textContent).not.toMatch(SAYS_OF_BUYING);
      }

      unmount();
      render(footer(true));
      expect(screen.getByText("Acme's credits ran out.")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Add credits ↗" }),
      ).toBeNull();
    },
  );
});

describe("<ChatSandboxFooter /> an awake sandbox that cannot be reached", () => {
  it("says it is running but not connected, with the last contact, and offers Stop and Details", async () => {
    render(
      <ChatSandboxFooter
        line={lineOf(unreachable(7))}
        typingStarts
        changeHost={null}
      />,
    );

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
    render(
      <ChatSandboxFooter
        line={lineOf(unreachable(null))}
        typingStarts
        changeHost={null}
      />,
    );

    const text = document.body.textContent;
    expect(text).toContain(
      "e2e-sbx-live is running, but Traycer can’t connect",
    );
    expect(text).not.toContain("last contact");
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  });
});

describe("<ChatSandboxFooter /> under a chat that can change host", () => {
  const CHANGE_HOST = <button type="button">Change host</button>;
  const frozen = resting("suspended", { team: true });

  it.each([
    [
      "suspended",
      resting("suspended", { team: false }),
      ["Resume", "Change host", "Details"],
      "sbx-r",
    ],
    [
      "stopped",
      resting("stopped", { team: false }),
      ["Start", "Change host", "Details"],
      "sbx-r",
    ],
    [
      "frozen",
      frozen.kind === "resting"
        ? { ...frozen, sandbox: { ...frozen.sandbox, frozen: true } }
        : frozen,
      ["Resume", "Change host", "Details"],
      "sbx-r",
    ],
    [
      "running but not connected",
      unreachable(null),
      ["Stop", "Change host", "Details"],
      "sbx-u",
    ],
  ] as const)(
    "offers every way on over a %s sandbox, and Details opens that sandbox",
    async (_case, state, labels, sandboxId) => {
      render(
        <ChatSandboxFooter
          line={lineOf(state)}
          typingStarts
          changeHost={CHANGE_HOST}
        />,
      );

      expect(
        screen.getAllByRole("button").map((button) => button.textContent),
      ).toEqual(labels);
      await userEvent.click(screen.getByRole("button", { name: "Details" }));
      expect(useSandboxPageRequestStore.getState().request?.sandboxId).toBe(
        sandboxId,
      );
    },
  );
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
    const { container } = render(
      <ChatSandboxFooter line={lineOf(state)} typingStarts changeHost={null} />,
    );

    expect(container.textContent).toBe("");
  });
});
