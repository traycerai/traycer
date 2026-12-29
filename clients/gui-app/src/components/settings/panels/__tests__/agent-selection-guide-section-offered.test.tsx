// What Settings > Agents does with a computer's guide, by the calls that
// computer says it offers. The page, its scope, its guide hooks and the host
// clients are real, so a save a computer cannot take raises the toast a person
// would see. Only the list of computers and their answers are stood in.
const SERVING = "host-a";
const PICKED = "host-b";

const mocks = vi.hoisted((): { clients: Map<string, unknown> } => ({
  clients: new Map(),
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const react = await import("react");
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  // The window's own client is the serving computer's; the page provides
  // another computer's over it.
  const windowBinding = {
    get hostClient() {
      return mocks.clients.get("host-a");
    },
  };
  const useHostBinding = () =>
    react.useContext(actual.HostRuntimeContext) ?? windowBinding;
  return {
    ...actual,
    useHostBinding,
    useHostClient: () => useHostBinding().hostClient,
  };
});
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-a",
}));
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const { hostEntryFixture } =
    await import("@/lib/environment/__tests__/environment-test-support");
  const { MINIMUM_HOST_VERSION } =
    await import("@traycer-clients/shared/host-client/minimum-host-version");
  const options = hostOptionsFixture({
    hosts: [
      hostScopeOptionFixture({ hostId: "host-a", name: "Studio Mac" }),
      hostScopeOptionFixture({
        hostId: "host-b",
        name: "Build box",
        isActive: false,
        isLocalMachine: false,
        entry: {
          ...hostEntryFixture("host-b"),
          version: MINIMUM_HOST_VERSION,
        },
      }),
    ],
  });
  return { useHostOptions: () => options };
});
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: (entry: { readonly hostId: string } | null) =>
    entry === null ? null : mocks.clients.get(entry.hostId),
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { EditorView } from "@uiw/react-codemirror";
import { toast } from "sonner";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import type {
  MockHandlerMap,
  MockHostMessenger,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  getNegotiatedHostMethods,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { AgentSelectionGuideSection } from "@/components/settings/panels/agent-selection-guide-section";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { serveComputer } from "@/lib/host/test-support/serving-computer";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

const GET = "agent.selectionGuide.getGlobal";
const SET = "agent.selectionGuide.setGlobal";
const RESET = "agent.selectionGuide.resetGlobalToDefault";
const EVERY_CALL = [GET, SET, RESET];
const SAVE_DEBOUNCE_MS = 600;

const SAVED_GUIDE = {
  content: "my guide",
  generatedDefaultContent: "the default",
};
const DEFAULT_GUIDE = {
  content: "the default",
  generatedDefaultContent: "the default",
};

type Guide = typeof SAVED_GUIDE;

type Computer = MockHostMessenger<HostRpcRegistry>;

/** An answer a computer keeps back until the test gives it. */
type HeldAnswer = {
  readonly promise: Promise<Guide>;
  readonly answer: (guide: Guide) => void;
};

/** Throws what a computer answers for a call it has said it does not offer. */
function refuseUnoffered(hostId: string, method: string): void {
  const offered = getNegotiatedHostMethods(hostId);
  if (offered === null || offered.has(method)) return;
  throw new HostRpcError({
    code: "E_HOST_UNSUPPORTED",
    message: "Unknown method",
    requestId: "req-guide",
    method,
    fatalDetails: null,
  });
}

/**
 * A computer holding a guide. `offered` is what its handshake said, or `null`
 * before one; `answers` replaces what it does for a call.
 */
function startComputer(
  hostId: string,
  offered: readonly string[] | null,
  answers: MockHandlerMap<HostRpcRegistry>,
): Computer {
  const { client, messenger } = buildEnvironmentClient({
    hostId,
    handlers: {
      [GET]: () => SAVED_GUIDE,
      [SET]: (params: { readonly content: string }) => {
        refuseUnoffered(hostId, SET);
        return { ...SAVED_GUIDE, content: params.content };
      },
      [RESET]: () => {
        refuseUnoffered(hostId, RESET);
        return DEFAULT_GUIDE;
      },
      ...answers,
    },
  });
  mocks.clients.set(hostId, client);
  if (offered !== null) recordNegotiatedHostMethods(hostId, offered);
  return messenger;
}

function sent(computer: Computer, method: string): unknown[] {
  return computer.calls
    .filter((call) => call.method === method)
    .map((call) => call.params);
}

function renderPage(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <AgentSelectionGuideSection />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

/** The guide's text box, whichever form of the page draws it. */
function guideBox(): HTMLElement {
  return screen.getByRole("textbox");
}

function editorView(): EditorView {
  const view = EditorView.findFromDOM(guideBox());
  if (view === null) throw new Error("Expected a CodeMirror editor");
  return view;
}

function guideText(): string {
  return editorView().state.doc.toString();
}

function canType(): boolean {
  return (
    guideBox().getAttribute("contenteditable") === "true" &&
    guideBox().getAttribute("aria-readonly") !== "true"
  );
}

/**
 * Hands the editor new text. It does so whether or not a person could type,
 * so a page that only looks read-only still has its save path tried.
 */
function changeText(text: string): void {
  act(() => {
    const view = editorView();
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
    });
  });
}

async function waitOutSaveDelay(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
  });
}

function withdrawDownTo(stillOffered: readonly string[]): void {
  act(() => recordNegotiatedHostMethods(SERVING, stillOffered));
}

function heldAnswer(): HeldAnswer {
  let answer: (guide: Guide) => void = () => undefined;
  const promise = new Promise<Guide>((resolve) => {
    answer = resolve;
  });
  return { promise, answer };
}

/** Gives a held answer and lets whatever was waiting on it run. */
async function answerAndWait(held: HeldAnswer, guide: Guide): Promise<void> {
  await act(async () => {
    held.answer(guide);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
  });
}

async function changeTextLeaveAndWait(text: string): Promise<void> {
  changeText(text);
  fireEvent.blur(guideBox());
  await waitOutSaveDelay();
}

function revertButton(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", {
    name: "Reset to default",
  });
}

function confirmReset(): void {
  fireEvent.click(revertButton());
  fireEvent.click(screen.getByTestId("confirm-action"));
}

let errorToast: MockInstance<typeof toast.error>;

beforeEach(() => {
  serveComputer(SERVING);
  vi.useFakeTimers({ shouldAdvanceTime: true });
  errorToast = vi.spyOn(toast, "error");
});

afterEach(() => {
  cleanup();
  // The editor library runs one interval for the whole worker. A fake one
  // dropped while it still runs is never started again, and every later editor
  // then holds back text it is given.
  vi.advanceTimersByTime(SAVE_DEBOUNCE_MS);
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetNegotiatedManifests();
  mocks.clients.clear();
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

describe.each([
  ["neither saving nor resetting", [GET]],
  ["resetting but not saving", [GET, RESET]],
])("a computer that offers %s", (_name, offered) => {
  it("shows the guide alone and read-only, with no revert, as the page read through the cloud does", async () => {
    startComputer(SERVING, offered, {});
    renderPage();
    await screen.findByRole("textbox", { name: "Agent selection guide" });

    expect(guideText()).toBe("my guide");
    expect(canType()).toBe(false);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByText("Saved")).toBeNull();
  });

  it("sends nothing and raises no toast or Not saved, whatever the editor is handed", async () => {
    const computer = startComputer(SERVING, offered, {});
    renderPage();
    await screen.findByRole("textbox");

    await changeTextLeaveAndWait("something else");

    expect.soft(sent(computer, SET)).toEqual([]);
    expect.soft(errorToast).not.toHaveBeenCalled();
    expect.soft(screen.queryByText("Not saved")).toBeNull();
  });
});

describe("a computer that offers saving but not resetting", () => {
  it("keeps the reset from being pressed and saves what is typed", async () => {
    const computer = startComputer(SERVING, [GET, SET], {});
    renderPage();
    await screen.findByRole("textbox");

    // The guide differs from the default, so only the missing call holds it.
    expect(revertButton().disabled).toBe(true);
    fireEvent.click(revertButton());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(canType()).toBe(true);
    await changeTextLeaveAndWait("a new guide");

    expect(sent(computer, SET)).toEqual([{ content: "a new guide" }]);
    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(revertButton().disabled).toBe(true);
    expect(errorToast).not.toHaveBeenCalled();
  });
});

describe("the computer the page talks to", () => {
  it.each([
    {
      name: "is read-only when the picked computer lacks the calls the serving one has",
      serving: EVERY_CALL,
      picked: [GET],
      typeable: false,
      saves: [],
    },
    {
      name: "saves to the picked computer when only the serving one lacks the calls",
      serving: [GET],
      picked: EVERY_CALL,
      typeable: true,
      saves: [{ content: "something else" }],
    },
  ])("$name", async ({ serving, picked, typeable, saves }) => {
    const servingComputer = startComputer(SERVING, serving, {});
    const pickedComputer = startComputer(PICKED, picked, {});
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: PICKED, hostName: "Build box" },
    });
    renderPage();
    await screen.findByRole("textbox");

    expect(canType()).toBe(typeable);
    await changeTextLeaveAndWait("something else");

    expect(sent(pickedComputer, SET)).toEqual(saves);
    expect(sent(servingComputer, SET)).toEqual([]);
  });
});

describe("a computer that stops offering a call while the page is open", () => {
  const SAVING_GONE = [
    ["saving alone", [GET, RESET]],
    ["both calls", [GET]],
  ] as const;

  it.each(SAVING_GONE)(
    "drops a draft still waiting to be saved when it withdraws %s",
    async (_name, stillOffered) => {
      const computer = startComputer(SERVING, EVERY_CALL, {});
      renderPage();
      await screen.findByRole("textbox");

      changeText("half a thought");
      withdrawDownTo(stillOffered);
      await waitOutSaveDelay();

      expect(sent(computer, SET)).toEqual([]);
      expect(errorToast).not.toHaveBeenCalled();
      expect(guideText()).toBe("my guide");
      expect(canType()).toBe(false);
      expect(screen.queryAllByRole("button")).toEqual([]);
    },
  );

  it.each(SAVING_GONE)(
    "does not send a save queued behind another one once it withdraws %s",
    async (_name, stillOffered) => {
      const firstSave = heldAnswer();
      const computer = startComputer(SERVING, EVERY_CALL, {
        [SET]: () => {
          refuseUnoffered(SERVING, SET);
          return firstSave.promise;
        },
      });
      renderPage();
      await screen.findByRole("textbox");
      await changeTextLeaveAndWait("the first edit");
      await changeTextLeaveAndWait("the second edit");

      withdrawDownTo(stillOffered);
      await answerAndWait(firstSave, {
        ...SAVED_GUIDE,
        content: "the first edit",
      });

      expect(sent(computer, SET)).toEqual([{ content: "the first edit" }]);
      expect(errorToast).not.toHaveBeenCalled();
      expect(guideText()).toBe("the first edit");
    },
  );

  it.each(SAVING_GONE)(
    "does not send a reset queued behind a save once it withdraws %s",
    async (_name, stillOffered) => {
      const save = heldAnswer();
      const computer = startComputer(SERVING, EVERY_CALL, {
        [SET]: () => save.promise,
      });
      renderPage();
      await screen.findByRole("textbox");
      changeText("an edit");
      // The confirmation opens before the delayed save has left.
      fireEvent.click(revertButton());
      await waitOutSaveDelay();
      expect(sent(computer, SET)).toEqual([{ content: "an edit" }]);
      fireEvent.click(screen.getByTestId("confirm-action"));

      withdrawDownTo(stillOffered);
      await answerAndWait(save, { ...SAVED_GUIDE, content: "an edit" });

      expect(sent(computer, RESET)).toEqual([]);
      expect(errorToast).not.toHaveBeenCalled();
    },
  );

  it("shows the result of a reset already on its way when it withdraws the save", async () => {
    const reset = heldAnswer();
    const computer = startComputer(SERVING, EVERY_CALL, {
      [RESET]: () => reset.promise,
    });
    renderPage();
    await screen.findByRole("textbox");
    confirmReset();
    await waitFor(() => expect(sent(computer, RESET)).toEqual([{}]));

    withdrawDownTo([GET, RESET]);
    await answerAndWait(reset, DEFAULT_GUIDE);

    expect(guideText()).toBe("the default");
    expect(canType()).toBe(false);
  });

  it("closes an open reset confirmation when it withdraws the reset", async () => {
    const computer = startComputer(SERVING, EVERY_CALL, {});
    renderPage();
    await screen.findByRole("textbox");
    fireEvent.click(revertButton());
    expect(screen.getByRole("dialog")).toBeTruthy();

    withdrawDownTo([GET, SET]);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(revertButton().disabled).toBe(true);
    expect(sent(computer, RESET)).toEqual([]);
  });
});

describe.each([
  ["a computer that offers both calls", EVERY_CALL],
  ["a computer that has not said what it offers", null],
])("%s", (_name, offered) => {
  it("goes from loading to the default, saves an edit, then resets it", async () => {
    const read = heldAnswer();
    const save = heldAnswer();
    const computer = startComputer(SERVING, offered, {
      [GET]: () => read.promise,
      [SET]: () => save.promise,
    });
    renderPage();

    await waitFor(() => expect(sent(computer, GET)).toHaveLength(1));
    expect(
      screen.getByRole("heading", { name: "Agent selection guide" }),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();

    await answerAndWait(read, DEFAULT_GUIDE);
    await screen.findByRole("textbox");
    expect(guideText()).toBe("the default");
    expect(canType()).toBe(true);
    expect(revertButton().disabled).toBe(true);
    expect(screen.getByText("Saved")).toBeTruthy();

    await changeTextLeaveAndWait("my own guide");
    expect(sent(computer, SET)).toEqual([{ content: "my own guide" }]);
    expect(screen.getByText("Saving…")).toBeTruthy();
    expect(canType()).toBe(true);
    expect(revertButton().disabled).toBe(true);

    await answerAndWait(save, { ...DEFAULT_GUIDE, content: "my own guide" });
    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(revertButton().disabled).toBe(false);

    confirmReset();
    await waitFor(() => expect(guideText()).toBe("the default"));
    expect(sent(computer, RESET)).toEqual([{}]);
    expect(revertButton().disabled).toBe(true);
    expect(errorToast).not.toHaveBeenCalled();
  });

  it("says Not saved and raises a toast when a save fails", async () => {
    startComputer(SERVING, offered, {
      [SET]: () => Promise.reject(new Error("The disk is full.")),
    });
    renderPage();
    await screen.findByRole("textbox");

    await changeTextLeaveAndWait("something else");

    expect(await screen.findByText("Not saved")).toBeTruthy();
    expect(errorToast).toHaveBeenCalledWith(
      "Couldn't save agent instructions.",
    );
    expect(canType()).toBe(true);
    expect(guideText()).toBe("something else");
  });
});

describe("a computer that offers both calls, when the read fails", () => {
  it("shows the load failure and no guide", async () => {
    startComputer(SERVING, EVERY_CALL, {
      [GET]: () => Promise.reject(new Error("The file could not be read.")),
    });
    renderPage();

    expect(
      await screen.findByText(
        "Couldn't load agent instructions for this host.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("a read that says the guide is read-only", () => {
  const LINE = {
    content: "The guide is turned off.",
    generatedDefaultContent: "the default",
    readOnly: true,
  };

  function open(
    answers: MockHandlerMap<HostRpcRegistry>,
    first: Guide | (Guide & { readOnly: boolean }),
  ) {
    let read = first;
    const computer = startComputer(SERVING, EVERY_CALL, {
      [GET]: () => read,
      ...answers,
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const runnerHost = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "https://authn.traycer.invalid",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    const mount = () =>
      render(
        <QueryClientProvider client={queryClient}>
          <RunnerHostProvider runnerHost={runnerHost}>
            <AgentSelectionGuideSection />
          </RunnerHostProvider>
        </QueryClientProvider>,
      );
    return {
      computer,
      mount,
      readAgain: async (next: Guide | (Guide & { readOnly: boolean })) => {
        read = next;
        await act(async () => {
          await queryClient.invalidateQueries();
          await vi.advanceTimersByTimeAsync(5);
        });
      },
    };
  }

  function heldRefusal() {
    let refuse: () => void = () => undefined;
    const promise = new Promise<Guide>((_resolve, reject) => {
      refuse = () => reject(new Error("The guide can't be changed here."));
    });
    return { promise, refuse };
  }

  function expectTheLineAlone(): void {
    expect(guideText()).toBe("The guide is turned off.");
    expect(canType()).toBe(false);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByText("Not saved")).toBeNull();
    expect(errorToast).not.toHaveBeenCalled();
  }

  it("shows the line alone though both calls are offered, and sends nothing", async () => {
    const { computer, mount } = open({}, LINE);
    mount();
    await screen.findByRole("textbox");
    expectTheLineAlone();
    await changeTextLeaveAndWait("something else");
    expect(sent(computer, SET)).toEqual([]);
  });

  it.each([[false], [undefined]])(
    "goes by what is offered when readOnly is %s",
    async (readOnly) => {
      const { computer, mount } = open(
        {},
        readOnly === undefined ? SAVED_GUIDE : { ...SAVED_GUIDE, readOnly },
      );
      mount();
      await screen.findByRole("textbox");
      expect(canType()).toBe(true);
      expect(revertButton().disabled).toBe(false);
      await changeTextLeaveAndWait("an edit");
      expect(sent(computer, SET)).toEqual([{ content: "an edit" }]);
    },
  );

  it("drops a draft still waiting out its delay", async () => {
    const { computer, mount, readAgain } = open({}, SAVED_GUIDE);
    mount();
    await screen.findByRole("textbox");
    changeText("half a thought");
    await readAgain(LINE);
    await waitOutSaveDelay();
    expect(sent(computer, SET)).toEqual([]);
    expectTheLineAlone();
  });

  it("sends no queued save, and the first one's answer does not bring the editor back", async () => {
    const first = heldAnswer();
    const { computer, mount, readAgain } = open(
      { [SET]: () => first.promise },
      SAVED_GUIDE,
    );
    mount();
    await screen.findByRole("textbox");
    await changeTextLeaveAndWait("the first edit");
    await changeTextLeaveAndWait("the second edit");
    await readAgain(LINE);
    await answerAndWait(first, { ...SAVED_GUIDE, content: "the first edit" });
    expect(sent(computer, SET)).toEqual([{ content: "the first edit" }]);
    expectTheLineAlone();
  });

  it("shows no failure for a save refused after the read, and sends nothing behind it", async () => {
    const first = heldRefusal();
    const { computer, mount, readAgain } = open(
      { [SET]: () => first.promise },
      SAVED_GUIDE,
    );
    mount();
    await screen.findByRole("textbox");
    await changeTextLeaveAndWait("the first edit");
    await changeTextLeaveAndWait("the second edit");
    await readAgain(LINE);
    await act(async () => {
      first.refuse();
      await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    });
    expect(sent(computer, SET)).toHaveLength(1);
    expectTheLineAlone();
  });

  it("sends no reset queued behind a save", async () => {
    const save = heldAnswer();
    const { computer, mount, readAgain } = open(
      { [SET]: () => save.promise },
      SAVED_GUIDE,
    );
    mount();
    await screen.findByRole("textbox");
    changeText("an edit");
    fireEvent.click(revertButton());
    await waitOutSaveDelay();
    fireEvent.click(screen.getByTestId("confirm-action"));
    await readAgain(LINE);
    await answerAndWait(save, { ...SAVED_GUIDE, content: "an edit" });
    expect(sent(computer, RESET)).toEqual([]);
    expectTheLineAlone();
  });

  it.each([["answered"], ["refused"]])(
    "a reset already sent and then %s changes nothing and says nothing",
    async (outcome) => {
      const answered = heldAnswer();
      const refused = heldRefusal();
      const { computer, mount, readAgain } = open(
        {
          [RESET]: () =>
            outcome === "answered" ? answered.promise : refused.promise,
        },
        SAVED_GUIDE,
      );
      mount();
      await screen.findByRole("textbox");
      confirmReset();
      await waitFor(() => expect(sent(computer, RESET)).toEqual([{}]));
      await readAgain(LINE);
      await act(async () => {
        if (outcome === "answered") answered.answer(DEFAULT_GUIDE);
        else refused.refuse();
        await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
      });
      expectTheLineAlone();
    },
  );

  it("drops a reset waiting in the computer's own queue behind another page's", async () => {
    const first = heldAnswer();
    const { computer, mount, readAgain } = open(
      { [RESET]: () => first.promise },
      SAVED_GUIDE,
    );
    const page = mount();
    await screen.findByRole("textbox");
    confirmReset();
    await waitFor(() => expect(sent(computer, RESET)).toHaveLength(1));
    page.unmount();
    mount();
    await screen.findByRole("textbox");
    confirmReset();
    await waitOutSaveDelay();
    expect(sent(computer, RESET)).toHaveLength(1);
    await readAgain(LINE);
    await answerAndWait(first, DEFAULT_GUIDE);
    expect(sent(computer, RESET)).toHaveLength(1);
    expectTheLineAlone();
  });

  it("brings the editor back when a later read is no longer readOnly", async () => {
    const { computer, mount, readAgain } = open({}, LINE);
    mount();
    await screen.findByRole("textbox");
    await readAgain(SAVED_GUIDE);
    expect(guideText()).toBe("my guide");
    expect(canType()).toBe(true);
    await changeTextLeaveAndWait("an edit");
    expect(sent(computer, SET)).toEqual([{ content: "an edit" }]);
  });

  it("keeps the confirmation closed when the reset is offered again", async () => {
    const { computer, mount } = open({}, SAVED_GUIDE);
    mount();
    await screen.findByRole("textbox");
    fireEvent.click(revertButton());
    expect(screen.getByRole("dialog")).toBeTruthy();
    withdrawDownTo([GET, SET]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    withdrawDownTo(EVERY_CALL);
    await waitFor(() => expect(revertButton().disabled).toBe(false));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(revertButton());
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByTestId("confirm-action"));
    await waitFor(() => expect(sent(computer, RESET)).toEqual([{}]));
  });
});
