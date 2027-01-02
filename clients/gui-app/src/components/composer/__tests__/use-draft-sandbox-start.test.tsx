import {
  ACME_ACCOUNT,
  chooseAcme,
} from "@/hooks/sandboxes/__tests__/sandbox-payer-fixture";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { harness } from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";
import { runStagedSandbox } from "@/lib/sandboxes/staged-sandbox-run";
import { onTestFinished } from "vitest";
import { useDraftSandboxStart } from "@/components/composer/use-draft-sandbox-start";
import type { StagedSendSignInCheck } from "@/hooks/sandboxes/use-staged-send-sign-in-check";
import type { ComposerHostNoticeState } from "@/components/home/composer/composer-host-notice";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { useSandboxShapeMemoryStore } from "@/stores/composer/sandbox-shape-memory-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const run = vi.fn<(fresh: boolean) => void>();
const beforeSend = vi.fn<StagedSendSignInCheck["beforeSend"]>();
const refused = vi.fn<() => void>();
const creditGateProps = {
  signIn: { check: () => null, beforeSend } satisfies StagedSendSignInCheck,
  refused,
};

function signIn(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: userId },
  });
}

/** A draft whose textbox is the authored edit and whose Restore is not. */
function Probe(props: {
  readonly surfaceKey: string;
  readonly eligible: boolean;
  readonly initialText: string;
}) {
  const [text, setText] = useState(props.initialText);
  const start = useDraftSandboxStart({
    surfaceKey: props.surfaceKey,
    ownerId: "draft-1",
    eligible: props.eligible,
    hasDraft: text !== "",
    preparation: { run, costLine: "$0.12 an hour while awake" },
    ...creditGateProps,
  });
  return (
    <>
      <input
        aria-label="Draft"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          start.noteEdit();
        }}
      />
      <button type="button" onClick={() => setText("restored")}>
        Restore
      </button>
      <button type="button" onClick={start.beforeSubmit}>
        Submit
      </button>
      <div data-testid="line">{start.line}</div>
      <div data-testid="picker">{start.picker}</div>
    </>
  );
}

function mount(
  surfaceKey: string,
  target: StagedSandboxTarget,
  options: { readonly eligible: boolean; readonly initialText: string },
) {
  useStagedSandboxStore.getState().stage(surfaceKey, target);
  return render(
    <Probe
      surfaceKey={surfaceKey}
      eligible={options.eligible}
      initialText={options.initialText}
    />,
  );
}

async function type(): Promise<void> {
  await userEvent.type(screen.getByRole("textbox", { name: "Draft" }), "h");
}

function line() {
  return within(screen.getByTestId("line"));
}

const EMPTY = { eligible: true, initialText: "" } as const;
const TEAM_TARGET: StagedSandboxTarget = {
  ...STAGED_NEW_TARGET,
  configuration: { kind: "team", teamId: "team-1", teamName: "acme" },
};

beforeEach(() => {
  run.mockReset();
  beforeSend.mockReset();
  beforeSend.mockResolvedValue(null);
  refused.mockReset();
  useStagedSandboxStore.setState({ bySurface: {} });
  useSandboxShapeMemoryStore.setState({ autoStartByUser: {} });
  signIn("user-a");
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("a staged New sandbox on a draft", () => {
  it("starts nothing for a mounted composer or restored content", () => {
    mount("draft-a", STAGED_NEW_TARGET, {
      eligible: true,
      initialText: "restored",
    });
    expect(screen.queryByRole("button", { name: "Start once" })).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it("offers both starts once at the first authored edit and sends nothing", async () => {
    mount("draft-a", STAGED_NEW_TARGET, EMPTY);
    await type();
    await type();
    expect(screen.getByRole("button", { name: "Start once" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Always start when I type" }),
    ).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
    expect(readStagedSandbox("draft-a")).toMatchObject({
      sendTaken: false,
      openTerminal: false,
    });
  });

  function recordNextCreate(surface: string) {
    const { auth, directory, deps } = harness(
      { createSandbox: () => ({ kind: "network-error", detail: "offline" }) },
      true,
      1_000_000,
    );
    onTestFinished(() => directory.dispose());
    let done = Promise.resolve();
    run.mockImplementationOnce((fresh) => {
      done = runStagedSandbox(
        surface,
        fresh,
        { taskId: null, resume: false },
        deps,
      );
    });
    return async () => {
      await act(async () => {
        await done;
      });
      expect(auth.requests.map((request) => request.accountContext)).toEqual([
        ACME_ACCOUNT,
      ]);
    };
  }

  it("sends the account shown on Start once even when Settings changes during sign-in", async () => {
    chooseAcme();
    const check = Promise.withResolvers<ComposerHostNoticeState | null>();
    beforeSend.mockReturnValueOnce(check.promise);
    const sent = recordNextCreate("draft-a");
    mount("draft-a", STAGED_NEW_TARGET, EMPTY);
    await type();
    expect(line().getByText(/Acme/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Start once" }));
    expect(beforeSend).toHaveBeenCalledOnce();
    act(() => {
      useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
    });
    await act(async () => {
      check.resolve(null);
      await check.promise;
    });
    await sent();
  });

  it("asks again before typing spends Acme credits, then remembers that payer", async () => {
    useSandboxShapeMemoryStore.getState().setAutoStart("user-a", true);
    const first = mount("draft-a", STAGED_NEW_TARGET, EMPTY);
    act(() => chooseAcme());
    await type();
    expect(run).not.toHaveBeenCalled();
    await userEvent.click(
      line().getByRole("button", { name: "Always start when I type" }),
    );
    first.unmount();
    const sent = recordNextCreate("draft-b");
    mount("draft-b", STAGED_NEW_TARGET, EMPTY);
    await type();
    await sent();
  });

  it("cancels a typing start when the payer changes during sign-in", async () => {
    useSandboxShapeMemoryStore.getState().setAutoStart("user-a", true);
    const check = Promise.withResolvers<ComposerHostNoticeState | null>();
    beforeSend.mockReturnValueOnce(check.promise);
    mount("draft-a", STAGED_NEW_TARGET, EMPTY);
    await type();
    expect(beforeSend).toHaveBeenCalledOnce();
    act(() => chooseAcme());
    await act(async () => {
      check.resolve(null);
      await check.promise;
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("starts once on Start once and does not remember the choice", async () => {
    mount("draft-a", STAGED_NEW_TARGET, EMPTY);
    await type();
    await userEvent.click(screen.getByRole("button", { name: "Start once" }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(readStagedSandbox("draft-a")?.ownerId).toBe("draft-1");
    expect(useSandboxShapeMemoryStore.getState().autoStartByUser).toEqual({});
  });

  it("starts from the model picker before any typing", async () => {
    mount("draft-a", STAGED_NEW_TARGET, EMPTY);
    await userEvent.click(
      screen.getByRole("button", { name: "Start sandbox" }),
    );
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("offers nothing on a surface that is not eligible", async () => {
    mount("draft-a", STAGED_NEW_TARGET, { eligible: false, initialText: "" });
    await type();
    expect(screen.queryByRole("button", { name: "Start once" })).toBeNull();
  });

  it("keeps drafting without a start once the offer is dismissed", async () => {
    mount("draft-a", STAGED_NEW_TARGET, EMPTY);
    await type();
    await userEvent.click(
      screen.getByRole("button", {
        name: "Keep drafting without starting a sandbox",
      }),
    );
    await type();
    expect(screen.queryByRole("button", { name: "Start once" })).toBeNull();
    expect(run).not.toHaveBeenCalled();
    await userEvent.click(
      line().getByRole("button", { name: "Start sandbox" }),
    );
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("Always start when I type", () => {
  it("remembers the account and starts a later draft on its first edit", async () => {
    const first = mount("draft-a", STAGED_NEW_TARGET, EMPTY);
    await type();
    await userEvent.click(
      screen.getByRole("button", { name: "Always start when I type" }),
    );
    expect(
      useSandboxShapeMemoryStore.getState().autoStartByUser["user-a"],
    ).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    first.unmount();

    run.mockReset();
    mount("draft-b", STAGED_NEW_TARGET, EMPTY);
    expect(run).not.toHaveBeenCalled();
    await type();
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Start once" })).toBeNull();
  });

  it("is turned off from the line, so the next draft asks again", async () => {
    useSandboxShapeMemoryStore.getState().setAutoStart("user-a", true);
    const first = mount("draft-a", STAGED_NEW_TARGET, EMPTY);
    await type();
    await userEvent.click(
      line().getByRole("button", { name: "Turn off automatic startup" }),
    );
    expect(
      useSandboxShapeMemoryStore.getState().autoStartByUser["user-a"],
    ).toBe(false);
    first.unmount();

    run.mockReset();
    mount("draft-b", STAGED_NEW_TARGET, EMPTY);
    await type();
    expect(run).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Start once" })).toBeTruthy();
  });

  it("still turns off from the line after the stage is gone, with no offer and no start", async () => {
    mount("draft-a", STAGED_NEW_TARGET, EMPTY);
    await type();
    await userEvent.click(
      screen.getByRole("button", { name: "Always start when I type" }),
    );
    expect(run).toHaveBeenCalledTimes(1);

    act(() => useStagedSandboxStore.getState().clear("draft-a"));
    await userEvent.click(
      line().getByRole("button", { name: "Turn off automatic startup" }),
    );

    expect(
      useSandboxShapeMemoryStore.getState().autoStartByUser["user-a"],
    ).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Start once" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start sandbox" })).toBeNull();
  });

  it("spends its edit on a clear, so a later restore starts nothing", async () => {
    useSandboxShapeMemoryStore.getState().setAutoStart("user-a", true);
    mount("draft-a", STAGED_NEW_TARGET, {
      eligible: true,
      initialText: "restored",
    });
    await userEvent.clear(screen.getByRole("textbox", { name: "Draft" }));
    await userEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(run).not.toHaveBeenCalled();
  });

  it("does not start for another account", async () => {
    useSandboxShapeMemoryStore.getState().setAutoStart("user-a", true);
    signIn("user-b");
    mount("draft-a", STAGED_NEW_TARGET, EMPTY);
    await type();
    expect(run).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Start once" })).toBeTruthy();
  });

  it("keeps the legacy personal Always choice out of team startup", async () => {
    useSandboxShapeMemoryStore.getState().setAutoStart("user-a", true);
    mount("draft-a", TEAM_TARGET, EMPTY);
    await type();
    expect(run).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Start once" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Always start when I type" }),
    ).toBeTruthy();
    const teamOfferCopy = screen.getByTestId("line").textContent;
    expect(teamOfferCopy).toMatch(/acme/i);
    expect(teamOfferCopy).toMatch(/credits/i);
  });

  it("checks a team start with Send's credit gate and keeps the draft on refusal", async () => {
    beforeSend.mockResolvedValueOnce({
      kind: "refused",
      message: "Acme's team credits do not cover this sandbox.",
      action: null,
    });
    mount("draft-a", TEAM_TARGET, EMPTY);
    await type();

    await userEvent.click(screen.getByRole("button", { name: "Start once" }));
    await waitFor(() => expect(refused).toHaveBeenCalledTimes(1));

    expect(beforeSend).toHaveBeenCalledWith(
      expect.objectContaining({
        target: TEAM_TARGET,
      }),
    );
    expect(run).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Draft" })).toHaveProperty(
      "value",
      "h",
    );
  });

  it("continues a team start after Send's deferred credit check", async () => {
    const check = Promise.withResolvers<ComposerHostNoticeState | null>();
    beforeSend.mockReturnValueOnce(check.promise);
    mount("draft-a", TEAM_TARGET, EMPTY);
    await type();

    await userEvent.click(screen.getByRole("button", { name: "Start once" }));
    expect(run).not.toHaveBeenCalled();
    for (const name of [
      "Start once",
      "Always start when I type",
      "Start sandbox",
    ]) {
      const button = screen.getByRole("button", { name });
      expect(button).toHaveProperty("disabled", true);
      expect(within(button).getByTestId("draft-start-check")).toBeTruthy();
    }
    await act(async () => {
      check.resolve(null);
      await check.promise;
    });
    await waitFor(() => expect(run).toHaveBeenCalledExactlyOnceWith(false));

    expect(screen.getByRole("textbox", { name: "Draft" })).toHaveProperty(
      "value",
      "h",
    );
  });

  it("does not start a replaced stage after its balance check and keeps the text", async () => {
    const check = Promise.withResolvers<ComposerHostNoticeState | null>();
    beforeSend.mockReturnValueOnce(check.promise);
    mount("draft-a", TEAM_TARGET, EMPTY);
    await type();

    await userEvent.click(screen.getByRole("button", { name: "Start once" }));
    expect(beforeSend).toHaveBeenCalledTimes(1);
    act(() => {
      void useStagedSandboxStore
        .getState()
        .pick("draft-a", STAGED_NEW_TARGET, "picked-for-use");
    });
    await act(async () => {
      check.resolve(null);
      await check.promise;
    });

    expect(run).not.toHaveBeenCalled();
    expect(readStagedSandbox("draft-a")?.target).toEqual(STAGED_NEW_TARGET);
    expect(screen.getByRole("textbox", { name: "Draft" })).toHaveProperty(
      "value",
      "h",
    );
  });

  it("remembers Always when Send takes over during the balance check", async () => {
    const check = Promise.withResolvers<ComposerHostNoticeState | null>();
    beforeSend.mockReturnValueOnce(check.promise);
    const first = mount("draft-a", TEAM_TARGET, EMPTY);
    await type();

    await userEvent.click(
      screen.getByRole("button", { name: "Always start when I type" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(screen.queryAllByTestId("draft-start-check")).toHaveLength(0);
    await act(async () => {
      check.resolve(null);
      await check.promise;
    });

    expect(run).not.toHaveBeenCalled();
    first.unmount();
    mount("draft-b", TEAM_TARGET, EMPTY);
    await type();
    await waitFor(() => expect(run).toHaveBeenCalledExactlyOnceWith(false));
  });

  it("remembers Always for one team and account through the composer UI", async () => {
    const first = mount("draft-a", TEAM_TARGET, EMPTY);
    await type();
    const teamOfferCopy = screen.getByTestId("line").textContent;
    expect(teamOfferCopy).toMatch(/acme/i);
    expect(teamOfferCopy).toMatch(/credits/i);
    await userEvent.click(
      screen.getByRole("button", { name: "Always start when I type" }),
    );
    expect(run).toHaveBeenCalledTimes(1);
    first.unmount();

    run.mockReset();
    mount("draft-b", TEAM_TARGET, EMPTY);
    await type();
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Start once" })).toBeNull();
  });

  it("does not apply a team's Always choice to another team or account", async () => {
    const teamB: StagedSandboxTarget = {
      ...TEAM_TARGET,
      configuration: { kind: "team", teamId: "team-2", teamName: "beta" },
    };
    const first = mount("draft-a", TEAM_TARGET, EMPTY);
    await type();
    await userEvent.click(
      screen.getByRole("button", { name: "Always start when I type" }),
    );
    expect(run).toHaveBeenCalledTimes(1);
    first.unmount();

    run.mockReset();
    mount("draft-b", teamB, EMPTY);
    await type();
    expect(run).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Start once" })).toBeTruthy();
    cleanup();

    run.mockReset();
    signIn("user-b");
    mount("draft-c", TEAM_TARGET, EMPTY);
    await type();
    expect(run).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Start once" })).toBeTruthy();
  });

  it("never reboots a stage the person cancelled", async () => {
    useSandboxShapeMemoryStore.getState().setAutoStart("user-a", true);
    useStagedSandboxStore.getState().stage("draft-a", STAGED_NEW_TARGET);
    const requestId = useStagedSandboxStore
      .getState()
      .begin("draft-a", false, 1, false);
    render(<Probe surfaceKey="draft-a" eligible initialText="" />);
    await userEvent.click(line().getByRole("button", { name: "Cancel" }));
    await type();
    expect(run).not.toHaveBeenCalled();
    expect(readStagedSandbox("draft-a")?.clientRequestId).toBe(requestId);
  });
});
