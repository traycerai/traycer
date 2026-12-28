import { expect, it } from "vitest";
import {
  address,
  composerDoc,
  target,
} from "./mirrored-draft-delivery-test-support";
import {
  draftOf,
  WAITING,
  setupHeldDraftWindows,
} from "./held-composer-draft-windows.fixture";

const openTwoWindows = setupHeldDraftWindows();

it.each([
  { made: "left it as it was", now: "written while waiting" },
  { made: "wrote it anew", now: "written anew" },
  { made: "erased it", now: null },
])(
  "is what the window that took it over made of it, where the first one is let in first: it $made",
  async ({ now }) => {
    const { openWaiting, settle, sent } = await openTwoWindows(null);
    const second = await openWaiting("w2");
    const nothing = draftOf(second.window).content;
    second.held.holdComposerDraft(
      address,
      { ...WAITING, selection: null },
      nothing,
    );
    const third = await openWaiting("w3");
    third.held.openHeldComposerDraft(address);
    const latest = now === null ? nothing : composerDoc(now);
    third.held.holdComposerDraft(
      address,
      { content: latest, selection: null },
      nothing,
    );

    expect(second.held.openHeldComposerDraft(address)?.content).toEqual(latest);
    second.window.mirror.bindComposerDraftHost(address, target.hostId);
    second.held.storeHeldComposerDraft(address, target.hostId);
    await settle();
    expect(draftOf(second.window).content).toEqual(latest);
    expect(sent()).toEqual(now === null ? [] : [latest]);

    third.window.mirror.bindComposerDraftHost(address, target.hostId);
    expect(third.held.storeHeldComposerDraft(address, target.hostId)).toBe(
      false,
    );
    await settle();
    expect(sent()).toEqual(now === null ? [] : [latest]);
  },
  20_000,
);

it.each([
  { made: "left it as it was", held: null, anew: [] },
  { made: "set the caret in it", held: "written while waiting", anew: [] },
  { made: "wrote it anew", held: "written anew", anew: ["written anew"] },
])(
  "keeps what the first window writes on after another took it over and $made",
  async ({ held, anew }) => {
    const { openWaiting, settle, sent } = await openTwoWindows(null);
    const second = await openWaiting("w2");
    const nothing = draftOf(second.window).content;
    const hold = (window: typeof second, text: string): void =>
      window.held.holdComposerDraft(
        address,
        { content: composerDoc(text), selection: null },
        nothing,
      );
    hold(second, "written while waiting");
    const third = await openWaiting("w3");
    third.held.openHeldComposerDraft(address);
    hold(second, "written while waiting, and more");
    if (held !== null) hold(third, held);

    second.held.openHeldComposerDraft(address);
    second.window.mirror.bindComposerDraftHost(address, target.hostId);
    second.held.storeHeldComposerDraft(address, target.hostId);
    await settle();
    expect(sent()).toEqual([
      {
        type: "doc",
        content: ["written while waiting, and more", ...anew].flatMap(
          (text) => composerDoc(text).content,
        ),
      },
    ]);
  },
  20_000,
);
