import { expect, it } from "vitest";
import {
  createSharedDraftRaceHarness,
  textOf,
  typeInWindow,
} from "./chat-draft-send-mirror-race.fixture";
import { address, target } from "./mirrored-draft-delivery-test-support";

const { harness, createHost, preparePair } = createSharedDraftRaceHarness();

it("lets the sibling take over a projected edit after its author closes", async () => {
  const { main, ledger, w1, w2, host, first, second } =
    await preparePair("shared-takeover");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  expect(textOf(w2)).toBe("hello world locally");

  host.replaceFromOtherDevice("shared-takeover", "hello brave world");
  first.session.close();
  ledger.closeWindow("w1");
  main.closeWindow("w1");
  await second.session.refresh();
  await second.session.flush(["shared-takeover"]);
  await main.flush();

  expect(textOf(w2)).toBe("hello brave world locally");
  expect(host.writes.filter((write) => write.outcome === "saved")).toHaveLength(
    1,
  );
  expect(
    host.writes.filter((write) => write.outcome === "saved")[0],
  ).toMatchObject({
    windowId: "w2",
    expectedRevision: 2,
    text: "hello brave world locally",
  });
});

it("schedules the surviving window's save when the author closes without another listing", async () => {
  const { main, ledger, w1, w2, first, second, host } =
    await preparePair("orphan");
  typeInWindow(w1, "hello world locally");
  await main.flush();
  expect(textOf(w2)).toBe("hello world locally");
  first.session.close();
  ledger.closeWindow("w1");
  main.closeWindow("w1");
  await second.session.flush(null);
  expect(host.writes).toEqual([
    {
      windowId: "w2",
      expectedRevision: 1,
      text: "hello world locally",
      outcome: "saved",
    },
  ]);
});

it("saves a new edit from the other window after the author closes the tab", async () => {
  const { main, ledger, renderer: w1 } = await harness.start();
  const host = createHost(null, target.hostId);
  const first = await host.attach(w1, "w1", harness.cleanup);
  const w2 = await harness.openRenderer(main, ledger, "w2");
  const second = await host.attach(w2, "w2", harness.cleanup);
  typeInWindow(w1, "brand new unsaved draft");
  await main.flush();
  w1.mirror.unbindComposerDraftHost(address, target.hostId);
  await first.session.flush(null);
  await second.session.flush(null);
  expect(host.writes).toEqual([
    {
      windowId: "w2",
      text: "brand new unsaved draft",
      outcome: "saved",
      expectedRevision: 0,
    },
  ]);
});

it("saves an offline edit when only the other window reconnects to the task", async () => {
  const { main, host, w1, first, second } = await preparePair("offline");
  host.offline = true;
  typeInWindow(w1, "hello world while offline");
  await main.flush();
  await first.session.flush(["offline"]);
  w1.mirror.unbindComposerDraftHost(address, target.hostId);
  w1.mirror.releaseDraftMirrorSession(target.hostId);
  host.offline = false;
  await second.session.refresh();
  await second.session.flush(null);
  expect(host.writes).toEqual([
    {
      windowId: "w2",
      text: "hello world while offline",
      outcome: "saved",
      expectedRevision: 1,
    },
  ]);
});

it("saves on the destination computer when only the second window opens the moved task", async () => {
  const { main, w1, w2 } = await preparePair("move");
  const destination = createHost(null, "host-b");
  typeInWindow(w1, "hello moved only w2 open");
  await main.flush();
  w1.mirror.unbindComposerDraftHost(address, target.hostId);
  w1.mirror.releaseDraftMirrorSession(target.hostId);
  w2.mirror.unbindComposerDraftHost(address, target.hostId);
  const moved = await destination.attach(w2, "w2", harness.cleanup);
  await moved.session.flush(null);
  expect(destination.writes).toEqual([
    {
      windowId: "w2",
      text: "hello moved only w2 open",
      outcome: "saved",
      expectedRevision: 0,
    },
  ]);
});
