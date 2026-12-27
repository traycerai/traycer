import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  type RenderResult,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  editorOf,
  typeInto,
} from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { ComposerMenu } from "@/components/chat/composer/menu/composer-menu";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "@/components/chat/composer/picker/composer-picker-store";
import { focusAnswerOnFramePress } from "@/components/chat/segments/answer-frame-press";
import { RequestAnswerEditor } from "@/components/chat/segments/request-answer-editor";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  mentionProviderRegistry,
  type MentionFlowStep,
} from "@/lib/composer/mentions";
import { DEFAULT_PULL_REQUEST_MENTION_FILTER } from "@/lib/composer/mentions/github-mention-rows";
import {
  EMPTY_STEP_CHROME,
  type MentionStepChrome,
} from "@/lib/composer/mentions/step-chrome";
import {
  selectGithubMentionFilter,
  useGithubMentionFilterStore,
} from "@/stores/composer/github-mention-filter-store";

const picker = vi.hoisted<{ store: ComposerPickerStore | null }>(() => ({
  store: null,
}));

// The editor reads the tile's host; rows are published by the test instead.
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-a",
}));
vi.mock("@/components/chat/composer/picker/use-mention-items", async () => ({
  ...(await vi.importActual<
    typeof import("@/components/chat/composer/picker/use-mention-items")
  >("@/components/chat/composer/picker/use-mention-items")),
  useMentionItems: (args: { readonly pickerStore: ComposerPickerStore }) => {
    picker.store = args.pickerStore;
  },
}));

afterEach(() => {
  cleanup();
  picker.store = null;
  useGithubMentionFilterStore.getState().resetForTests();
});

type AnswerChange = (content: JsonContent, text: string) => void;

const MENTION_ROOTS = { roots: [], fallbackToGlobal: false };

interface SurfaceState {
  readonly paneFocused: boolean;
  readonly tabSelected: boolean;
}

const ON_SCREEN: SurfaceState = { paneFocused: true, tabSelected: true };

function surface(state: SurfaceState, onChange: AnswerChange): ReactNode {
  return (
    <TooltipProvider>
      <PaneSurfaceActivityContext
        value={{ visible: true, focused: state.paneFocused }}
      >
        <TabBodySelectedContext value={state.tabSelected}>
          <div data-testid="scroller" style={{ overflow: "auto" }}>
            <div role="presentation" onMouseDown={focusAnswerOnFramePress}>
              <RequestAnswerEditor
                content={null}
                text=""
                accessibleName="Answer"
                placeholder="Type an answer"
                disabled={false}
                startLive={false}
                mentionRoots={MENTION_ROOTS}
                onChange={onChange}
                onEnter={null}
              />
            </div>
          </div>
          <button type="button">Outside</button>
        </TabBodySelectedContext>
      </PaneSurfaceActivityContext>
    </TooltipProvider>
  );
}

/** Resolves once the suggestion plugin has opened the picker's session. */
function pickerOpened(store: ComposerPickerStore): Promise<void> {
  return new Promise((resolve) => {
    const stop = store.subscribe((state) => {
      if (!state.open) return;
      stop();
      resolve();
    });
  });
}

/** Resolves once the editor has taken the suggestion's mark off its text. */
function suggestionEnded(input: HTMLElement): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      if (suggestionMark(input) !== null) return;
      observer.disconnect();
      resolve();
    };
    const observer = new MutationObserver(check);
    observer.observe(input, {
      subtree: true,
      childList: true,
      attributes: true,
    });
    check();
  });
}

function wiredStore(): ComposerPickerStore {
  if (picker.store === null) {
    throw new Error("the editor wired no picker store");
  }
  return picker.store;
}

interface OpenedMenu {
  readonly view: RenderResult;
  readonly input: HTMLElement;
  readonly store: ComposerPickerStore;
  readonly sessionId: number;
  readonly step: MentionFlowStep;
  readonly onChange: AnswerChange;
}

/** Activates the field, types `@`, and publishes one file row for it. */
async function openMentionMenu(): Promise<
  OpenedMenu & { readonly onChange: Mock<AnswerChange> }
> {
  const onChange = vi.fn<AnswerChange>();
  const view = render(surface(ON_SCREEN, onChange));
  fireEvent.focus(screen.getByRole("textbox", { name: "Answer" }));
  const input = screen.getByRole("textbox", { name: "Answer" });
  act(() => input.focus());
  const store = wiredStore();
  const opened = pickerOpened(store);
  typeInto(input, "@");
  await act(() => opened);
  const { sessionId, query, step } = store.getState();
  if (sessionId === null) throw new Error("expected an open picker session");
  act(() => {
    store.getState().setItems({
      sessionId,
      kind: "mention",
      query,
      slashScope: null,
      step,
      items: [
        {
          id: "mention:notes.md",
          kind: "mention",
          entry: {
            id: "mention:notes.md",
            labelPrefix: null,
            label: "notes.md",
            detail: "",
            description: "",
            searchText: null,
            disabledReason: null,
            icon: <span />,
            action: {
              kind: "complete",
              mention: {
                kind: "mention",
                contextType: "file",
                path: "notes.md",
                pathKind: "file",
                relPath: "notes.md",
                absolutePath: "/repo/notes.md",
                workspacePath: "/repo",
                hostId: null,
                hostName: null,
                label: "notes.md",
                description: "",
              },
            },
            updatedAt: null,
            archived: false,
            dormant: false,
            preview: null,
          },
        },
      ],
      loading: false,
      loadFailed: false,
      retryLoad: null,
    });
  });
  return { view, input, store, sessionId, step, onChange };
}

function menu(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-slot="composer-menu"]');
}

/** The editor's mark on the `@` word of a live suggestion. */
function suggestionMark(input: HTMLElement): Element | null {
  return input.querySelector("[data-decoration-id]");
}

function publishChrome(opened: OpenedMenu, chrome: MentionStepChrome): void {
  act(() => {
    opened.store.getState().setStepChrome({
      sessionId: opened.sessionId,
      step: opened.step,
      chrome,
    });
  });
}

function refreshChrome(onRefresh: () => Promise<void>): MentionStepChrome {
  return {
    ...EMPTY_STEP_CHROME,
    refresh: {
      onRefresh,
      refreshing: false,
      targetKey: "files",
      label: "Refresh files",
      timeoutMs: 1_000,
    },
  };
}

/** The pull request section's bar: the filter funnel, then Refresh. */
const PULL_REQUEST_CHROME: MentionStepChrome = {
  ...refreshChrome(() => Promise.resolve()),
  filter: {
    section: "pull-requests",
    epicId: null,
    repositories: [],
    selected: DEFAULT_PULL_REQUEST_MENTION_FILTER,
  },
};

function shiftTab(input: HTMLElement): void {
  fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
}

/**
 * Moves focus, checking the menu between the two halves: Chromium renders
 * after `focusout` and before `focusin`, which jsdom runs as one batch.
 */
function moveFocusKeepingMenu(
  input: HTMLElement,
  from: HTMLElement,
  to: HTMLElement,
): void {
  fireEvent.focusOut(from, { relatedTarget: to });
  expectMenuOpen(input);
  act(() => to.focus());
  expect(document.activeElement).toBe(to);
  expectMenuOpen(input);
}

function expectMenuOpen(input: HTMLElement): void {
  expect(menu()).not.toBeNull();
  expect(suggestionMark(input)).not.toBeNull();
}

function expectMenuClosed(input: HTMLElement): void {
  expect(menu()).toBeNull();
  expect(suggestionMark(input)).toBeNull();
}

describe("RequestAnswerEditor mention menu", () => {
  it("lists the rows for @ and inserts the one clicked", async () => {
    const { input, onChange } = await openMentionMenu();
    const listbox = within(document.body).getByRole("listbox");
    expect(menu()?.contains(listbox)).toBe(true);

    fireEvent.mouseDown(within(listbox).getByRole("option"));

    expect(JSON.stringify(editorOf(input).getJSON())).toContain(
      '"type":"mention"',
    );
    expect(onChange.mock.lastCall?.[1].trim()).toBe("@notes.md");
    expect(menu()).toBeNull();
  });

  it("stays open as focus moves between the menu's own controls", async () => {
    const opened = await openMentionMenu();
    publishChrome(opened, PULL_REQUEST_CHROME);

    shiftTab(opened.input);
    const filter = screen.getByRole("button", { name: "Filter" });
    expect(document.activeElement).toBe(filter);
    expectMenuOpen(opened.input);

    moveFocusKeepingMenu(
      opened.input,
      filter,
      screen.getByRole("button", { name: "Refresh files" }),
    );
  });

  it("applies a filter pressed in the popover inside the answer's frame", async () => {
    const opened = await openMentionMenu();
    publishChrome(opened, PULL_REQUEST_CHROME);
    shiftTab(opened.input);
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    const merged = screen.getByRole("radio", { name: "Merged" });

    const open = screen.getByRole("radio", { name: "Open" });
    act(() => open.focus());
    moveFocusKeepingMenu(
      opened.input,
      open,
      screen.getByRole("radio", { name: "Everyone" }),
    );

    // The frame must leave a press that only bubbles to it through React.
    expect(fireEvent.mouseDown(screen.getByText("Merged"))).toBe(true);
    expect(document.activeElement).not.toBe(opened.input);
    fireEvent.click(merged);

    expect(
      selectGithubMentionFilter(
        useGithubMentionFilterStore.getState(),
        null,
        "pull-requests",
      ),
    ).toMatchObject({ state: "merged" });
    expect(screen.queryByRole("radio", { name: "Merged" })).not.toBeNull();
    expectMenuOpen(opened.input);
  });

  it("hands focus back to the editor when Refresh is pressed from the keyboard", async () => {
    const opened = await openMentionMenu();
    const reading = Promise.withResolvers<void>();
    publishChrome(
      opened,
      refreshChrome(() => reading.promise),
    );
    shiftTab(opened.input);
    const refresh = screen.getByRole<HTMLButtonElement>("button", {
      name: "Refresh files",
    });
    expect(document.activeElement).toBe(refresh);

    fireEvent.click(refresh);

    expect(document.activeElement).toBe(opened.input);
    expect(refresh.disabled).toBe(true);
    expectMenuOpen(opened.input);
    await act(async () => {
      reading.resolve();
      await reading.promise;
    });
  });

  it("takes over from another composer's open menu", async () => {
    const other = createComposerPickerStore();
    const dismiss = vi.fn(() => other.getState().close());
    render(
      <ComposerMenu
        pickerStore={other}
        replyRow={null}
        menuCopy={mentionProviderRegistry.menuCopy}
        listboxId={null}
      />,
    );
    act(() => {
      other.getState().openPicker({
        sessionId: -1,
        kind: "mention",
        slashScope: null,
        slashTrigger: null,
        range: { from: 1, to: 2 },
        query: "",
        commit: () => undefined,
        dismiss,
        focusEditor: null,
        clientRect: null,
      });
    });
    expect(menu()).not.toBeNull();
    // Chrome ahead of the answer's menu in the document, as another mounted
    // menu's is: Shift+Tab must not land on it.
    const stray = document.createElement("div");
    stray.setAttribute("data-mention-step-chrome", "true");
    stray.append(document.createElement("button"));
    document.body.prepend(stray);

    const opened = await openMentionMenu();
    publishChrome(
      opened,
      refreshChrome(() => Promise.resolve()),
    );
    shiftTab(opened.input);

    expect(dismiss).toHaveBeenCalledOnce();
    expect(
      document.querySelectorAll('[data-slot="composer-menu"]'),
    ).toHaveLength(1);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Refresh files" }),
    );
    stray.remove();
  });

  it.each([
    {
      scrolled: "the scroller around the answer",
      scrollerOf: () => screen.getByTestId("scroller"),
    },
    {
      scrolled: "the answer's own lines",
      scrollerOf: (input: HTMLElement) => input,
    },
  ])(
    "closes once the caret is scrolled out of $scrolled",
    async ({ scrollerOf }) => {
      const { input, store } = await openMentionMenu();
      const scroller = scrollerOf(input);
      vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 300, 100),
      );
      // jsdom lays nothing out, so the caret's place is stated.
      const scrollCaretTo = (y: number): void => {
        act(() => {
          store.setState({ clientRect: () => new DOMRect(10, y, 1, 20) });
          fireEvent.scroll(scroller);
        });
      };

      scrollCaretTo(90);
      expectMenuOpen(input);

      scrollCaretTo(100);
      // A dismissal ends the suggestion plugin's session after the store's.
      await act(() => suggestionEnded(input));
      expectMenuClosed(input);
    },
  );

  it("closes on Escape from its controls and returns to the answer", async () => {
    const opened = await openMentionMenu();
    publishChrome(
      opened,
      refreshChrome(() => Promise.resolve()),
    );
    shiftTab(opened.input);
    const refresh = screen.getByRole("button", { name: "Refresh files" });
    expect(document.activeElement).toBe(refresh);

    fireEvent.keyDown(refresh, { key: "Escape" });

    expect(document.activeElement).toBe(opened.input);
    await act(() => suggestionEnded(opened.input));
    expectMenuClosed(opened.input);
  });

  it("returns to the answer when Back is clicked from the menu's controls", async () => {
    const opened = await openMentionMenu();
    const step: MentionFlowStep = {
      kind: "provider",
      providerId: "pull-requests",
      stepId: "pull-requests",
      workspacePath: null,
    };
    act(() => {
      opened.store.getState().setStep(step);
      opened.store.getState().setItems({
        sessionId: opened.sessionId,
        kind: "mention",
        query: "",
        slashScope: null,
        step,
        items: [
          {
            id: "mention:back",
            kind: "mention",
            entry: {
              id: "mention:back",
              labelPrefix: null,
              label: "Back",
              detail: "",
              description: "",
              searchText: null,
              disabledReason: null,
              icon: <span />,
              action: { kind: "back" },
              updatedAt: null,
              archived: false,
              dormant: false,
              preview: null,
            },
          },
        ],
        loading: false,
        loadFailed: false,
        retryLoad: null,
      });
    });
    publishChrome({ ...opened, step }, PULL_REQUEST_CHROME);
    shiftTab(opened.input);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Filter" }),
    );

    fireEvent.mouseDown(screen.getByRole("option", { name: "Back" }));

    expect(screen.queryByRole("button", { name: "Filter" })).toBeNull();
    expect(document.activeElement).toBe(opened.input);
    expectMenuOpen(opened.input);
  });

  it("closes when focus leaves the editor for somewhere else", async () => {
    const { input } = await openMentionMenu();

    act(() => screen.getByRole("button", { name: "Outside" }).focus());

    expectMenuClosed(input);
  });

  it("closes when focus leaves the menu's controls for somewhere else", async () => {
    const opened = await openMentionMenu();
    publishChrome(
      opened,
      refreshChrome(() => Promise.resolve()),
    );
    shiftTab(opened.input);

    act(() => screen.getByRole("button", { name: "Outside" }).focus());

    expectMenuClosed(opened.input);
  });

  it.each([
    { lost: "its pane loses focus", paneFocused: false, tabSelected: true },
    { lost: "its tab is deselected", paneFocused: true, tabSelected: false },
  ])("closes when $lost", async ({ paneFocused, tabSelected }) => {
    const { view, input, store, onChange } = await openMentionMenu();
    expectMenuOpen(input);

    view.rerender(surface({ paneFocused, tabSelected }, onChange));

    expect(store.getState().open).toBe(false);
    expectMenuClosed(input);
  });
});
