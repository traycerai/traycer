import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IpcMainInvokeEvent } from "electron";
import { describe, expect, it } from "vitest";
import type {
  DesktopStateRecordValue,
  DesktopStateRoute,
  DesktopStateWriteResult,
} from "../../../ipc-contracts/desktop-state-types";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { DesktopStateAdmissions } from "../../desktop-state/desktop-state-admissions";
import { DesktopStateService } from "../../desktop-state/desktop-state-service";
import {
  createTrackedFs,
  FakeClock,
  FsControl,
  RecordingLogger,
} from "../../desktop-state/__tests__/desktop-state-test-support";
import { registerDesktopStateIpc } from "../desktop-state-ipc";

const START_MS = 1_735_689_600_000;
const BATCH_MS = 100;
const THEME_KEY = "traycer-gui-app:theme-library";
const CONTENTS = 11;

const routes: readonly DesktopStateRoute[] = [
  {
    key: THEME_KEY,
    file: "theme-library",
    scope: "device",
    record: "object",
    members: null,
  },
];

type InvokeHandler = (
  event: IpcMainInvokeEvent,
  ...args: unknown[]
) => unknown | Promise<unknown>;

/**
 * An own `__proto__` field, the way `JSON.parse` keeps one. An object literal
 * would set the prototype instead and the field would never be sent.
 */
function ownProtoLibrary(): DesktopStateRecordValue {
  const parsed: unknown = JSON.parse('{"__proto__":{"label":"own data"}}');
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("own proto fixture was not an object");
  }
  return parsed as DesktopStateRecordValue;
}

function eventFor(webContentsId: number): IpcMainInvokeEvent {
  return { sender: { id: webContentsId } } as IpcMainInvokeEvent;
}

describe("desktop state own proto field", () => {
  it("keeps an own __proto__ field through the registered write and a reopen", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-desktop-state-own-proto-"),
    );
    const clock = new FakeClock(START_MS);
    const fs = createTrackedFs(new FsControl());
    const session = new DesktopAuthSession();
    const accounts = new DesktopStateAdmissions(session);
    const service = new DesktopStateService({
      directory,
      routes,
      fs,
      clock,
      logger: new RecordingLogger(),
    });
    const invokes = new Map<string, InvokeHandler>();
    registerDesktopStateIpc(
      {
        authSession: session,
        disposeFns: [],
        windowRegistry: {
          getRecordByWebContentsId: () => ({ windowId: "window-1" }),
          getRecordById: () => ({ windowId: "window-1" }),
          on: () => undefined,
          off: () => undefined,
        },
        handleInvoke: (channel, handler) => {
          invokes.set(channel, handler);
        },
        handleSync: () => undefined,
        fanOut: () => undefined,
        safeSendToWindow: () => true,
      },
      service,
      accounts,
      null,
    );
    const sent = ownProtoLibrary();
    expect(Object.hasOwn(sent, "__proto__")).toBe(true);
    try {
      await service.open({
        requestId: "scan",
        importReport: { kind: "complete", values: {} },
      });
      const handler = invokes.get(RunnerHostInvoke.desktopStateSetItem);
      if (handler === undefined) {
        throw new Error("desktopStateSetItem was not registered");
      }
      const written = (await handler(eventFor(CONTENTS), {
        requestId: "write-own-proto",
        admissionId: null,
        id: { key: THEME_KEY, accountId: null },
        value: sent,
      })) as DesktopStateWriteResult;
      expect(Object.hasOwn(written.record.value ?? {}, "__proto__")).toBe(true);
      clock.advance(BATCH_MS);
      await fs.settled();

      const reopened = new DesktopStateService({
        directory,
        routes,
        fs: createTrackedFs(new FsControl()),
        clock: new FakeClock(START_MS),
        logger: new RecordingLogger(),
      });
      const snapshot = await reopened.open({
        requestId: "reopen",
        importReport: { kind: "complete", values: {} },
      });
      const value = snapshot.records[THEME_KEY]?.value ?? null;
      expect(value).not.toBeNull();
      expect(Object.hasOwn(value ?? {}, "__proto__")).toBe(true);
      expect(value?.["__proto__"]).toEqual({ label: "own data" });
    } finally {
      accounts.dispose();
      await fs.settled();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
