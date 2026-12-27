import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftWrite } from "@traycer/protocol/host/drafts/schemas";
import { expect, it } from "vitest";
import {
  CHECKED_DRAFT_MANIFEST,
  checkedComputerDrafts,
  mirrorComputer,
  type ComputerDrafts,
} from "@/lib/drafts/__tests__/listing-draft-host";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { holdComposerProjections } from "./mirrored-draft-delivery-test-support";
import {
  address,
  createMirroredDraftDeliveryHarness,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import {
  lines,
  openTwoWindows,
  shownIn,
  typeInWindow,
} from "./mirrored-draft-typing.fixture";

import { type DraftMirrorSession } from "@/lib/drafts/draft-mirror-session";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";

function text(content: JsonContent): string {
  return (content.content ?? [])
    .map((paragraph) =>
      (paragraph.content ?? []).map((node) => node.text ?? "").join(""),
    )
    .join(" ");
}

function savedText(computer: ComputerDrafts): JsonContent[] {
  return [...computer.rows.values()].flatMap((draft) =>
    draft.kind === "chat-composer" ? [draft.portable.content] : [],
  );
}

/** Holds a host-committed checked write until the test releases its reply. */
async function holdCommittedReply(
  computer: ComputerDrafts,
  session: DraftMirrorSession,
): Promise<() => Promise<void>> {
  const answer = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const originalPush = computer.upserts.push;
  const push = originalPush.bind(computer.upserts);
  computer.upserts.push = (...writes: DraftWrite[]) => {
    const count = push(...writes);
    started.resolve();
    return count;
  };
  computer.answers = answer.promise;
  const saving = session.refresh().then(() => session.flush(null));
  try {
    await Promise.race([
      started.promise,
      saving.then(() => {
        throw new Error(
          "no write after refresh: " + JSON.stringify(savedText(computer)),
        );
      }),
    ]);
  } finally {
    computer.upserts.push = originalPush;
  }
  computer.answers = Promise.resolve();

  let finished: Promise<void> | null = null;
  return () => {
    answer.resolve();
    finished ??= saving;
    return finished;
  };
}

async function connectComputer(window: Renderer, computer: ComputerDrafts) {
  const { recordNegotiatedHostManifest } =
    await import("@traycer-clients/shared/host-transport/negotiated-manifest-registry");
  recordNegotiatedHostManifest(computer.hostId, CHECKED_DRAFT_MANIFEST);
  const mirrored = mirrorComputer(window.mirror, computer);
  await mirrored.listed;
  window.mirror.bindComposerDraftHost(address, computer.hostId);
  return mirrored;
}

const harness = createMirroredDraftDeliveryHarness();

it("keeps three successive edits through overlapping committed saves replied to out of order", async () => {
  const { main, openThird, connect, one, two, first, second, computer, saved } =
    await openTwoWindows(lines("hello"));
  const three = await openThird();
  const third = await connect(three);

  typeInWindow(one, lines("hello one"));
  await main.flush();
  const finishOne = await holdCommittedReply(computer, first.session);

  typeInWindow(two, lines("hello one two"));
  await main.flush();
  const finishTwo = await holdCommittedReply(computer, second.session);

  typeInWindow(three, lines("hello one two three"));
  await main.flush();
  const finishThree = await holdCommittedReply(computer, third.session);

  await finishTwo();
  await main.flush();
  await finishOne();
  await main.flush();
  await finishThree();
  await main.flush();

  const final = lines("hello one two three");
  expect([one, two, three].map(shownIn)).toEqual([final, final, final]);
  expect(saved()).toEqual([final]);
  expect(
    computer.upserts.map((write) =>
      write.kind === "chat-composer" ? text(write.portable.content) : "",
    ),
  ).toEqual(["hello", "hello one", "hello one two", "hello one two three"]);
});

it("joins a late window's suffix against the visible edit while desktop notifications are held", async () => {
  const { main, openThird, connect, one, two, second, computer, saved } =
    await openTwoWindows(lines("hello"));
  typeInWindow(one, lines("hello world"));
  await main.flush();

  const held = holdComposerProjections(main, "w3");
  held.hold();
  const three = await openThird();
  expect(shownIn(three)).toEqual(lines("hello world"));

  let finishClaimedSave: (() => Promise<void>) | null = null;
  let notificationsReleased = false;
  try {
    finishClaimedSave = await holdCommittedReply(computer, second.session);

    typeInWindow(one, lines("new hello world"));
    await main.flush();
    expect(shownIn(three)).toEqual(lines("hello world"));

    typeInWindow(three, lines("hello world xyz"));
    await main.flush();
    held.release();
    notificationsReleased = true;
    await main.flush();

    await main.flush();
    const third = await connect(three);
    await third.session.refresh();
    await third.session.flush(null);
    await main.flush();
    await finishClaimedSave();
    finishClaimedSave = null;
    await main.flush();

    const final = lines("new hello world xyz");
    expect([one, two, three].map(shownIn)).toEqual([final, final, final]);
    expect(saved()).toEqual([final]);
    expect(
      computer.upserts.filter(
        (write) =>
          write.kind === "chat-composer" &&
          text(write.portable.content) === "new hello world xyz",
      ),
    ).toHaveLength(1);
  } finally {
    if (!notificationsReleased) held.release();
    if (finishClaimedSave !== null) await finishClaimedSave();
  }
});

it("restarts a legacy unstamped edit, shares its saved revision, and sends only the unsent suffix", async () => {
  installFreshIndexedDb();
  const { main, ledger, renderer: one } = await harness.start();
  const computer = checkedComputerDrafts(target.hostId, target.accountId);
  const first = await connectComputer(one, computer);
  typeInWindow(one, lines("hello world"));
  await first.session.flush(null);
  await main.flush();

  const two = await harness.openRenderer(main, ledger, "w2");
  const second = await connectComputer(two, computer);
  typeInWindow(one, lines("hello world local"));
  await main.flush();

  const draftFile = join(main.directory, "composer-drafts-by-task.json");
  const disk = JSON.parse(await readFile(draftFile, "utf8")) as {
    body: { state: { drafts: Record<string, string> } };
  };
  for (const [key, encoded] of Object.entries(disk.body.state.drafts)) {
    const row = JSON.parse(encoded) as Record<string, unknown>;
    delete row.draftEditId;
    delete row.desktopEditBase;
    delete row.desktopEditStart;
    disk.body.state.drafts[key] = JSON.stringify(row);
  }
  await writeFile(draftFile, JSON.stringify(disk), "utf8");

  first.release();
  second.release();
  await ledger.close();
  const restarted = await main.relaunch();
  harness.preferences = restarted;
  const restartedLedger = await LandingSendsTestMain.attach(
    restarted.service,
    restarted.directory,
    new ManualSendsClock(),
  );
  harness.retirements = restartedLedger;

  const three = await harness.openRenderer(restarted, restartedLedger, "w3");
  const third = await connectComputer(three, computer);
  const four = await harness.openRenderer(restarted, restartedLedger, "w4");
  const fourth = await connectComputer(four, computer);
  await third.session.flush(null);
  await restarted.flush();
  await fourth.session.refresh();
  await fourth.session.flush(null);
  await restarted.flush();

  const oldId = three.composer.readComposerDraftSnapshot(address).draftId;
  if (oldId === null) throw new Error("expected the legacy draft id");
  expect(shownIn(three)).toEqual(lines("hello world local"));
  expect(shownIn(four)).toEqual(lines("hello world local"));
  expect(three.composer.readComposerDraftSnapshot(address).hostRevision).toBe(
    2,
  );
  expect(four.composer.readComposerDraftSnapshot(address).hostRevision).toBe(2);
  expect(savedText(computer)).toEqual([lines("hello world local")]);

  typeInWindow(four, lines("hello world local more"));
  await restarted.flush();
  computer.rows.delete(oldId);
  third.emitFrame({
    kind: "delete",
    draftId: oldId,
    hasBinaryPayload: false,
    revision: 3,
    storeSeq: 10,
  });
  await restarted.flush();
  const suffix = lines(" more");
  expect([three, four].map(shownIn)).toEqual([suffix, suffix]);
  await fourth.session.refresh();
  await fourth.session.flush(null);
  await restarted.flush();
  expect(savedText(computer)).toEqual([suffix]);
});

it("a fork from a delayed window keeps the text main has already admitted", async () => {
  const { main, one, two, openThird, connect } = await openTwoWindows(
    lines("base"),
  );
  const notices = holdComposerProjections(main, "w3");
  const three = await openThird();
  await connect(three);
  notices.hold();
  const original = shownIn(three);
  const prior = three.composer.readComposerDraftSnapshot(address).draftId;
  try {
    typeInWindow(one, lines("base continued"));
    await main.flush();
    expect(shownIn(three)).toEqual(original);
    three.composer.useComposerDraftStore
      .getState()
      .detachDraftIdentity(address);
    three.composer.recordComposerAuthoredEdit(address);
    await main.flush();
  } finally {
    notices.release();
  }
  await main.flush();
  const fork = three.composer.readComposerDraftSnapshot(address);
  expect(fork.draftId).not.toBe(prior);
  expect(fork.supersedes).toBe(prior);
  for (const win of [one, two, three])
    expect(shownIn(win)).toEqual(lines("base continued"));
});
