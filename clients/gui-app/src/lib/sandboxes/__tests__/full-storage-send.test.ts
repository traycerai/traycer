/**
 * A send to a sandbox that does not fit in the website's full storage is given
 * back whole: the box keeps its sandbox, nothing is left to be created, and the
 * person is told. Through the entry that every Send uses.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { toast } from "sonner";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { typed } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { setWebApp } from "@/lib/mobile-app";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import { handPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send";
import { recordMapStorageKey } from "@/lib/persist/keys";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  FILLER,
  fillStorage,
  reset,
  signIn,
  USER,
} from "@/stores/home/__tests__/full-storage.fixture";

import { PICKED_SETTINGS } from "./pending-send-fixtures";

const SURFACE = "landing:window-1";
const MESSAGE = "a message that does not fit. ".repeat(200);
const TARGET: StagedSandboxTarget = {
  kind: "existing",
  hostId: "sandbox-host",
  sandboxId: "sandbox-1",
  name: "build-box",
  configuration: { kind: "personal" },
  verb: "resume",
};

let locks: FakeWebLocks;
beforeEach(() => {
  locks = installFakeWebLocks();
  installFreshIndexedDb();
  setWebApp(true);
  reset();
  signIn(USER);
});

afterEach(() => {
  reset();
  usePendingSandboxSendStore.setState({ sends: {} });
  useStagedSandboxStore.setState({ bySurface: {} });
  locks.restore();
  setWebApp(false);
});

const send = () =>
  handPendingSandboxSend({
    fromSurfaceKey: SURFACE,
    epicId: "epic-1",
    request: { kind: "chat", parentId: null, placement: null },
    content: typed(MESSAGE),
    text: MESSAGE,
    settings: PICKED_SETTINGS,
    epicConfirmed: false,
    now: 5_000,
  });

it.each([0, 400, 1_000, 2_000])(
  "gives the send back with %s characters free, and sends it once there is room",
  (free) => {
    useStagedSandboxStore.getState().stage(SURFACE, TARGET);
    const staged = readStagedSandbox(SURFACE);
    fillStorage();
    const filler = window.localStorage.getItem(FILLER) ?? "";
    window.localStorage.setItem(FILLER, filler.slice(free));

    expect(send()).toBeNull();

    expect(readStagedSandbox(SURFACE)).toBe(staged);
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(Object.keys(useStagedSandboxStore.getState().bySurface)).toEqual([
      SURFACE,
    ]);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(
      "sandbox-host",
    );
    expect(toast.getToasts()).toMatchObject([
      { title: "Your message couldn't be saved. Try again." },
    ]);

    window.localStorage.removeItem(FILLER);
    const id = send();
    if (id === null) throw new Error("the send was refused with room");
    expect(JSON.stringify({ ...window.localStorage })).toContain(
      "a message that does not fit",
    );
    expect(usePendingSandboxSendStore.getState().sends[id].text).toBe(MESSAGE);
  },
);

it("reads every staged sandbox back when a repair does not fit", async () => {
  // Only the stages of waiting sends are saved.
  const one = pendingSendSurfaceKey("one");
  const other = pendingSendSurfaceKey("two");
  useStagedSandboxStore.getState().stage(one, TARGET);
  useStagedSandboxStore.getState().stage(other, {
    ...TARGET,
    hostId: "other-host",
    sandboxId: "sandbox-2",
  });
  const name = useStagedSandboxStore.persist.getOptions().name ?? "";
  // A window that has not read them yet: nothing in memory, both saved.
  const saved = [one, other].map((id) => {
    const at = recordMapStorageKey(name, id);
    return [at, window.localStorage.getItem(at) ?? ""] as const;
  });
  useStagedSandboxStore.setState({ bySurface: {} });
  for (const [at, record] of saved) window.localStorage.setItem(at, record);
  // A payer this build cannot read on a create: the read repairs that record,
  // and the repair says why, which is longer than what was there.
  const key = recordMapStorageKey(name, one);
  const stage = JSON.parse(window.localStorage.getItem(key) ?? "") as object;
  window.localStorage.setItem(
    key,
    JSON.stringify({
      ...stage,
      target: {
        kind: "new",
        configuration: { kind: "personal" },
        shape: null,
        name: "",
        wakeString: null,
      },
      clientRequestId: null,
      pressedAccount: 1,
    }),
  );
  fillStorage();

  await useStagedSandboxStore.persist.rehydrate();

  expect(useStagedSandboxStore.persist.hasHydrated()).toBe(true);
  expect(Object.keys(useStagedSandboxStore.getState().bySurface)).toEqual(
    expect.arrayContaining([one, other]),
  );
});
