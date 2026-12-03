import { cleanup, renderHook } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

/** `belowLineOpens` is what the open decided again for a peer below 1.49 says. */
function fileExpectation(belowLineOpens: boolean): void {
  setChatOpenExpectation(
    ADDRESS,
    { ownerUserId: "owner-1", publicId: "agt-public-1" },
    "agt-public-1",
    () => belowLineOpens,
  );
}

function checkExpectation(): void {
  const entry = readChatOpenExpectation(ADDRESS);
  if (entry === null) throw new Error("no expectation is held");
  markChatOpenExpectationChecked(ADDRESS, entry.token);
}

function mount(
  fatalCode: string | null,
  close: () => void,
  held: boolean,
): void {
  renderHook(() =>
    useCloseRefusedAddressOpen({
      address: ADDRESS,
      expectation: held ? readChatOpenExpectation(ADDRESS) : null,
      fatalCode,
      close,
    }),
  );
}

describe("a tile opened by address whose open the serving host refused", () => {
  it.each([
    [CHAT_EXPECTATION_MISMATCH_CODE, "This agent could not be identified"],
    [CHAT_EXPECTATION_UNCONFIRMED_CODE, "Couldn't check this agent"],
    ["INCOMPATIBLE", "Couldn't check this agent"],
  ])(
    "closes the tab, forgets the expectation and says why for %s",
    (code, notice) => {
      fileExpectation(false);
      // Closing first: the expectation must still be held when the tab closes,
      // or the rebuilt session would open the chat the host just refused.
      let heldWhenClosed: unknown = "unread";
      const close = vi.fn(() => {
        heldWhenClosed = readChatOpenExpectation(ADDRESS);
      });

      mount(code, close, true);

      expect(close).toHaveBeenCalledTimes(1);
      expect(heldWhenClosed).not.toBeNull();
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(toastError.mock.calls[0]?.[0]).toBe(notice);
    },
  );

  describe("when the pinned open is refused for the serving peer's line", () => {
    it("keeps the tab and says nothing, forgetting only the expectation, where the rule for a peer below 1.49 opens the chat", () => {
      fileExpectation(true);
      const close = vi.fn();

      mount("INCOMPATIBLE", close, true);

      expect(close).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("asks the rule when the refusal comes, not when the expectation was filed", () => {
      let opens = false;
      setChatOpenExpectation(
        ADDRESS,
        { ownerUserId: "owner-1", publicId: "agt-public-1" },
        "agt-public-1",
        () => opens,
      );
      opens = true;
      const close = vi.fn();

      mount("INCOMPATIBLE", close, true);

      expect(close).not.toHaveBeenCalled();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("closes the tab and says it could not check where that rule refuses it", () => {
      fileExpectation(false);
      const close = vi.fn();

      mount("INCOMPATIBLE", close, true);

      expect(close).toHaveBeenCalledTimes(1);
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(toastError).toHaveBeenCalledWith(
        "Couldn't check this agent",
        expect.anything(),
      );
    });

    it.each([
      CHAT_EXPECTATION_MISMATCH_CODE,
      CHAT_EXPECTATION_UNCONFIRMED_CODE,
    ])(
      "never takes the rule for %s, which a 1.49 peer states about the chat itself",
      (code) => {
        fileExpectation(true);
        const close = vi.fn();

        mount(code, close, true);

        expect(close).toHaveBeenCalledTimes(1);
        expect(toastError).toHaveBeenCalledTimes(1);
      },
    );
  });

  describe("once a 1.49 peer has accepted the expectation", () => {
    it("treats INCOMPATIBLE as no refusal of it: nothing closes, nothing is said, the expectation stays", () => {
      fileExpectation(false);
      checkExpectation();
      const close = vi.fn();

      mount("INCOMPATIBLE", close, true);

      expect(close).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });

    it.each([
      CHAT_EXPECTATION_MISMATCH_CODE,
      CHAT_EXPECTATION_UNCONFIRMED_CODE,
    ])("still closes the tab for %s", (code) => {
      fileExpectation(false);
      checkExpectation();
      const close = vi.fn();

      mount(code, close, true);

      expect(close).toHaveBeenCalledTimes(1);
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    });
  });

  it.each([
    CHAT_EXPECTATION_MISMATCH_CODE,
    CHAT_EXPECTATION_UNCONFIRMED_CODE,
    "INCOMPATIBLE",
  ])("does nothing for %s when no expectation is held", (code) => {
    const close = vi.fn();

    mount(code, close, false);

    expect(close).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("does nothing for a fatal code that is not a refusal of the expectation", () => {
    fileExpectation(false);
    const close = vi.fn();

    mount("SOME_OTHER_FATAL", close, true);

    expect(close).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();
    expect(toastError).not.toHaveBeenCalled();
  });
});
