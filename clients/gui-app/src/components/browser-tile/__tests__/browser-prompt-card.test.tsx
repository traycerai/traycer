import "../../../../__tests__/test-browser-apis";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent, {
  PointerEventsCheckLevel,
  type UserEvent,
} from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserPromptCard } from "@/components/browser-tile/browser-prompt-card";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import {
  __resetEpicDraftGuardForTests,
  epicHoldsUnsavedDraft,
} from "@/lib/epics/epic-draft-guard";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { startPagePrompts } from "@/lib/browser-view/guest/page-prompts";
import {
  browserGuestOverlay,
  clearBrowserGuestTilePlacement,
  focusBrowserGuest,
  isBrowserGuestFocused,
  setBrowserGuestTilePlacement,
  startPersistentBrowserGuestHost,
} from "@/lib/browser-view/guest/persistent-browser-guest-host";

const REGISTRATION = "reg-a";
const TILE = Symbol("tile");

describe("BrowserPromptCard", () => {
  let bridge: FakeBrowserViewBridge;
  let stop: () => void;
  let user: UserEvent;
  const focusPage = vi.fn<() => void>();

  beforeEach(() => {
    // jsdom has no stylesheet, so the card's pointer-events-auto class does
    // not override its overlay's inline pointer-events: none there.
    user = userEvent.setup({
      pointerEventsCheck: PointerEventsCheckLevel.Never,
    });
    focusPage.mockReset();
    bridge = new FakeBrowserViewBridge({});
    const stopHost = startPersistentBrowserGuestHost(bridge, {
      pointerDown: () => undefined,
      focus: () => undefined,
    });
    const stopPrompts = startPagePrompts(bridge);
    stop = () => {
      stopPrompts();
      stopHost();
    };
    bridge.emitGuestMountRequested({
      registrationId: REGISTRATION,
      partition: "persist:guest",
    });
    setBrowserGuestTilePlacement(TILE, {
      registrationId: REGISTRATION,
      instanceId: "tile-a",
      viewTabId: "view-a",
      viewTabKind: "epic",
      paneId: "pane-a",
      presented: true,
      viewport: null,
    });
    render(
      <BrowserPromptCard
        shown
        registrationId={REGISTRATION}
        focusPage={focusPage}
      />,
    );
  });

  afterEach(() => {
    cleanup();
    __resetEpicDraftGuardForTests();
    coolAllEpics();
    clearBrowserGuestTilePlacement(TILE, REGISTRATION);
    stop();
  });

  function open(
    promptId: string,
    registrationId: string,
    defaultValue: string,
  ): void {
    act(() => {
      bridge.emitPagePromptChange({
        kind: "opened",
        registrationId,
        promptId,
        message: `Name for ${promptId}?`,
        defaultValue,
      });
    });
  }

  function close(promptId: string): void {
    act(() => {
      bridge.emitPagePromptChange({
        kind: "closed",
        registrationId: REGISTRATION,
        promptId,
      });
    });
  }

  function input(): HTMLInputElement {
    const field = screen.getByLabelText("Prompt response");
    if (!(field instanceof HTMLInputElement)) throw new Error("no field");
    return field;
  }

  /** Focus in the guest's page, as its webview holds it. */
  function focusGuest(): void {
    const webview = document.querySelector<HTMLElement>("webview");
    if (webview === null) throw new Error("no webview");
    webview.tabIndex = 0;
    webview.focus();
  }

  it("shows the page's message and default text, and answers with what was typed", async () => {
    open("p1", REGISTRATION, "Ada");
    expect(screen.getByText("Name for p1?")).toBeTruthy();
    expect(input().value).toBe("Ada");

    await user.clear(input());
    await user.type(input(), "Grace");
    await user.click(screen.getByRole("button", { name: "OK" }));

    expect(bridge.pagePromptAnswers).toEqual([
      { promptId: "p1", accepted: true, text: "Grace" },
    ]);
  });

  it("draws the card over the page, in the guest's own overlay", () => {
    open("p1", REGISTRATION, "Ada");

    const card = input().closest("dialog");
    expect(card).not.toBeNull();
    expect(browserGuestOverlay(REGISTRATION)?.contains(card)).toBe(true);
  });

  it.each([
    { key: "{Enter}", answer: { accepted: true, text: "Ada" } },
    { key: "{Escape}", answer: { accepted: false, text: "" } },
  ])("answers on $key", async ({ key, answer }) => {
    open("p1", REGISTRATION, "Ada");
    input().focus();

    await user.keyboard(key);

    expect(bridge.pagePromptAnswers).toEqual([{ promptId: "p1", ...answer }]);
  });

  it.each([
    {
      how: "OK",
      act: () => user.click(screen.getByRole("button", { name: "OK" })),
    },
    { how: "Enter", act: () => user.type(input(), "{Enter}") },
  ])(
    "answers an untouched default with the page's own text on $how",
    async ({ act: answer }) => {
      const pageText = `Ada\nLovelace ${"x".repeat(20_000)}`;
      open("p1", REGISTRATION, pageText);

      await answer();

      expect(bridge.pagePromptAnswers).toEqual([
        { promptId: "p1", accepted: true, text: pageText },
      ]);
    },
  );

  it("cancels on Cancel", async () => {
    open("p1", REGISTRATION, "Ada");

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(bridge.pagePromptAnswers).toEqual([
      { promptId: "p1", accepted: false, text: "" },
    ]);
  });

  it("takes the focus of someone at the page, and gives it back before answering", async () => {
    focusGuest();
    open("p1", REGISTRATION, "Ada");
    expect(document.activeElement).toBe(input());
    const answer = vi.spyOn(bridge, "answerPagePrompt");

    await user.keyboard("Grace{Enter}");

    expect(bridge.pagePromptAnswers).toEqual([
      { promptId: "p1", accepted: true, text: "Grace" },
    ]);
    expect(focusPage.mock.invocationCallOrder[0]).toBeLessThan(
      answer.mock.invocationCallOrder[0],
    );
  });

  it("leaves the person's keys with the page when the card goes to the phone", () => {
    focusPage.mockImplementation(() => {
      focusBrowserGuest(REGISTRATION);
    });
    focusGuest();
    open("p1", REGISTRATION, "Ada");
    expect(document.activeElement).toBe(input());

    close("p1");

    expect(focusPage).toHaveBeenCalledOnce();
    expect(document.activeElement?.tagName).toBe("WEBVIEW");

    act(() => {
      bridge.emitGuestInputHeld({ registrationId: REGISTRATION, held: true });
    });

    expect(isBrowserGuestFocused(REGISTRATION)).toBe(true);
    expect(document.activeElement?.tagName).not.toBe("WEBVIEW");
  });

  it("leaves focus elsewhere alone", () => {
    const notes = document.createElement("input");
    document.body.append(notes);
    notes.focus();

    open("p1", REGISTRATION, "Ada");

    expect(document.activeElement).toBe(notes);
    notes.remove();
  });

  it("shows only this guest's prompts, the oldest first, until each is closed", () => {
    open("other", "reg-b", "Ada");
    expect(screen.queryByLabelText("Prompt response")).toBeNull();

    open("p1", REGISTRATION, "Ada");
    open("p2", REGISTRATION, "Ada");
    expect(screen.getByText("Name for p1?")).toBeTruthy();

    close("p1");
    expect(screen.getByText("Name for p2?")).toBeTruthy();
    close("p2");
    expect(screen.queryByLabelText("Prompt response")).toBeNull();
  });

  it("holds the open task's draft guard only when the prompt text differs from its default, and releases on close", async () => {
    cleanup();
    const EPIC_ID = "epic-browser-prompt";
    const handle = warmTask(EPIC_ID, []);
    render(
      <EpicSessionContext.Provider value={handle}>
        <BrowserPromptCard
          shown
          registrationId={REGISTRATION}
          focusPage={focusPage}
        />
      </EpicSessionContext.Provider>,
    );

    open("p1", REGISTRATION, "Ada");
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);

    await user.clear(input());
    await user.type(input(), "Grace");
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(true);

    await user.clear(input());
    await user.type(input(), "Ada");
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);

    await user.clear(input());
    await user.type(input(), "Grace");
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(true);

    await user.click(screen.getByRole("button", { name: "OK" }));
    close("p1");
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);
  });
});
