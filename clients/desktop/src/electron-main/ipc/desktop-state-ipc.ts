import type { IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import type {
  DesktopStateChange,
  DesktopStateImportReport,
  DesktopStateRecordId,
  DesktopStateRecordValue,
} from "../../ipc-contracts/desktop-state-types";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../ipc-contracts/ipc-channels";
import { parseJsonValue } from "../../ipc-contracts/window-state-parsers";
import {
  asRecordValue,
  type DesktopStateService,
} from "../desktop-state/desktop-state-service";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";

/**
 * Which windows an account's records belong to. Account-scoped records are
 * read, written and heard only by windows bound to that account.
 */
export interface DesktopStateAccountBinding {
  isBound(windowId: string, accountId: string): boolean;
  windowsBoundTo(accountId: string): readonly string[];
}

/** No window is bound to any account: every account-scoped operation is refused. */
export const UNBOUND_DESKTOP_STATE_ACCOUNTS: DesktopStateAccountBinding = {
  isBound: () => false,
  windowsBoundTo: () => [],
};

const MAX_ID_LENGTH = 512;

const requestIdSchema = z.string().min(1).max(MAX_ID_LENGTH);
const recordIdSchema = z.strictObject({
  key: z.string().min(1).max(MAX_ID_LENGTH),
  accountId: z.string().min(1).max(MAX_ID_LENGTH).nullable(),
});
const revisionSchema = z.number().int().nonnegative();
const timeSchema = z.number();
const importReportSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("complete"),
    values: z.record(z.string(), z.string()),
  }),
  z.strictObject({ kind: z.literal("failed") }),
]);

const openSchema = z.strictObject({
  requestId: requestIdSchema,
  importReport: importReportSchema,
});
const writeSchema = z.strictObject({
  requestId: requestIdSchema,
  id: recordIdSchema,
  value: z.unknown(),
});
const removeSchema = z.strictObject({
  requestId: requestIdSchema,
  id: recordIdSchema,
});
const saveConfirmedSchema = z.strictObject({
  requestId: requestIdSchema,
  id: recordIdSchema,
  value: z.unknown(),
  baseRevision: revisionSchema,
});
const setPinsSchema = z.strictObject({
  requestId: requestIdSchema,
  id: recordIdSchema,
  version: revisionSchema,
  changes: z.array(
    z.strictObject({
      surfaceKey: z.string().min(1).max(MAX_ID_LENGTH),
      hostId: z.string().min(1).max(MAX_ID_LENGTH).nullable(),
    }),
  ),
});
const setClearTimeSchema = z.strictObject({
  requestId: requestIdSchema,
  id: recordIdSchema,
  version: revisionSchema,
  scopeKey: z.string().min(1).max(MAX_ID_LENGTH),
  clearedAt: timeSchema,
});
const markSeenSchema = z.strictObject({
  requestId: requestIdSchema,
  id: recordIdSchema,
  version: revisionSchema,
  markKey: z.string().min(1).max(MAX_ID_LENGTH),
  seenAt: timeSchema,
});
const clearSchema = z.strictObject({ requestId: requestIdSchema });

export function registerDesktopStateIpc(
  bridge: RunnerIpcBridge,
  service: DesktopStateService,
  accounts: DesktopStateAccountBinding,
): void {
  const record = (event: IpcMainInvokeEvent, id: DesktopStateRecordId) => {
    const route = service.routeOf(id.key);
    if (route === null) {
      throw new Error(`not a routed desktop state key: ${id.key}`);
    }
    if (route.scope === "account") {
      const windowId =
        bridge.windowRegistry.getRecordByWebContentsId(event.sender.id)
          ?.windowId ?? null;
      if (
        id.accountId === null ||
        windowId === null ||
        !accounts.isBound(windowId, id.accountId)
      ) {
        throw new Error(`window is not bound to the account for ${id.key}`);
      }
    }
    return id;
  };

  bridge.handleInvoke(RunnerHostInvoke.desktopStateOpen, (_event, raw) => {
    const request = openSchema.parse(raw);
    const importReport: DesktopStateImportReport = request.importReport;
    return service.open({ requestId: request.requestId, importReport });
  });

  bridge.handleInvoke(RunnerHostInvoke.desktopStateSetItem, (event, raw) => {
    const request = writeSchema.parse(raw);
    return service.setItem({
      requestId: request.requestId,
      id: record(event, request.id),
      value: parseRecordValue(request.value),
    });
  });

  bridge.handleInvoke(RunnerHostInvoke.desktopStateRemoveItem, (event, raw) => {
    const request = removeSchema.parse(raw);
    return service.removeItem({
      requestId: request.requestId,
      id: record(event, request.id),
    });
  });

  bridge.handleInvoke(
    RunnerHostInvoke.desktopStateSaveConfirmed,
    (event, raw) => {
      const request = saveConfirmedSchema.parse(raw);
      return service.saveConfirmed({
        requestId: request.requestId,
        id: record(event, request.id),
        value: parseRecordValue(request.value),
        baseRevision: request.baseRevision,
      });
    },
  );

  bridge.handleInvoke(RunnerHostInvoke.desktopStateSetPins, (event, raw) => {
    const request = setPinsSchema.parse(raw);
    return service.setPins({ ...request, id: record(event, request.id) });
  });

  bridge.handleInvoke(
    RunnerHostInvoke.desktopStateSetClearTime,
    (event, raw) => {
      const request = setClearTimeSchema.parse(raw);
      return service.setClearTime({
        ...request,
        id: record(event, request.id),
      });
    },
  );

  bridge.handleInvoke(RunnerHostInvoke.desktopStateMarkSeen, (event, raw) => {
    const request = markSeenSchema.parse(raw);
    return service.markSeen({ ...request, id: record(event, request.id) });
  });

  bridge.handleInvoke(RunnerHostInvoke.desktopStateClear, (_event, raw) => {
    const request = clearSchema.parse(raw);
    return service.clear({ requestId: request.requestId });
  });

  bridge.disposeFns.push(
    service.onChange((change) => {
      publishChange(bridge, accounts, change);
    }),
  );
}

function publishChange(
  bridge: RunnerIpcBridge,
  accounts: DesktopStateAccountBinding,
  change: DesktopStateChange,
): void {
  const accountId = change.kind === "record" ? change.id.accountId : null;
  if (accountId === null) {
    bridge.fanOut(RunnerHostEvent.desktopStateChange, change);
    return;
  }
  for (const windowId of accounts.windowsBoundTo(accountId)) {
    bridge.safeSendToWindow(
      windowId,
      RunnerHostEvent.desktopStateChange,
      change,
    );
  }
}

/** A record is a JSON object throughout; any other value is refused whole. */
function parseRecordValue(value: unknown): DesktopStateRecordValue {
  const parsed = asRecordValue(parseJsonValue(value) ?? null);
  if (parsed === null) {
    throw new Error("desktop state record is not a JSON object");
  }
  return parsed;
}
