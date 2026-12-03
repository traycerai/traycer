import { cleanup, renderHook } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type {
  FatalErrorDetails,
  IncompatibleMethodDetails,
} from "@traycer/protocol/framework/ws-protocol";
import {
  CHAT_EXPECTATION_MISMATCH_CODE,
  CHAT_EXPECTATION_UNCONFIRMED_CODE,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  __resetChatOpenExpectationsForTests,
  markChatOpenExpectationChecked,
  readChatOpenExpectation,
  setChatOpenExpectation,
  type ChatOpenAddress,
} from "@/lib/chats/chat-open-expectations";
import { useCloseRefusedAddressOpen } from "../use-close-refused-address-open";

const ADDRESS: ChatOpenAddress = {
  epicId: "task-1",
  chatId: "chat-1",
  hostId: "host-1",
};

const toastError = vi.spyOn(toast, "error");

beforeEach(() => {
  toastError.mockClear();
  __resetChatOpenExpectationsForTests();
});

afterEach(() => {
  cleanup();
  __resetChatOpenExpectationsForTests();
});

function fileExpectation(): void {
  setChatOpenExpectation(
    ADDRESS,
    { ownerUserId: "owner-1", publicId: "agt-public-1" },
    "agt-public-1",
  );
}

function checkExpectation(): void {
  const entry = readChatOpenExpectation(ADDRESS);
  if (entry === null) throw new Error("no expectation is held");
  markChatOpenExpectationChecked(ADDRESS, entry.token);
}

function tokenHeld(): string | null {
  return readChatOpenExpectation(ADDRESS)?.token ?? null;
}

function fatal(
  code: string,
  incompatibleMethods: readonly IncompatibleMethodDetails[] | null,
): FatalErrorDetails {
  return {
    code,
    reason: "test",
    incompatibleMethods,
    upgradeGuidance: null,
  };
}

function methodAt(
  method: string,
  hostCanonical: SchemaVersion | null,
): IncompatibleMethodDetails {
  return {
    method,
    clientCanonical: { major: 1, minor: 49 },
    hostCanonical,
    blocking: hostCanonical === null ? "host-missing-method" : "no-bridge",
  };
}

/** The close of a session whose peer's `chat.subscribe` line is `hostCanonical`. */
function incompatibleAt(
  hostCanonical: SchemaVersion | null,
): FatalErrorDetails {
  return fatal("INCOMPATIBLE", [methodAt("chat.subscribe", hostCanonical)]);
}

function mount(
  fatalClose: FatalErrorDetails | null,
  close: () => void,
  held: boolean,
): { readonly rerender: (next: FatalErrorDetails | null) => void } {
  const view = renderHook(
    (props: { readonly fatalClose: FatalErrorDetails | null }) =>
      useCloseRefusedAddressOpen({
        address: ADDRESS,
        expectation: held ? readChatOpenExpectation(ADDRESS) : null,
        fatalClose: props.fatalClose,
        close,
      }),
    { initialProps: { fatalClose } },
  );
  return {
    rerender: (next) => {
      view.rerender({ fatalClose: next });
    },
  };
}

describe("a tile opened by address whose open the serving host refused", () => {
  it.each([
    [CHAT_EXPECTATION_MISMATCH_CODE, "This agent could not be identified"],
    [CHAT_EXPECTATION_UNCONFIRMED_CODE, "Couldn't check this agent"],
  ])(
    "closes the tab, forgets the expectation and says why for %s",
    (code, notice) => {
      fileExpectation();
      // Closing first: the expectation must still be held when the tab closes,
      // or the rebuilt session would open the chat the host just refused.
      let heldWhenClosed: unknown = "unread";
      const close = vi.fn(() => {
        heldWhenClosed = readChatOpenExpectation(ADDRESS);
      });

      mount(fatal(code, null), close, true);

      expect(close).toHaveBeenCalledTimes(1);
      expect(heldWhenClosed).not.toBeNull();
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(toastError.mock.calls[0]?.[0]).toBe(notice);
    },
  );

  it.each([CHAT_EXPECTATION_MISMATCH_CODE, CHAT_EXPECTATION_UNCONFIRMED_CODE])(
    "closes the tab for %s once the expectation is checked too",
    (code) => {
      fileExpectation();
      checkExpectation();
      const close = vi.fn();

      mount(fatal(code, null), close, true);

      expect(close).toHaveBeenCalledTimes(1);
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(toastError).toHaveBeenCalledTimes(1);
    },
  );

  it.each([CHAT_EXPECTATION_MISMATCH_CODE, CHAT_EXPECTATION_UNCONFIRMED_CODE])(
    "never reissues for %s, whatever line the close names for chat.subscribe",
    (code) => {
      fileExpectation();
      checkExpectation();
      const before = tokenHeld();

      mount(
        fatal(code, [methodAt("chat.subscribe", { major: 1, minor: 48 })]),
        vi.fn(),
        true,
      );

      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(before).not.toBeNull();
    },
  );
});

describe("an INCOMPATIBLE close of a tile opened by address", () => {
  const checked = [
    ["an unchecked expectation", false],
    ["a checked expectation", true],
  ] as const;

  describe.each(checked)("on %s", (_title, isChecked) => {
    function hold(): string | null {
      fileExpectation();
      if (isChecked) checkExpectation();
      return tokenHeld();
    }

    it.each([
      ["names no host line for chat.subscribe (the method is missing)", null],
      ["names another major", { major: 2, minor: 0 }],
    ])(
      "keeps the expectation, and neither closes nor says anything, when it %s",
      (_t, line) => {
        const token = hold();
        const close = vi.fn();

        mount(incompatibleAt(line), close, true);

        expect(close).not.toHaveBeenCalled();
        expect(tokenHeld()).toBe(token);
        expect(toastError).not.toHaveBeenCalled();
      },
    );

    it("keeps the expectation when the incompatible method is another one, even at a line below 1.49", () => {
      const token = hold();
      const close = vi.fn();

      mount(
        fatal("INCOMPATIBLE", [methodAt("chat.send", { major: 1, minor: 3 })]),
        close,
        true,
      );

      expect(close).not.toHaveBeenCalled();
      expect(tokenHeld()).toBe(token);
      expect(toastError).not.toHaveBeenCalled();
    });

    it("keeps the expectation when it lists no incompatible method at all", () => {
      const token = hold();
      const close = vi.fn();

      mount(fatal("INCOMPATIBLE", null), close, true);

      expect(close).not.toHaveBeenCalled();
      expect(tokenHeld()).toBe(token);
      expect(toastError).not.toHaveBeenCalled();
    });

    it("keeps the expectation when chat.subscribe's line is at 1.49 or later", () => {
      const token = hold();
      const close = vi.fn();

      mount(incompatibleAt({ major: 1, minor: 49 }), close, true);

      expect(close).not.toHaveBeenCalled();
      expect(tokenHeld()).toBe(token);
      expect(toastError).not.toHaveBeenCalled();
    });

    it("reads every listed method, and takes only chat.subscribe's line", () => {
      const token = hold();

      mount(
        fatal("INCOMPATIBLE", [
          methodAt("chat.send", { major: 1, minor: 3 }),
          methodAt("chat.subscribe", { major: 2, minor: 0 }),
        ]),
        vi.fn(),
        true,
      );

      expect(tokenHeld()).toBe(token);
    });
  });

  it("an unchecked expectation is kept as it is for a line verified below 1.49: nothing closes, nothing is said, nothing is reissued", () => {
    fileExpectation();
    const token = tokenHeld();
    const close = vi.fn();

    mount(incompatibleAt({ major: 1, minor: 48 }), close, true);

    expect(close).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(token);
    expect(readChatOpenExpectation(ADDRESS)?.checked).toBe(false);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("reissues a checked expectation, with no close and no notice, for a line verified below 1.49", () => {
    fileExpectation();
    checkExpectation();
    const token = tokenHeld();
    const close = vi.fn();

    mount(incompatibleAt({ major: 1, minor: 48 }), close, true);

    const after = readChatOpenExpectation(ADDRESS);
    expect(after).not.toBeNull();
    expect(after?.token).not.toBe(token);
    expect(after?.checked).toBe(true);
    expect(after?.expected).toEqual({
      ownerUserId: "owner-1",
      publicId: "agt-public-1",
    });
    expect(close).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("reissues for the lowest minor on major 1 as well", () => {
    fileExpectation();
    checkExpectation();
    const token = tokenHeld();

    mount(incompatibleAt({ major: 1, minor: 0 }), vi.fn(), true);

    expect(tokenHeld()).not.toBe(token);
  });

  it("reissues once: the rebuilt session, with no fatal close, asks for nothing more", () => {
    fileExpectation();
    checkExpectation();
    const view = mount(incompatibleAt({ major: 1, minor: 48 }), vi.fn(), true);
    const reissued = tokenHeld();

    view.rerender(null);

    expect(tokenHeld()).toBe(reissued);
  });
});

describe("a close that is not a refusal of the expectation", () => {
  it.each([
    CHAT_EXPECTATION_MISMATCH_CODE,
    CHAT_EXPECTATION_UNCONFIRMED_CODE,
    "INCOMPATIBLE",
  ])("does nothing for %s when no expectation is held", (code) => {
    const close = vi.fn();

    mount(incompatibleAt({ major: 1, minor: 48 }), close, false);
    mount(fatal(code, null), close, false);

    expect(close).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("does nothing for a fatal close that is not a refusal of the expectation", () => {
    fileExpectation();
    const token = tokenHeld();
    const close = vi.fn();

    mount(fatal("SOME_OTHER_FATAL", null), close, true);

    expect(close).not.toHaveBeenCalled();
    expect(tokenHeld()).toBe(token);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("does nothing while the session has not closed", () => {
    fileExpectation();
    checkExpectation();
    const token = tokenHeld();
    const close = vi.fn();

    mount(null, close, true);

    expect(close).not.toHaveBeenCalled();
    expect(tokenHeld()).toBe(token);
    expect(toastError).not.toHaveBeenCalled();
  });
});
