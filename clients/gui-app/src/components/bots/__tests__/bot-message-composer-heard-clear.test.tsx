/**
 * The bot message box in a desktop window that hears another window's Clear
 * local app state. Owner rulings: "All windows show the clear" and, for
 * unsent drafts, "Clear them in every window". The REAL box over the real
 * drafts store, served by a main process the clear runs in.
 */
import {
  botMentionHostClientMock,
  emptyBotMentionHostListsMock,
} from "@/components/bots/__tests__/bot-mention-host-test-support";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ReactNode } from "react";
import type {
  BotConversationSendRequest,
  BotConversationSendResponse,
} from "@traycer/protocol/host/bot/conversation-schemas";
import type { ImagePreparationSession } from "@/lib/composer/composer-image-preparation";
import { BOT_BOX_DRAFTS_ROUTE_KEY } from "@traycer-clients/shared/bot-box-draft-operations";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  launchDesktopDraftWindow,
  launchDesktopDraftWindowAttachingLate,
} from "@/lib/persist/__tests__/desktop-draft-window";
import {
  BOT_ID,
  CHANNEL,
  IMAGE_B64,
  OWNER_LABEL,
  TEST_USER_ID,
  THREAD,
} from "@/stores/bots/__tests__/bot-box-draft-persist-support";

const mocks = vi.hoisted(() => ({
  /** Each send the box made, settled by the case. */
  sends: [] as Array<PromiseWithResolvers<BotConversationSendResponse>>,
  /** While set, an image's preparation waits for it before it starts. */
  preparationGate: null as Promise<void> | null,
}));

vi.mock(
  "@/hooks/host/use-host-client-for-host-id",
  () => botMentionHostClientMock,
);
vi.mock(
  "@/hooks/bots/use-environment-host-lists-query",
  () => emptyBotMentionHostListsMock,
);
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({ stub: "tab-host-client" }),
}));
vi.mock("@/hooks/bots/use-bot-mutations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/bots/use-bot-mutations")>()),
  useBotConversationSendMutation: () => ({
    mutateAsync: (_request: BotConversationSendRequest) => {
      const send = Promise.withResolvers<BotConversationSendResponse>();
      mocks.sends.push(send);
      return send.promise;
    },
    isPending: false,
  }),
}));
vi.mock("@/lib/composer/composer-image-preparation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/composer/composer-image-preparation")
    >();
  return {
    ...actual,
    createComposerImagePreparationSession: (): ImagePreparationSession => {
      const session = actual.createComposerImagePreparationSession();
      return {
        prepare: async (args) => {
          if (mocks.preparationGate !== null) await mocks.preparationGate;
          return session.prepare(args);
        },
      };
    },
  };
});

const FAILED_POST = {
  requestId: "request-failed",
  text: "Original failed post",
  content: null,
  held: [],
};

let main: DesktopStateTestMain | null = null;
let cleanup: () => void = () => {};

beforeEach(() => {
  window.localStorage.clear();
  installFreshIndexedDb();
  mocks.sends.length = 0;
  mocks.preparationGate = null;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  await main?.close();
  main = null;
});

type Owner = typeof import("@/components/bots/__tests__/bot-box-draft-owner");

/** The box `render` mounts, in a desktop window over a main process. */
function openBox(render: (owner: Owner) => ReactNode) {
  return openBoxFrom(render, "preferences-open");
}

/**
 * The box `render` mounts in a desktop window over a main process, with the
 * window's preferences open, or attaching only on the retry of a first open
 * main did not answer (`attachPreferences`).
 */
async function openBoxFrom(
  render: (owner: Owner) => ReactNode,
  mountAt: "preferences-open" | "before-preferences-attach",
) {
  const clearing = await DesktopStateTestMain.create();
  main = clearing;
  let attachLate: (key: string) => Promise<void> = async () => {};
  if (mountAt === "preferences-open") {
    await launchDesktopDraftWindow(clearing, "w2", null);
  } else {
    ({ attach: attachLate } = await launchDesktopDraftWindowAttachingLate(
      clearing,
      "w2",
      () => undefined,
    ));
  }
  const { useBotDraftsStore } = await import("@/stores/bots/bot-drafts-store");
  const { botBoxDraftsKey } = await import("@/lib/persist");
  useBotDraftsStore.persist.setOptions({ name: botBoxDraftsKey(TEST_USER_ID) });
  if (mountAt === "preferences-open") {
    await useBotDraftsStore.persist.rehydrate();
  }
  const rtl = await import("@testing-library/react");
  const owner = await import("@/components/bots/__tests__/bot-box-draft-owner");
  const box = await import("@/components/bots/__tests__/bot-box-test-support");
  const query = await import("@tanstack/react-query");
  cleanup = rtl.cleanup;
  rtl.render(
    <query.QueryClientProvider client={new query.QueryClient()}>
      {render(owner)}
    </query.QueryClientProvider>,
  );
  await rtl.act(async () => {});
  return {
    rtl,
    type: (sequence: string) => box.typeKeys(OWNER_LABEL, sequence),
    text: () => box.boxText(OWNER_LABEL),
    document: () => JSON.stringify(box.boxEditor(OWNER_LABEL).getJSON()),
    input: () => box.boxInput(OWNER_LABEL),
    /** The channel box's kept draft. */
    kept: () => useBotDraftsStore.getState().threadBoxes[BOT_ID]?.[CHANNEL],
    /** A failed send offered back beside the channel box's draft. */
    offered: () => useBotDraftsStore.getState().unsentBoxes[BOT_ID]?.[CHANNEL],
    restoreOffered: () =>
      rtl.screen.queryByTestId("bot-channel-composer-send-failed-restore") !==
      null,
    failureShown: () =>
      rtl.screen.queryByTestId("bot-channel-composer-send-failed") !== null,
    drafts: useBotDraftsStore,
    /** An image the person picks, as the platform picker hands it to `input`. */
    pick: (input: Element) => {
      const bytes = Uint8Array.from(atob(IMAGE_B64), (char) =>
        char.charCodeAt(0),
      );
      const image = new File([bytes], "picked.png", { type: "image/png" });
      rtl.fireEvent.change(input, { target: { files: [image] } });
      return rtl.act(() => vi.advanceTimersByTimeAsync(1_000));
    },
    attachPreferences: () =>
      rtl.act(async () => {
        await attachLate(BOT_BOX_DRAFTS_ROUTE_KEY);
      }),
    clearInAnotherWindow: () =>
      rtl.act(async () => {
        await clearing.service.clear({ requestId: "clear" });
      }),
  };
}

it("empties the open box when its window hears another window's Clear, and neither undo nor its next keystroke brings the draft back", async () => {
  const box = await openBox(({ OwnerBox }) => <OwnerBox initial={CHANNEL} />);
  // History groups edits made close together: a minute apart, the typing
  // and the clear are separate undo steps.
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
  box.type("before the clear");
  expect(box.text()).toBe("before the clear");
  now.mockReturnValue(61_000);

  await box.clearInAnotherWindow();

  expect(box.text()).toBe("");
  box.rtl.act(() => {
    box.rtl.fireEvent.keyDown(box.input(), { key: "z", ctrlKey: true });
  });
  expect(box.text()).toBe("");
  expect(box.kept()).toBeUndefined();
  box.rtl.act(() => {
    box.rtl.fireEvent.keyDown(box.input(), {
      key: "z",
      ctrlKey: true,
      shiftKey: true,
    });
  });
  expect(box.text()).toBe("");
  expect(box.kept()).toBeUndefined();
  box.type("after");
  expect(box.kept()?.text).toBe("after");
});

it("ends an edit of a failed message when its window hears another window's Clear, dropping the unsent change to it", async () => {
  const box = await openBox(({ OwnerBoxEditing }) => (
    <OwnerBoxEditing initial={CHANNEL} edit={FAILED_POST} />
  ));
  expect(box.text()).toBe("Original failed post");
  box.type(" unsent edits");

  await box.clearInAnotherWindow();

  expect(box.text()).toBe("");
  // The edit ended: what is typed next is a new draft, kept as one.
  box.type("after");
  expect(box.kept()?.text).toBe("after");
});

it("brings nothing back when a send that began before another window's Clear is refused after it", async () => {
  const box = await openBox(({ OwnerBox }) => <OwnerBox initial={CHANNEL} />);
  box.type("before the clear{Enter}");
  expect(mocks.sends).toHaveLength(1);

  await box.clearInAnotherWindow();
  expect(box.text()).toBe("");
  box.rtl.act(() => {
    mocks.sends[0].reject(new Error("refused after the clear"));
  });
  await box.rtl.act(() => vi.advanceTimersByTimeAsync(1_000));

  expect(box.text()).toBe("");
  expect(box.kept()).toBeUndefined();
  expect(box.offered()).toBeUndefined();
});

it("places no image whose read began before its window heard another window's Clear", async () => {
  const gate = Promise.withResolvers<void>();
  mocks.preparationGate = gate.promise;
  const box = await openBox(({ OwnerBoxTakingImages }) => (
    <OwnerBoxTakingImages initial={CHANNEL} />
  ));
  const bytes = Uint8Array.from(atob(IMAGE_B64), (char) => char.charCodeAt(0));
  const image = new File([bytes], "shot.png", { type: "image/png" });
  box.rtl.fireEvent.paste(box.input(), {
    clipboardData: {
      files: [image],
      types: ["Files"],
      items: [{ kind: "file", type: image.type, getAsFile: () => image }],
      getData: () => "",
    },
  });

  await box.clearInAnotherWindow();
  box.rtl.act(() => {
    gate.resolve();
  });
  await box.rtl.act(() => vi.advanceTimersByTimeAsync(1_000));

  expect(box.document()).not.toContain("imageAttachment");
  expect(box.kept()).toBeUndefined();
});

it("withdraws a failed send offered for Restore before its window heard another window's Clear", async () => {
  const box = await openBox(({ OwnerBox }) => <OwnerBox initial={CHANNEL} />);
  box.type("old failed text{Enter}");
  expect(mocks.sends).toHaveLength(1);
  box.type("newer text");
  box.rtl.act(() => {
    mocks.sends[0].reject(new Error("refused before the clear"));
  });
  await box.rtl.act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(box.offered()?.text).toBe("old failed text");
  expect(box.restoreOffered()).toBe(true);

  await box.clearInAnotherWindow();

  expect(box.text()).toBe("");
  expect(box.offered()).toBeUndefined();
  expect(box.restoreOffered()).toBe(false);
  expect(box.failureShown()).toBe(false);
  box.type("after");
  expect(box.kept()?.text).toBe("after");
  expect(box.offered()).toBeUndefined();
});

it("removes a bot box draft when the box closes in the same turn as Send", async () => {
  const box = await openBox(({ OwnerBox }) => <OwnerBox initial={CHANNEL} />);
  const desktop = main;
  if (desktop === null) throw new Error("expected desktop preferences");
  box.type("keep until sent");
  const { BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS } =
    await import("@/lib/bots/bot-box-draft-storage");
  await box.rtl.act(() =>
    vi.advanceTimersByTimeAsync(BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS),
  );
  await desktop.flush();
  const path = join(desktop.directory, "bot-box-drafts-by-account.json");
  expect(await readFile(path, "utf8")).toContain("keep until sent");

  box.rtl.act(() => {
    box.type("{Enter}");
    cleanup();
  });
  expect(mocks.sends).toHaveLength(1);
  mocks.sends[0].resolve({
    messageId: "message",
    requestId: "request",
    delivery: "written",
    threadId: "thread",
  });
  await mocks.sends[0].promise;
  await vi.advanceTimersByTimeAsync(BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS);
  await desktop.flush();
  expect(await readFile(path, "utf8")).not.toContain("keep until sent");
});

/** The box on the thread, with an image held for the channel's box, which has no editor yet. */
async function openBoxHoldingForChannel() {
  const box = await openBox(({ OwnerBoxTakingImages }) => (
    <OwnerBoxTakingImages initial={THREAD} />
  ));
  const bytes = Uint8Array.from(atob(IMAGE_B64), (char) => char.charCodeAt(0));
  const image = new File([bytes], "held.png", { type: "image/png" });
  box.rtl.act(() => {
    const drafts = box.drafts.getState();
    drafts.holdDrop(BOT_ID, CHANNEL, drafts.dropEpochs[BOT_ID] ?? 0, {
      files: [image],
      fileUrlPaths: [],
    });
  });
  expect(box.drafts.getState().boxDrops[BOT_ID]?.[CHANNEL]).toHaveLength(1);
  return box;
}

it("lands no file held, before another window's Clear, for a box with no editor yet", async () => {
  const box = await openBoxHoldingForChannel();

  await box.clearInAnotherWindow();
  box.rtl.fireEvent.click(box.rtl.screen.getByTestId("switch-conversation"));
  await box.rtl.act(() => vi.advanceTimersByTimeAsync(1_000));

  expect(box.document()).not.toContain("imageAttachment");
  expect(box.kept()).toBeUndefined();
  expect(box.drafts.getState().boxDrops[BOT_ID]?.[CHANNEL]).toBeUndefined();
});

it("lands no held file its box claimed and was still preparing when its window heard another window's Clear", async () => {
  const gate = Promise.withResolvers<void>();
  mocks.preparationGate = gate.promise;
  const box = await openBoxHoldingForChannel();
  box.rtl.fireEvent.click(box.rtl.screen.getByTestId("switch-conversation"));
  await box.rtl.act(() => vi.advanceTimersByTimeAsync(0));
  expect(box.drafts.getState().boxDrops[BOT_ID]?.[CHANNEL]?.[0]?.claimed).toBe(
    true,
  );

  await box.clearInAnotherWindow();
  box.rtl.act(() => {
    gate.resolve();
  });
  await box.rtl.act(() => vi.advanceTimersByTimeAsync(1_000));

  expect(box.document()).not.toContain("imageAttachment");
  expect(box.kept()).toBeUndefined();
  expect(box.drafts.getState().boxDrops[BOT_ID]?.[CHANNEL]).toBeUndefined();
});

it("lands no card answers moved, before another window's Clear, toward a box with no editor yet, and keeps none left on a card", async () => {
  const box = await openBox(({ OwnerBox }) => <OwnerBox initial={THREAD} />);
  const typed = (text: string) => ({
    chosen: [],
    typed: text,
    sent: null,
    unsureSince: null,
    heldForSettlement: null,
  });
  box.rtl.act(() => {
    const drafts = box.drafts.getState();
    drafts.setAnswer(BOT_ID, "answer-1", typed("the moved answer"));
    drafts.setAnswer(BOT_ID, "answer-2", typed("the answer on its card"));
    drafts.moveAnswers(BOT_ID, CHANNEL, ["answer-1"], (taken) => ({
      block: taken.map(([, draft]) => draft.typed).join("\n"),
      notice: "Moved.",
    }));
  });
  expect(box.drafts.getState().boxCarries[BOT_ID]?.[CHANNEL]).toHaveLength(1);

  await box.clearInAnotherWindow();
  box.rtl.fireEvent.click(box.rtl.screen.getByTestId("switch-conversation"));
  await box.rtl.act(() => vi.advanceTimersByTimeAsync(1_000));

  expect(box.text()).toBe("");
  expect(box.kept()).toBeUndefined();
  expect(box.drafts.getState().answers[BOT_ID]).toBeUndefined();
});

it("lands nothing the box's Attach picker opened before its window heard another window's Clear, and a picker opened after it still lands", async () => {
  const box = await openBox(({ OwnerBoxTakingImages }) => (
    <OwnerBoxTakingImages initial={CHANNEL} />
  ));
  const attach = box.rtl.screen.getByTestId("bot-channel-composer-attach");
  const input = document.querySelector('input[type="file"]');
  if (input === null) throw new Error("the box has no picker input");
  box.rtl.fireEvent.click(attach);

  await box.clearInAnotherWindow();
  await box.pick(input);

  expect(box.document()).not.toContain("imageAttachment");
  expect(box.kept()).toBeUndefined();
  box.rtl.fireEvent.click(attach);
  await box.pick(input);
  expect(box.document()).toContain("imageAttachment");
});

it("holds nothing a reading box's picker opened before its window heard another window's Clear, and a picker opened after it still lands", async () => {
  const box = await openBox(({ OwnerBoxTakingImages }) => (
    <OwnerBoxTakingImages initial={CHANNEL} />
  ));
  const { useKeptBoxDraft } = await import("@/hooks/bots/use-kept-box-draft");
  const { useHeldDropPicker } = await import("@/components/bots/bot-box-drops");
  // The channel's slot as `BotChannelView` draws it: the picker its reading
  // view opens, kept beside the box so a pick outlives the read.
  function SlotPicker(): ReactNode {
    const picker = useHeldDropPicker(useKeptBoxDraft(BOT_ID, CHANNEL).hold);
    return (
      <>
        <button type="button" data-testid="slot-attach" onClick={picker.open}>
          Attach
        </button>
        <span data-testid="slot-picker">{picker.input}</span>
      </>
    );
  }
  box.rtl.render(<SlotPicker />);
  const input = box.rtl.screen
    .getByTestId("slot-picker")
    .querySelector('input[type="file"]');
  if (input === null) throw new Error("the slot has no picker input");
  box.rtl.fireEvent.click(box.rtl.screen.getByTestId("slot-attach"));

  await box.clearInAnotherWindow();
  await box.pick(input);

  expect(box.document()).not.toContain("imageAttachment");
  expect(box.drafts.getState().boxDrops[BOT_ID]?.[CHANNEL]).toBeUndefined();
  box.rtl.fireEvent.click(box.rtl.screen.getByTestId("slot-attach"));
  await box.pick(input);
  expect(box.document()).toContain("imageAttachment");
});

it("leaves the box's typing, a paste being read and an open Attach picker alone when its window's preferences first attach", async () => {
  const gate = Promise.withResolvers<void>();
  mocks.preparationGate = gate.promise;
  const box = await openBoxFrom(
    ({ OwnerBoxTakingImages }) => <OwnerBoxTakingImages initial={CHANNEL} />,
    "before-preferences-attach",
  );
  box.type("typed before the preferences open");
  const bytes = Uint8Array.from(atob(IMAGE_B64), (char) => char.charCodeAt(0));
  const pasted = new File([bytes], "pasted.png", { type: "image/png" });
  box.rtl.fireEvent.paste(box.input(), {
    clipboardData: {
      files: [pasted],
      types: ["Files"],
      items: [{ kind: "file", type: pasted.type, getAsFile: () => pasted }],
      getData: () => "",
    },
  });
  const input = document.querySelector('input[type="file"]');
  if (input === null) throw new Error("the box has no picker input");
  box.rtl.fireEvent.click(
    box.rtl.screen.getByTestId("bot-channel-composer-attach"),
  );

  await box.attachPreferences();
  box.rtl.act(() => {
    gate.resolve();
  });
  await box.pick(input);

  expect(box.text()).toBe("typed before the preferences open");
  // The pasted image and the picked one.
  expect(box.document().split("imageAttachment")).toHaveLength(3);
});

it("puts back a send refused after its window's preferences first attached, when the send began before", async () => {
  const box = await openBoxFrom(
    ({ OwnerBox }) => <OwnerBox initial={CHANNEL} />,
    "before-preferences-attach",
  );
  box.type("sent before the preferences open{Enter}");
  expect(mocks.sends).toHaveLength(1);

  await box.attachPreferences();
  box.rtl.act(() => {
    mocks.sends[0].reject(new Error("refused after the preferences opened"));
  });
  await box.rtl.act(() => vi.advanceTimersByTimeAsync(1_000));

  expect(box.text()).toBe("sent before the preferences open");
});
