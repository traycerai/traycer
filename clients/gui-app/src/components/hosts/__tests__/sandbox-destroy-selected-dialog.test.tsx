import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { SandboxSessionReport } from "@/lib/sandboxes/sandbox-row-lines";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  agentSessionFixture,
  liveSessionReport,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { teamConfigSource } from "@/components/settings/panels/__tests__/team-config-source-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";

const state = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  /** What each host last said it runs, by host id; a host not here says nothing. */
  reports: new Map<string, SandboxSessionReport>(),
  /** Whether each host was being read at the last render, by host id. */
  reading: new Map<string, boolean>(),
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => state.binding,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ refreshHostFleet: vi.fn() }),
}));
vi.mock("@/lib/host/fleet-refresh", () => ({ requestFleetRefresh: vi.fn() }));
// A held report is handed back whether or not the host is being read, as a
// cached one is.
vi.mock("@/hooks/sandboxes/use-sandbox-session-report", () => ({
  useSandboxSessionReport: (hostId: string, read: boolean) => {
    state.reading.set(hostId, read);
    return {
      report: state.reports.get(hostId) ?? { kind: "unknown" },
      failed: false,
    };
  },
}));

import { SandboxDestroySelectedDialog } from "@/components/hosts/sandbox-destroy-selected-dialog";

function row(id: string, overrides: Partial<SandboxSummary>): SandboxSummary {
  return sandboxSummaryFixture({
    id,
    hostId: `host-${id}`,
    displayName: id,
    ...overrides,
  });
}

function running(count: number): SandboxSessionReport {
  return liveSessionReport(
    {
      agents: Array.from({ length: count }, (_, index) =>
        agentSessionFixture({ sessionId: `chat-${index}` }),
      ),
      terminals: [],
    },
    count > 0,
  );
}

function binding(): FakeSandboxBinding {
  if (state.binding === null) throw new Error("Expected a signed-in binding");
  return state.binding;
}

function serve(rows: readonly SandboxSummary[]): void {
  binding().auth.listSandboxes.mockResolvedValue({
    kind: "ok",
    response: { sandboxes: [...rows] },
  });
}

/** What of a listed row the tests wait to see read. */
function listedLabel(sandbox: SandboxSummary): string {
  return `${sandbox.displayName} ${sandbox.state} ${String(sandbox.frozen)}`;
}

/** The list the page under the dialog reads. */
function ListRead(): ReactNode {
  const { data } = useSandboxList(true);
  return (
    <output data-testid="list-read">
      {data?.sandboxes.map(listedLabel).join(", ")}
    </output>
  );
}

async function open(targets: readonly SandboxSummary[]) {
  serve(targets);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const onOpenChange = vi.fn<(open: boolean) => void>();
  const tree = (role: "editor" | "viewer") => (
    <QueryClientProvider client={client}>
      <ConfigurationSourceContext.Provider value={teamConfigSource(role)}>
        <ListRead />
        <SandboxDestroySelectedDialog
          targets={targets}
          onOpenChange={onOpenChange}
        />
      </ConfigurationSourceContext.Provider>
    </QueryClientProvider>
  );
  const view = render(tree("editor"));
  await waitFor(() =>
    expect(screen.getByTestId("list-read").textContent).not.toBe(""),
  );
  return {
    onOpenChange,
    /** The list's next answer carries `rows`. */
    listed: async (rows: readonly SandboxSummary[]): Promise<void> => {
      serve(rows);
      await act(() => client.refetchQueries());
      await waitFor(() =>
        expect(screen.getByTestId("list-read").textContent).toBe(
          rows.map(listedLabel).join(", "),
        ),
      );
    },
    /** A host's next report, drawn. */
    reported: (hostId: string, report: SandboxSessionReport): void => {
      state.reports.set(hostId, report);
      view.rerender(tree("editor"));
    },
    demote: (): void => view.rerender(tree("viewer")),
    promote: (): void => view.rerender(tree("editor")),
  };
}

function confirm(): HTMLButtonElement {
  return screen.getByTestId<HTMLButtonElement>("confirm-action");
}

function wordField(): HTMLElement | null {
  return screen.queryByTestId("sandbox-destroy-selected-word");
}

function typeWord(value: string): void {
  fireEvent.change(screen.getByTestId("sandbox-destroy-selected-word"), {
    target: { value },
  });
}

function dialogText(): string {
  return screen.getByTestId("confirm-destructive-dialog").textContent;
}

function targetLines(): string[] {
  return screen
    .getAllByTestId("sandbox-destroy-selected-target")
    .map((line) => line.textContent);
}

/** Watches what the dialog scrolls into view, until the test ends. */
function watchScrolls() {
  const scrolled = vi
    .spyOn(Element.prototype, "scrollIntoView")
    .mockImplementation(() => undefined);
  onTestFinished(() => scrolled.mockRestore());
  return scrolled;
}

function targetRow(index: number): HTMLElement {
  return screen.getAllByTestId("sandbox-destroy-selected-target")[index];
}

/** Presses the button, typing the word first when it is asked for. */
function press(): void {
  if (wordField() !== null) typeWord("destroy");
  fireEvent.click(confirm());
}

/** A first press the server refuses, leaving Retry, with nothing counted sent. */
async function pressAndFail(): Promise<void> {
  binding().auth.destroySandbox.mockResolvedValueOnce(
    refusal(503, "provider_unavailable"),
  );
  press();
  await screen.findByRole("button", { name: "Retry" });
  binding().auth.destroySandbox.mockClear();
}

/** Each destroy sent, as the sandbox and the guard the server is asked under. */
function sent(): (readonly [string, unknown])[] {
  return binding()
    .auth.destroySandbox.mock.calls.map(
      ([sandboxId, onlyIfIdle]) => [sandboxId, onlyIfIdle] as const,
    )
    .sort(([a], [b]) => a.localeCompare(b));
}

/** Sandboxes that wake between the press and the list the batch reads. */
const WOKEN_UNSEEN: readonly {
  readonly what: string;
  readonly opened: Partial<SandboxSummary>;
  readonly shown: Partial<SandboxSummary>;
  readonly fresh: Partial<SandboxSummary>;
  readonly reason: string;
}[] = [
  {
    what: "one opened awake and since shown suspended",
    opened: { state: "awake" },
    shown: { state: "suspended" },
    fresh: { state: "awake" },
    reason: "no longer idle",
  },
  {
    what: "one opened awake and since shown stopped",
    opened: { state: "awake" },
    shown: { state: "stopped" },
    fresh: { state: "awake" },
    reason: "no longer idle",
  },
  {
    what: "one opened suspending and since shown suspended",
    opened: { state: "suspending" },
    shown: { state: "suspended" },
    fresh: { state: "awake" },
    reason: "no longer idle",
  },
  {
    what: "one shown still being created",
    opened: { state: "creating" },
    shown: { state: "creating" },
    fresh: { state: "awake" },
    reason: "now awake",
  },
  {
    what: "one shown asleep and out of credits",
    opened: { state: "suspended", frozen: true },
    shown: { state: "suspended", frozen: true },
    fresh: { state: "awake", frozen: true },
    reason: "now awake",
  },
];

describe("Destroy the ticked sandboxes", () => {
  beforeEach(() => {
    state.binding = createFakeSandboxBinding();
    state.reports.clear();
    state.reading.clear();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "user-a" },
    });
  });
  afterEach(() => {
    cleanup();
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });

  it("asks for the word while a session runs, and sends the whole batch once however often it is pressed", async () => {
    state.reports.set("host-busy", running(1));
    const dialog = await open([
      row("busy", { state: "awake" }),
      row("rested", { state: "suspended" }),
    ]);

    expect(wordField()).not.toBeNull();
    expect(confirm().disabled).toBe(true);
    typeWord("destro");
    expect(confirm().disabled).toBe(true);
    typeWord("  DeStRoY  ");
    expect(confirm().disabled).toBe(false);
    act(() => {
      fireEvent.click(confirm());
      fireEvent.click(confirm());
    });

    await waitFor(() =>
      expect(dialog.onOpenChange).toHaveBeenCalledWith(false),
    );
    expect(sent()).toEqual([
      ["busy", false],
      ["rested", true],
    ]);
  });

  it("sends at once with nothing running, and closes when every target is destroyed or being destroyed", async () => {
    state.reports.set("host-quiet", running(0));
    const dialog = await open([
      row("quiet", { state: "awake" }),
      row("rested", { state: "stopped" }),
    ]);
    binding()
      .auth.destroySandbox.mockResolvedValueOnce({ kind: "ok", settled: true })
      .mockResolvedValueOnce({ kind: "ok", settled: false });

    expect(wordField()).toBeNull();
    expect(dialogText()).not.toContain("This ends");
    fireEvent.click(confirm());

    await waitFor(() =>
      expect(dialog.onOpenChange).toHaveBeenCalledWith(false),
    );
    expect(sent()).toEqual([
      ["quiet", false],
      ["rested", true],
    ]);
  });

  it("never asks over suspended, stopped or failed targets, and reads none of their hosts", async () => {
    for (const id of ["slept", "halted", "broken"]) {
      state.reports.set(`host-${id}`, running(2));
    }
    const dialog = await open([
      row("slept", { state: "suspended" }),
      row("halted", { state: "stopped" }),
      row("broken", { state: "failed" }),
    ]);

    expect(targetLines()).toEqual([
      "sleptSuspended",
      "haltedStopped",
      "brokenFailed to start",
    ]);
    expect(wordField()).toBeNull();
    expect(confirm().disabled).toBe(false);
    expect([...state.reading.values()]).toEqual([false, false, false]);
    press();

    await waitFor(() =>
      expect(dialog.onOpenChange).toHaveBeenCalledWith(false),
    );
    expect(sent()).toEqual([
      ["broken", true],
      ["halted", true],
      ["slept", true],
    ]);
  });

  it("names no number while one host cannot be read", async () => {
    state.reports.set("host-busy", running(2));
    await open([
      row("busy", { state: "awake" }),
      row("silent", { state: "awake" }),
    ]);

    expect(targetLines()).toEqual([
      "busy2 sessions running",
      "silentCan't tell what is running",
    ]);
    expect(wordField()).not.toBeNull();
    expect(dialogText()).toContain("This ends every session running on them.");
    expect(dialogText()).not.toContain("2 running");
  });

  it.each([
    [2, "This ends 2 running sessions."],
    [1, "This ends 1 running session."],
  ])(
    "counts the running sessions once every host is read (%i)",
    async (count, sentence) => {
      state.reports.set("host-busy", running(count));
      state.reports.set("host-quiet", running(0));
      await open([
        row("busy", { state: "awake" }),
        row("quiet", { state: "awake" }),
      ]);

      expect(dialogText()).toContain(sentence);
    },
  );

  it("stops reading a target that suspends while open, and drops the word it asked for", async () => {
    state.reports.set("host-busy", running(1));
    const busy = row("busy", { state: "awake" });
    const dialog = await open([busy]);
    expect(wordField()).not.toBeNull();
    expect(state.reading.get("host-busy")).toBe(true);

    await dialog.listed([{ ...busy, state: "suspended" }]);

    expect(wordField()).toBeNull();
    expect(confirm().disabled).toBe(false);
    expect(state.reading.get("host-busy")).toBe(false);
  });

  it("asks for the word once a target shown creating is awake with a session", async () => {
    state.reports.set("host-new", running(1));
    const created = row("new", { state: "creating" });
    const dialog = await open([created]);
    expect(targetLines()).toEqual(["newStill being created"]);
    expect(wordField()).toBeNull();

    await dialog.listed([{ ...created, state: "awake" }]);

    expect(wordField()).not.toBeNull();
    expect(confirm().disabled).toBe(true);
  });

  it("leaves a target shown suspended that has woken with sessions, and stays open naming it", async () => {
    const woken = row("woken", { state: "suspended" });
    const rested = row("rested", { state: "stopped" });
    const dialog = await open([woken, rested]);
    state.reports.set("host-woken", running(2));

    await dialog.listed([{ ...woken, state: "awake" }, rested]);

    expect(targetLines()[0]).toBe("woken2 sessions running");
    expect(wordField()).toBeNull();
    fireEvent.click(confirm());

    await screen.findByText("Skipped · no longer idle, left as it is");
    expect(targetLines()).toEqual([
      "wokenSkipped · no longer idle, left as it is",
      "restedDestroyed",
    ]);
    expect(sent()).toEqual([["rested", true]]);
    expect(dialog.onOpenChange).not.toHaveBeenCalled();
  });

  it("counts an out-of-credits target that is still awake, and destroys it awake", async () => {
    state.reports.set("host-owing", running(1));
    const dialog = await open([row("owing", { state: "awake", frozen: true })]);

    expect(state.reading.get("host-owing")).toBe(true);
    expect(dialogText()).toContain("This ends 1 running session.");
    expect(wordField()).not.toBeNull();
    press();

    await waitFor(() =>
      expect(dialog.onOpenChange).toHaveBeenCalledWith(false),
    );
    expect(sent()).toEqual([["owing", false]]);
  });

  it("asks again when a session starts while open", async () => {
    state.reports.set("host-quiet", running(0));
    const dialog = await open([row("quiet", { state: "awake" })]);
    expect(wordField()).toBeNull();
    expect(confirm().disabled).toBe(false);

    dialog.reported("host-quiet", running(1));

    expect(confirm().disabled).toBe(true);
    typeWord("destroy");
    expect(confirm().disabled).toBe(false);
  });

  it("says what became of each target, and retries only the failed ones under their own guards without asking again", async () => {
    state.reports.set("host-busy", running(1));
    const dialog = await open([
      row("busy", { state: "awake" }),
      row("rested", { state: "suspended" }),
      row("halted", { state: "stopped" }),
    ]);
    binding().auth.destroySandbox.mockImplementation((sandboxId) =>
      Promise.resolve(
        sandboxId === "halted"
          ? { kind: "ok", settled: true }
          : refusal(503, "provider_unavailable"),
      ),
    );
    typeWord("destroy");
    fireEvent.click(confirm());

    const reason =
      "Not destroyed · Sandboxes aren't available right now. Try again later.";
    await screen.findByRole("button", { name: "Retry" });
    expect(targetLines()).toEqual([
      `busy1 session running${reason}`,
      `restedSuspended${reason}`,
      "haltedDestroyed",
    ]);
    expect(wordField()).toBeNull();
    expect(dialog.onOpenChange).not.toHaveBeenCalled();

    binding().auth.destroySandbox.mockClear();
    binding().auth.destroySandbox.mockResolvedValue({
      kind: "ok",
      settled: true,
    });
    expect(confirm().disabled).toBe(false);
    fireEvent.click(confirm());

    await waitFor(() =>
      expect(dialog.onOpenChange).toHaveBeenCalledWith(false),
    );
    expect(sent()).toEqual([
      ["busy", false],
      ["rested", true],
    ]);
  });

  it("keeps a skipped target's reason once the next list read no longer has it", async () => {
    const woken = row("woken", { state: "suspended" });
    const dialog = await open([woken]);
    serve([{ ...woken, state: "awake" }]);
    fireEvent.click(confirm());
    await screen.findByText("Skipped · no longer idle, left as it is");

    await dialog.listed([]);

    expect(targetLines()).toEqual([
      "wokenSkipped · no longer idle, left as it is",
    ]);
    expect(dialog.onOpenChange).not.toHaveBeenCalled();
  });

  it("reads a failed target that has since left the list as already destroyed, and retries only the others", async () => {
    const gone = row("gone", { state: "suspended" });
    const kept = row("kept", { state: "stopped" });
    const dialog = await open([gone, kept]);
    binding().auth.destroySandbox.mockResolvedValue(
      refusal(503, "provider_unavailable"),
    );
    press();
    await screen.findByRole("button", { name: "Retry" });
    binding().auth.destroySandbox.mockClear();
    binding().auth.destroySandbox.mockResolvedValue({
      kind: "ok",
      settled: true,
    });

    await dialog.listed([kept]);

    expect(targetLines()[0]).toBe("goneAlready destroyed");
    press();
    await waitFor(() =>
      expect(dialog.onOpenChange).toHaveBeenCalledWith(false),
    );
    expect(sent()).toEqual([["kept", true]]);
  });

  it("sends nothing for a target that left the list before the press, and destroys the others", async () => {
    const gone = row("gone", { state: "suspended" });
    const kept = row("kept", { state: "stopped" });
    const dialog = await open([gone, kept]);

    await dialog.listed([kept]);

    expect(targetLines()).toEqual(["goneAlready destroyed", "keptStopped"]);
    press();
    await waitFor(() =>
      expect(dialog.onOpenChange).toHaveBeenCalledWith(false),
    );
    expect(sent()).toEqual([["kept", true]]);
  });

  it("closes once every target has left the list", async () => {
    const dialog = await open([row("gone", { state: "suspended" })]);

    await dialog.listed([]);

    expect(dialog.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("closes, naming nothing skipped, when the batch's read no longer has any target the page still lists", async () => {
    const dialog = await open([
      row("first", { state: "suspended" }),
      row("second", { state: "stopped" }),
    ]);
    serve([]);

    press();

    await waitFor(() =>
      expect(dialog.onOpenChange).toHaveBeenCalledWith(false),
    );
    expect(dialogText()).not.toContain("Skipped");
    expect(binding().auth.destroySandbox).not.toHaveBeenCalled();
  });

  it("reads one the batch's read no longer has as destroyed, beside one it skipped, with Retry off", async () => {
    const gone = row("gone", { state: "suspended" });
    const woken = row("woken", { state: "suspended" });
    const dialog = await open([gone, woken]);
    serve([{ ...woken, state: "awake" }]);

    press();

    await screen.findByText("Skipped · no longer idle, left as it is");
    expect(targetLines()).toEqual([
      "goneDestroyed",
      "wokenSkipped · no longer idle, left as it is",
    ]);
    expect(confirm().disabled).toBe(true);
    expect(dialog.onOpenChange).not.toHaveBeenCalled();
  });

  it("stays open while still sending, though every target has left the list", async () => {
    const dialog = await open([row("rested", { state: "suspended" })]);
    let answer: () => void = () => undefined;
    binding().auth.destroySandbox.mockReturnValue(
      new Promise((resolve) => {
        answer = () => resolve({ kind: "ok", settled: true });
      }),
    );
    press();
    await waitFor(() =>
      expect(binding().auth.destroySandbox).toHaveBeenCalled(),
    );

    await dialog.listed([]);

    expect(dialog.onOpenChange).not.toHaveBeenCalled();
    act(() => answer());
    await waitFor(() =>
      expect(dialog.onOpenChange).toHaveBeenCalledWith(false),
    );
  });

  it("keeps the number it sent in the title as rows leave the list, during the batch and after", async () => {
    const rested = row("rested", { state: "suspended" });
    const halted = row("halted", { state: "stopped" });
    const dialog = await open([rested, halted]);
    let refuse: () => void = () => undefined;
    binding().auth.destroySandbox.mockImplementation((sandboxId) =>
      sandboxId === "rested"
        ? Promise.resolve({ kind: "ok", settled: true })
        : new Promise((resolve) => {
            refuse = () => resolve(refusal(503, "provider_unavailable"));
          }),
    );
    press();
    await waitFor(() =>
      expect(binding().auth.destroySandbox).toHaveBeenCalledTimes(2),
    );

    await dialog.listed([halted]);

    expect(dialogText()).toContain("Destroy 2 sandboxes?");
    act(() => refuse());
    await screen.findByRole("button", { name: "Retry" });
    expect(dialogText()).toContain("Destroy 2 sandboxes?");
  });

  it("names a target by what it has since been renamed to", async () => {
    const before = row("before", { state: "suspended" });
    const dialog = await open([before]);

    await dialog.listed([{ ...before, displayName: "after" }]);

    expect(targetLines()).toEqual(["afterSuspended"]);
  });

  it("scrolls to the first target left as the batch ends, and not again when the list is next read", async () => {
    const rows = [
      row("first", { state: "suspended" }),
      row("second", { state: "suspended" }),
      row("woken", { state: "suspended" }),
      row("refused", { state: "suspended" }),
    ];
    const dialog = await open(rows);
    const woken = rows.map((sandbox) =>
      sandbox.id === "woken"
        ? { ...sandbox, state: "awake" as const }
        : sandbox,
    );
    serve(woken);
    binding().auth.destroySandbox.mockImplementation((sandboxId) =>
      Promise.resolve(
        sandboxId === "refused"
          ? refusal(503, "provider_unavailable")
          : { kind: "ok", settled: true },
      ),
    );
    const scrolled = watchScrolls();

    press();
    await screen.findByRole("button", { name: "Retry" });

    expect(scrolled.mock.calls).toEqual([[{ block: "nearest" }]]);
    expect(scrolled.mock.contexts[0]).toBe(targetRow(2));
    await dialog.listed(woken);
    await dialog.listed(woken.slice(2));
    expect(scrolled).toHaveBeenCalledTimes(1);
  });

  it("scrolls again when Retry ends, past a failed target that has since left the list", async () => {
    const gone = row("gone", { state: "suspended" });
    const kept = row("kept", { state: "stopped" });
    const dialog = await open([gone, kept]);
    binding().auth.destroySandbox.mockResolvedValue(
      refusal(503, "provider_unavailable"),
    );
    const scrolled = watchScrolls();
    press();
    await screen.findByRole("button", { name: "Retry" });
    expect(scrolled.mock.contexts).toEqual([targetRow(0)]);
    await dialog.listed([kept]);
    binding().auth.destroySandbox.mockClear();

    press();

    await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(2));
    expect(scrolled.mock.contexts[1]).toBe(targetRow(1));
    expect(scrolled.mock.calls[1]).toEqual([{ block: "nearest" }]);
    expect(sent()).toEqual([["kept", true]]);
  });

  it("leaves one that is being destroyed out of Retry", async () => {
    const dialog = await open([
      row("going", { state: "suspended" }),
      row("kept", { state: "stopped" }),
    ]);
    binding().auth.destroySandbox.mockImplementation((sandboxId) =>
      Promise.resolve(
        sandboxId === "going"
          ? { kind: "ok", settled: false }
          : refusal(503, "provider_unavailable"),
      ),
    );
    press();
    await screen.findByRole("button", { name: "Retry" });
    binding().auth.destroySandbox.mockClear();
    binding().auth.destroySandbox.mockResolvedValue({
      kind: "ok",
      settled: true,
    });

    press();

    await waitFor(() =>
      expect(dialog.onOpenChange).toHaveBeenCalledWith(false),
    );
    expect(sent()).toEqual([["kept", true]]);
  });

  it("refuses the button, sending nothing, once another account is signed in", async () => {
    await open([row("rested", { state: "suspended" })]);
    expect(confirm().disabled).toBe(false);

    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-b", username: "user-b" },
      });
    });

    expect(confirm().disabled).toBe(true);
    fireEvent.click(confirm());
    expect(binding().auth.destroySandbox).not.toHaveBeenCalled();
  });

  it("keeps a failed batch open on demotion, and lets only an editor retry it", async () => {
    const dialog = await open([row("rested", { state: "suspended" })]);
    binding().auth.destroySandbox.mockResolvedValueOnce(
      refusal(503, "provider_unavailable"),
    );
    fireEvent.click(confirm());
    await screen.findByRole("button", { name: "Retry" });

    dialog.demote();

    expect(confirm().disabled).toBe(true);
    expect(dialog.onOpenChange).not.toHaveBeenCalled();
    dialog.promote();
    expect(confirm().disabled).toBe(false);
  });

  it("closes, sending nothing, when the viewer loses the right to edit first", async () => {
    const dialog = await open([row("rested", { state: "suspended" })]);
    expect(confirm().disabled).toBe(false);

    dialog.demote();

    expect(dialog.onOpenChange).toHaveBeenCalledWith(false);
    expect(confirm().disabled).toBe(true);
    fireEvent.click(confirm());
    expect(binding().auth.destroySandbox).not.toHaveBeenCalled();
  });

  describe.each(["first press", "Retry"] as const)("on the %s", (attempt) => {
    it.each(WOKEN_UNSEEN)(
      "leaves $what that has woken by the time the list is read again",
      async ({ opened, shown, fresh, reason }) => {
        state.reports.set("host-raced", running(0));
        const raced = row("raced", opened);
        const dialog = await open([raced]);
        if (attempt === "Retry") await pressAndFail();
        await dialog.listed([{ ...raced, ...shown }]);
        serve([{ ...raced, ...fresh }]);

        press();

        await screen.findByText(`Skipped · ${reason}, left as it is`);
        expect(binding().auth.destroySandbox).not.toHaveBeenCalled();
      },
    );
  });

  it.each(["suspending", "stopping"] as const)(
    "leaves one shown still being created that is %s when the list is read again",
    async (now) => {
      const created = row("new", { state: "creating" });
      await open([created]);
      serve([{ ...created, state: now }]);

      press();

      await screen.findByText("Skipped · now awake, left as it is");
      expect(binding().auth.destroySandbox).not.toHaveBeenCalled();
    },
  );

  it("destroys one opened awake and since shown suspended only if it is still idle", async () => {
    const slept = row("slept", { state: "awake" });
    const dialog = await open([slept]);
    await dialog.listed([{ ...slept, state: "suspended" }]);

    press();

    await waitFor(() =>
      expect(dialog.onOpenChange).toHaveBeenCalledWith(false),
    );
    expect(sent()).toEqual([["slept", true]]);
  });

  it.each([
    { when: "only as the dialog opened", opened: true, shown: false },
    { when: "only by the press", opened: false, shown: true },
  ])(
    "leaves a target out of credits $when that no longer is",
    async ({ opened, shown }) => {
      state.reports.set("host-owing", running(0));
      const owing = row("owing", { state: "awake", frozen: opened });
      const dialog = await open([owing]);
      await dialog.listed([{ ...owing, frozen: shown }]);
      serve([{ ...owing, frozen: false }]);

      press();

      await screen.findByText(
        "Skipped · no longer out of credits, left as it is",
      );
      expect(binding().auth.destroySandbox).not.toHaveBeenCalled();
    },
  );

  it.each([
    { opened: "suspending", shown: "suspending" },
    { opened: "stopping", shown: "stopping" },
    { opened: "awake", shown: "suspending" },
    { opened: "awake", shown: "stopping" },
  ] as const)(
    "asks for the word and destroys awake one opened $opened and $shown at the press",
    async ({ opened, shown }) => {
      state.reports.set("host-moving", running(0));
      const moving = row("moving", { state: opened });
      const dialog = await open([moving]);
      await dialog.listed([{ ...moving, state: shown }]);

      expect(targetLines()).toEqual(["movingCan't tell what is running"]);
      expect(wordField()).not.toBeNull();
      press();

      await waitFor(() =>
        expect(dialog.onOpenChange).toHaveBeenCalledWith(false),
      );
      expect(sent()).toEqual([["moving", false]]);
    },
  );

  it("names no number from a report that is out of date", async () => {
    state.reports.set("host-busy", { kind: "stale", count: 2, at: 0 });
    await open([row("busy", { state: "awake" })]);

    expect(targetLines()).toEqual(["busyCan't tell what is running"]);
    expect(wordField()).not.toBeNull();
    expect(dialogText()).not.toContain("2 ");
  });

  it("leaves an asleep target that has run out of credits since the press", async () => {
    const owing = row("owing", { state: "suspended" });
    await open([owing]);
    serve([{ ...owing, frozen: true }]);

    press();

    await screen.findByText("Skipped · now out of credits, left as it is");
    expect(binding().auth.destroySandbox).not.toHaveBeenCalled();
  });
});
