import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { setMobileApp, setWebApp } from "@/lib/mobile-app";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  leavePageOnPurpose,
  reloadRendererWindow,
} from "@/lib/windows/browser-unload-protection";
import { ComposerPromptEditor } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import {
  editableIn,
  editorOf,
} from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import {
  buildDirtyHandle,
  createReloadMenu,
  holdTypedOpening,
} from "./window-reload-test-support";
import { WindowReloadProvider } from "../window-reload-provider";
import {
  clearOpeningSends,
  dropOpeningSend,
} from "@/stores/sandboxes/opening-send-store";

function renderProvider(runnerHost: IRunnerHost): void {
  render(
    <RunnerHostProvider runnerHost={runnerHost}>
      <WindowReloadProvider>{null}</WindowReloadProvider>
    </RunnerHostProvider>,
  );
}

function beforeUnloadEvent(): Event {
  return new Event("beforeunload", { cancelable: true });
}

function hasBeforeUnloadListener(
  calls: ReadonlyArray<readonly [string, ...unknown[]]>,
): boolean {
  return calls.some(([type]) => type === "beforeunload");
}

beforeEach(() => {
  setMobileApp(false);
  __getOpenEpicRegistryForTests().disposeAll();
});

afterEach(() => {
  cleanup();
  clearOpeningSends();
  __getOpenEpicRegistryForTests().disposeAll();
  setMobileApp(false);
  if (originalNavigationDescriptor === undefined) {
    Reflect.deleteProperty(window, "navigation");
  } else {
    Object.defineProperty(window, "navigation", originalNavigationDescriptor);
  }
  vi.restoreAllMocks();
});

const originalNavigationDescriptor = Object.getOwnPropertyDescriptor(
  window,
  "navigation",
);

describe("WindowReloadProvider browser unload protection", () => {
  it("adds the same beforeunload listener when dirty and removes it when clean", () => {
    const addListener = vi.spyOn(window, "addEventListener");
    const removeListener = vi.spyOn(window, "removeEventListener");
    renderProvider(createFakeRunnerHost({}));

    expect(hasBeforeUnloadListener(addListener.mock.calls)).toBe(false);

    act(() => {
      __getOpenEpicRegistryForTests().acquire("epic-reload", () =>
        buildDirtyHandle("epic-reload"),
      );
    });

    const registration = addListener.mock.calls.find(
      ([type]) => type === "beforeunload",
    );
    const registeredListener = registration?.[1];
    expect(registeredListener).toBeTypeOf("function");

    const dirtyUnload = beforeUnloadEvent();
    act(() => {
      window.dispatchEvent(dirtyUnload);
    });
    expect(dirtyUnload.defaultPrevented).toBe(true);

    act(() => {
      __getOpenEpicRegistryForTests().disposeAll();
    });

    expect(
      removeListener.mock.calls.some(
        ([type, listener]) =>
          type === "beforeunload" && listener === registeredListener,
      ),
    ).toBe(true);
    const cleanUnload = beforeUnloadEvent();
    act(() => {
      window.dispatchEvent(cleanUnload);
    });
    expect(cleanUnload.defaultPrevented).toBe(false);
  });

  it("guards unload only while text typed in an opening is held", () => {
    renderProvider(createFakeRunnerHost({}));

    let chatId = "";
    act(() => {
      chatId = holdTypedOpening();
    });
    const held = beforeUnloadEvent();
    act(() => {
      window.dispatchEvent(held);
    });
    expect(held.defaultPrevented).toBe(true);

    act(() => dropOpeningSend(chatId));
    const gone = beforeUnloadEvent();
    act(() => {
      window.dispatchEvent(gone);
    });
    expect(gone.defaultPrevented).toBe(false);
  });

  it("does not register the browser prompt in Electron", () => {
    const addListener = vi.spyOn(window, "addEventListener");
    __getOpenEpicRegistryForTests().acquire("epic-reload", () =>
      buildDirtyHandle("epic-reload"),
    );
    const runnerHost = Object.assign(createFakeRunnerHost({}), {
      menu: createReloadMenu(),
    });
    renderProvider(runnerHost);

    expect(hasBeforeUnloadListener(addListener.mock.calls)).toBe(false);
    const unload = beforeUnloadEvent();
    act(() => {
      window.dispatchEvent(unload);
    });
    expect(unload.defaultPrevented).toBe(false);
  });

  it("does not register the browser prompt in the native mobile app", () => {
    const addListener = vi.spyOn(window, "addEventListener");
    setMobileApp(true);
    __getOpenEpicRegistryForTests().acquire("epic-reload", () =>
      buildDirtyHandle("epic-reload"),
    );
    renderProvider(createFakeRunnerHost({}));

    expect(hasBeforeUnloadListener(addListener.mock.calls)).toBe(false);
    const unload = beforeUnloadEvent();
    act(() => {
      window.dispatchEvent(unload);
    });
    expect(unload.defaultPrevented).toBe(false);
  });

  it("keeps guarding unload after a dirty window's Navigation API reload is rejected", async () => {
    __getOpenEpicRegistryForTests().acquire("epic-reload", () =>
      buildDirtyHandle("epic-reload"),
    );
    renderProvider(createFakeRunnerHost({}));

    let rejectCommitted!: (error: Error) => void;
    const committed = new Promise<never>((_resolve, reject) => {
      rejectCommitted = reject;
    });
    const reload = vi.fn(() => ({
      committed,
      finished: new Promise<never>(() => undefined),
    }));
    Object.defineProperty(window, "navigation", {
      configurable: true,
      value: { reload },
    });

    reloadRendererWindow();
    expect(reload).toHaveBeenCalledOnce();

    rejectCommitted(new Error("navigation canceled"));
    await committed.catch(() => undefined);

    const unload = beforeUnloadEvent();
    act(() => {
      window.dispatchEvent(unload);
    });
    expect(unload.defaultPrevented).toBe(true);
  });
});

function MessageBox(): ReactNode {
  const [pickerStore] = useState(() => createComposerPickerStore());
  return (
    <ComposerPromptEditor
      ref={null}
      initialContent={{ type: "doc", content: [{ type: "paragraph" }] }}
      initialSelection={null}
      pickerStore={pickerStore}
      placeholder="Ask anything"
      editorClassName={undefined}
      isActive={false}
      disabled={false}
      slashProviderId="claude"
      hasPastedImageBytes={null}
      ingestPastedComposerImages={null}
      stabilizeImageAttachmentCaret={false}
      onDocumentChange={() => undefined}
      onSelectionChange={() => undefined}
      onSubmit={() => undefined}
      onPaste={() => undefined}
      onDragOver={() => undefined}
      onDrop={() => undefined}
      onKeyDown={undefined}
      onFocus={() => undefined}
      onBlur={() => undefined}
      onEditorReady={null}
    />
  );
}

/** Whether the browser would ask "leave this page?" right now. */
function asks(): boolean {
  const event = beforeUnloadEvent();
  act(() => {
    window.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe("asking before leaving on the website", () => {
  beforeEach(() => {
    setWebApp(true);
  });

  afterEach(() => {
    setWebApp(false);
  });

  function renderPage(): { readonly container: HTMLElement } {
    return render(
      <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
        <WindowReloadProvider>
          <div data-terminal-host>
            <textarea aria-label="terminal" />
          </div>
          <MessageBox />
        </WindowReloadProvider>
      </RunnerHostProvider>,
    );
  }

  it("asks while a terminal has the focus", () => {
    renderPage();
    const terminal = screen.getByRole("textbox", { name: "terminal" });

    expect(asks()).toBe(false);
    act(() => {
      terminal.focus();
    });
    expect(asks()).toBe(true);
    act(() => {
      terminal.blur();
    });
    expect(asks()).toBe(false);
  });

  it.each([
    { what: "text", content: "half a thought" },
    {
      what: "an attachment alone",
      content: { type: "imageAttachment", attrs: { id: "image-1" } },
    },
  ])(
    "asks for $what in a message box, and stops listening once it is empty",
    ({ content }) => {
      const removeListener = vi.spyOn(window, "removeEventListener");
      const { container } = renderPage();
      const editor = editorOf(editableIn(container));

      // The grey hint of an empty box is not content.
      expect(asks()).toBe(false);
      act(() => {
        editor.commands.insertContent(content);
      });
      expect(asks()).toBe(true);
      act(() => {
        editor.commands.clearContent(true);
      });
      expect(asks()).toBe(false);
      expect(hasBeforeUnloadListener(removeListener.mock.calls)).toBe(true);
    },
  );

  it("does not ask when the app itself leaves", () => {
    renderPage();
    const terminal = screen.getByRole("textbox", { name: "terminal" });
    act(() => {
      terminal.focus();
    });
    const replace = vi.fn();
    vi.stubGlobal("location", { replace });

    leavePageOnPurpose("/login");

    expect(replace).toHaveBeenCalledWith("/login");
    expect(asks()).toBe(false);
    vi.unstubAllGlobals();
  });
});
