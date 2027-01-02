import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createAppQueryClient } from "@/lib/query-client";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import type { SetupAttempt } from "@traycer/protocol/host/environment-schemas";
import { MacSetupRow } from "../mac-setup-row";
import { SandboxRowLayout } from "../sandbox-row-layout";
import { SandboxRowQuickLook } from "../sandbox-row-quick-look";
import { SandboxRowMenu } from "../sandbox-row-menu";
import { openRowMenu } from "./sandbox-row-menu-fixture";
import { useState } from "react";

const hostId = "nightly-host";
const now = new Date(2027, 0, 2, 11, 24).getTime();
const run: SetupAttempt = {
  attemptId: "12345678-1234-4123-8123-123456789abc",
  itemRevision: 7,
  startedAt: now - 130000,
  endedAt: now,
  result: "failed",
  sandboxSetup: { trigger: "approval", startNumber: 1 },
  trigger: "change",
  stageReached: "running",
  exitStatus: 1,
  scriptHash: "a".repeat(64),
};
const state = vi.hoisted(() => ({
  editor: true,
  supported: true,
  attempts: [] as SetupAttempt[],
  request: vi.fn(),
  put: vi.fn<
    (input: {
      target: unknown;
      request: { bytesBase64: string };
    }) => Promise<{ ok: boolean }>
  >(),
  close: vi.fn(),
  navigate: vi.fn(),
  host: vi.fn(),
  current: true,
}));
const client = {
  request: state.request,
  getRequestContextUserId: () => "user",
};
const auth = {
  chosenSignIn: () => "session",
  signInCurrent: () => state.current,
};
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (id: string) => {
    state.host(id);
    return client;
  },
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: (_id: string, method: string) =>
    method === "environment.setup.attempts" || state.supported,
}));
vi.mock("@/hooks/host/use-host-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/host/use-host-query")>()),
  useHostQuery: () => ({ data: { attempts: state.attempts } }),
}));
vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-reads", () => ({
  useSandboxSetupIdentity: () => ({ userId: "user", auth }),
  useSandboxSetupSettings: () => ({
    isSuccess: true,
    data: {
      setup: { enabled: true },
      canEdit: state.editor,
      approved: {
        versionId: "approved",
        approvalNumber: 7,
        approvedAt: new Date(now - 240000).toISOString(),
      },
    },
  }),
}));
vi.mock("@/hooks/drafts/use-drafts-put-file-blob-mutation", () => ({
  useDraftsPutFileBlob: () => null,
  usePutFileBlob: () => state.put,
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ close: state.close }),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => state.navigate,
}));

function Row() {
  const [open, setOpen] = useState(false);
  return (
    <MacSetupRow
      name="nightly"
      hostId={hostId}
      environmentId="env"
      now={now}
      episode="wake"
      episodeNow={() => "wake"}
    >
      <SandboxRowLayout
        name="nightly"
        purpose={{ starter: null, purpose: null }}
        status={{
          dot: "awake",
          role: null,
          state: { text: "Awake", tone: "plain" },
          next: null,
        }}
        cost={{ figure: "Paid", hourly: false }}
        tick="none"
        onTick={vi.fn()}
        fold={null}
        menu={
          <SandboxRowMenu
            name="nightly"
            labelled={false}
            busy={false}
            groups={[
              [{ item: "open-terminal", label: "Open terminal", run: vi.fn() }],
            ]}
            open={open}
            onOpenChange={setOpen}
            triggerRef={null}
          />
        }
      />
      <SandboxRowQuickLook
        id="quick"
        sandboxId="sandbox"
        hostId={hostId}
        need={null}
        fix={null}
        focusRow={vi.fn()}
        sessions={{ kind: "unknown" }}
      />
    </MacSetupRow>
  );
}
function mount() {
  const queries = createAppQueryClient();
  return render(<Row />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queries}>{children}</QueryClientProvider>
    ),
  });
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  state.editor = true;
  state.supported = true;
  state.current = true;
  state.attempts = [run];
  state.request.mockResolvedValue({
    text: "system step stopped",
    before: null,
  });
  state.put.mockResolvedValue({ ok: true });
  __resetTabNavigationControllerForTesting();
});
afterEach(() => {
  cleanup();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  __resetTabNavigationControllerForTesting();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
describe("the Mac's setup on a running sandbox", () => {
  it("keeps the Mac usable, ignores later checkouts and shows only a proven result", async () => {
    state.attempts.push({
      ...run,
      sandboxSetup: { trigger: "checkout", startNumber: 1 },
      result: "succeeded",
    });
    mount();
    expect(screen.getByText("Awake · Setup failed")).toBeTruthy();
    expect(screen.getByText("Paid")).toBeTruthy();
    const menu = await openRowMenu("nightly");
    expect(menu.textContent).not.toContain("Setup");
    const facts = screen.getByTestId("sandboxes-row-quick-look");
    expect(facts.textContent).toContain(
      "The setup saved today, 11:20 failed here at 11:24.",
    );
    expect(facts.textContent).not.toContain("still has");
    expect(menu.textContent).toContain("Open terminal");
    expect(state.request).not.toHaveBeenCalled();
  });
  it("tracks start, timeout and success, dropping stale or unknown attempts", () => {
    state.attempts = [
      {
        ...run,
        endedAt: null,
        result: null,
        sandboxSetup: { trigger: "start", startNumber: 2 },
      },
    ];
    const view = mount();
    expect(screen.getByText("Awake · Setting up · 2:10")).toBeTruthy();
    expect(
      screen
        .getByTestId("sandboxes-row-dot")
        .classList.contains("border-warning"),
    ).toBe(true);
    state.attempts.push({ ...run, result: "timed_out" });
    view.rerender(<Row />);
    expect(screen.getByText("Log")).toBeTruthy();
    for (const attempt of [
      { ...run, itemRevision: 6 },
      { ...run, result: "cancelled" as const },
      { ...run, result: "succeeded" as const },
    ]) {
      state.attempts.push(attempt);
      view.rerender(<Row />);
      expect(screen.queryByText("Log")).toBeNull();
      expect(screen.getByText("Awake")).toBeTruthy();
    }
    expect(
      screen.getByTestId("sandboxes-row-quick-look").textContent,
    ).toContain("Has the setup saved today, 11:20.");
  });
  it("lets a viewer read just this Mac's log without offering a fix", async () => {
    state.editor = false;
    mount();
    expect(screen.queryByText("Ask the bot to fix")).toBeNull();
    fireEvent.click(screen.getByText("Log"));
    expect(await screen.findByText("system step stopped")).toBeTruthy();
    expect(state.host).toHaveBeenCalledWith(hostId);
    expect(state.request).toHaveBeenCalledWith("environment.setup.log", {
      environmentId: "env",
      attemptId: run.attemptId,
      before: null,
    });
  });
  it("retains the failure without controls on an old host or when the file is unavailable", async () => {
    state.supported = false;
    const view = mount();
    expect(screen.queryByText("Log")).toBeNull();
    state.supported = true;
    state.request.mockResolvedValue({ unavailable: true });
    view.rerender(<Row />);
    fireEvent.click(screen.getByText("Log"));
    await waitFor(() => expect(screen.queryByText("Log")).toBeNull());
    expect(screen.getByText("Awake · Setup failed")).toBeTruthy();
    expect(screen.queryByText("Ask the bot to fix")).toBeNull();
  });
  it.each([
    {
      result: "failed",
      exitStatus: 17,
      text: "Script exited with status 17\n",
    },
    { result: "timed_out", exitStatus: null, text: "Setup timed out.\n" },
    { result: "failed", exitStatus: null, text: "Setup failed.\n" },
  ] as const)(
    "attaches the silent run's log to the unsent draft ($text)",
    async ({ result, exitStatus, text }) => {
      mountTestSelectionAuthority({
        hosts: [{ hostId, kind: "sandbox", teamOwned: false, route: "relay" }],
        readyComputers: [hostId],
      });
      state.attempts = [{ ...run, result, exitStatus }];
      state.request.mockResolvedValue({ text, before: null });
      mount();
      fireEvent.click(screen.getByText("Log"));
      expect(await screen.findByText(text.trim())).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      fireEvent.click(screen.getByText("Ask the bot to fix"));
      await waitFor(() => expect(state.navigate).toHaveBeenCalledOnce());
      const [draft] = useLandingDraftStore.getState().drafts;
      expect(draft.namedHostId).toBe(hostId);
      expect(JSON.stringify(draft.content)).toContain(
        "Setup log · today, 11:24",
      );
      const [upload] = state.put.mock.calls[0];
      expect(upload.target).toEqual({ hostId, client });
      const payload = Buffer.from(
        upload.request.bytesBase64,
        "base64",
      ).toString("utf8");
      expect(payload).toContain(run.attemptId);
      expect(payload.split("\n\n").at(-1)).toBe(text);
    },
  );
  it("pins an unsent draft with only the last 64 KiB including the header on this host", async () => {
    mountTestSelectionAuthority({
      hosts: [{ hostId, kind: "sandbox", teamOwned: false, route: "relay" }],
      readyComputers: [hostId],
    });
    state.request.mockResolvedValue({
      before: null,
      text: "discard" + "🙂".repeat(20000) + "end",
    });
    mount();
    fireEvent.click(screen.getByText("Ask the bot to fix"));
    await waitFor(() => expect(state.navigate).toHaveBeenCalledOnce());
    const [draft] = useLandingDraftStore.getState().drafts;
    expect(draft.namedHostId).toBe(hostId);
    expect(JSON.stringify(draft.content)).toContain(
      "Setup failed on nightly. Fix it.",
    );
    expect(JSON.stringify(draft.content)).toContain("Setup log · today, 11:24");
    expect(JSON.stringify(draft.content)).not.toContain("🙂");
    const [upload] = state.put.mock.calls[0];
    expect(upload.target).toEqual({ hostId, client });
    const bytes = Buffer.from(upload.request.bytesBase64, "base64");
    expect(bytes.length).toBeLessThanOrEqual(64 * 1024);
    expect(bytes.length).toBeGreaterThan(64 * 1024 - 4);
    expect(bytes.toString()).toContain(run.attemptId);
    expect(bytes.toString()).not.toContain("�");
    expect(bytes.toString()).toMatch(/🙂end$/u);
    expect(state.request).toHaveBeenCalledOnce();
  });
  it("keeps Log available and opens no draft when the host refuses the attachment", async () => {
    state.put.mockResolvedValueOnce({ ok: false });
    mount();
    fireEvent.click(screen.getByText("Ask the bot to fix"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not ask the bot.",
    );
    expect(screen.getByText("Log")).toBeTruthy();
    expect(state.navigate).not.toHaveBeenCalled();
    expect(useLandingDraftStore.getState().drafts).toHaveLength(0);
  });
  it("drops the draft if the sign-in changed while reading", async () => {
    state.request.mockImplementationOnce(() => {
      state.current = false;
      return Promise.resolve({ before: null, text: "log" });
    });
    mount();
    fireEvent.click(screen.getByText("Ask the bot to fix"));
    await waitFor(() =>
      expect(
        screen.getByText("Ask the bot to fix").hasAttribute("disabled"),
      ).toBe(false),
    );
    expect(state.put).not.toHaveBeenCalled();
    expect(state.navigate).not.toHaveBeenCalled();
    expect(useLandingDraftStore.getState().drafts).toHaveLength(0);
  });
});
