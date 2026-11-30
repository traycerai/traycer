import type { IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import type {
  DesktopStateChange,
  DesktopStateClearResult,
  DesktopStateImportReport,
  DesktopStateLoadAccountResult,
  DesktopStateRecordValue,
} from "../../ipc-contracts/desktop-state-types";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../ipc-contracts/ipc-channels";
import { parseJsonValue } from "../../ipc-contracts/window-state-parsers";
import type { DesktopStateAdmissions } from "../desktop-state/desktop-state-admissions";
import {
  asRecordValue,
  type DesktopStateService,
  type DesktopStateWrites,
} from "../desktop-state/desktop-state-service";
import type { IpcWindowRegistry, RunnerIpcBridge } from "./runner-ipc-bridge";

/** The part of the runner bridge the desktop state surface uses. */
export type DesktopStateIpcBridge = Pick<
  RunnerIpcBridge,
  "handleInvoke" | "fanOut" | "safeSendToWindow" | "disposeFns" | "authSession"
> & {
  readonly windowRegistry: Pick<
    IpcWindowRegistry,
    "getRecordByWebContentsId" | "getRecordById" | "on" | "off"
  >;
};

const MAX_ID_LENGTH = 512;

const requestIdSchema = z.string().min(1).max(MAX_ID_LENGTH);
const recordIdSchema = z.strictObject({
  key: z.string().min(1).max(MAX_ID_LENGTH),
  accountId: z.string().min(1).max(MAX_ID_LENGTH).nullable(),
});
const revisionSchema = z.number().int().nonnegative();
const writeAdmissionSchema = z.number().int().positive().nullable();
const timeSchema = z.number();
const importReportSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("complete"),
    values: z.record(z.string(), z.string()),
  }),
  z.strictObject({ kind: z.literal("failed") }),
]);

const loadAccountSchema = z.strictObject({
  requestId: requestIdSchema,
  admissionId: z.number().int().positive(),
  accountId: z.string().min(1).max(MAX_ID_LENGTH),
  importReport: importReportSchema,
  emailImport: z
    .strictObject({
      email: z.string().min(1).max(MAX_ID_LENGTH),
      values: z.record(z.string(), z.string()),
    })
    .nullable(),
});

const openSchema = z.strictObject({
  requestId: requestIdSchema,
  importReport: importReportSchema,
});
const writeSchema = z.strictObject({
  requestId: requestIdSchema,
  id: recordIdSchema,
  admissionId: writeAdmissionSchema,
  value: z.unknown(),
});
const removeSchema = z.strictObject({
  requestId: requestIdSchema,
  id: recordIdSchema,
});
const saveConfirmedSchema = z.strictObject({
  requestId: requestIdSchema,
  id: recordIdSchema,
  admissionId: writeAdmissionSchema,
  value: z.unknown(),
  baseRevision: revisionSchema,
});
const setPinsSchema = z.strictObject({
  requestId: requestIdSchema,
  id: recordIdSchema,
  admissionId: writeAdmissionSchema,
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
  admissionId: writeAdmissionSchema,
  version: revisionSchema,
  scopeKey: z.string().min(1).max(MAX_ID_LENGTH),
  clearedAt: timeSchema,
});
const markSeenSchema = z.strictObject({
  requestId: requestIdSchema,
  id: recordIdSchema,
  admissionId: writeAdmissionSchema,
  version: revisionSchema,
  markKey: z.string().min(1).max(MAX_ID_LENGTH),
  seenAt: timeSchema,
});
const clearSchema = z.strictObject({ requestId: requestIdSchema });
const retireAccountSchema = z.strictObject({
  requestId: requestIdSchema,
  accountId: z.string().min(1).max(MAX_ID_LENGTH),
  credentialVersion: z.number().int().nonnegative(),
});
const credentialTokenSchema = z.string().min(1).max(16_384);
const retireRemovedCredentialSchema = z.strictObject({
  requestId: requestIdSchema,
  accountId: z.string().min(1).max(MAX_ID_LENGTH),
  token: credentialTokenSchema,
});
const fenceCredentialSchema = z.strictObject({
  token: credentialTokenSchema,
});

export function registerDesktopStateIpc(
  bridge: DesktopStateIpcBridge,
  service: DesktopStateService,
  accounts: DesktopStateAdmissions,
): void {
  const windowOf = (event: IpcMainInvokeEvent): string | null =>
    bridge.windowRegistry.getRecordByWebContentsId(event.sender.id)?.windowId ??
    null;

  // Judged in the operation's own turn, so a write that waited behind a
  // sign-out, a switch or a clear is refused even though it arrived first. A
  // delete needs no binding: it can only remove data, and a sign-out's delete
  // may come from a window whose load never bound it.
  const writes = (
    event: IpcMainInvokeEvent,
    admission: { readonly admissionId: number | null },
  ): DesktopStateWrites => {
    const windowId = windowOf(event);
    return service.admitting((id, operation) => {
      if (operation === "remove") return;
      if (service.routeOf(id.key)?.scope !== "account") return;
      if (
        id.accountId === null ||
        windowId === null ||
        admission.admissionId === null ||
        !accounts.canWrite(windowId, id.accountId, admission.admissionId)
      ) {
        throw new Error(
          `window is not bound under this admission for ${id.key}`,
        );
      }
    });
  };

  bridge.handleInvoke(RunnerHostInvoke.desktopStateAdmission, () =>
    accounts.current(),
  );

  bridge.handleInvoke(
    RunnerHostInvoke.desktopStateLoadAccount,
    async (event, raw): Promise<DesktopStateLoadAccountResult> => {
      const request = loadAccountSchema.parse(raw);
      const windowId = windowOf(event);
      const importReport: DesktopStateImportReport = request.importReport;
      const loaded =
        windowId === null
          ? null
          : await service.loadAccount({
              requestId: request.requestId,
              accountId: request.accountId,
              importReport,
              emailImport: request.emailImport,
              // A window that closed while the load was queued is not bound again.
              admit: () =>
                bridge.windowRegistry.getRecordById(windowId) !== null &&
                accounts.bind(windowId, request.admissionId, request.accountId),
              stillAdmitted: () =>
                accounts.isCurrent(request.admissionId, request.accountId),
            });
      if (loaded === null) {
        return {
          kind: "stale",
          requestId: request.requestId,
          admission: accounts.current(),
        };
      }
      return {
        kind: "loaded",
        requestId: request.requestId,
        admissionId: request.admissionId,
        accountId: request.accountId,
        ...loaded,
      };
    },
  );

  bridge.handleInvoke(RunnerHostInvoke.desktopStateOpen, (_event, raw) => {
    const request = openSchema.parse(raw);
    const importReport: DesktopStateImportReport = request.importReport;
    return service.open({ requestId: request.requestId, importReport });
  });

  bridge.handleInvoke(RunnerHostInvoke.desktopStateSetItem, (event, raw) => {
    const request = writeSchema.parse(raw);
    return writes(event, request).setItem({
      requestId: request.requestId,
      id: request.id,
      value: parseRecordValue(request.value),
    });
  });

  bridge.handleInvoke(RunnerHostInvoke.desktopStateRemoveItem, (event, raw) => {
    const request = removeSchema.parse(raw);
    return writes(event, { admissionId: null }).removeItem({
      requestId: request.requestId,
      id: request.id,
    });
  });

  bridge.handleInvoke(
    RunnerHostInvoke.desktopStateSaveConfirmed,
    (event, raw) => {
      const request = saveConfirmedSchema.parse(raw);
      return writes(event, request).saveConfirmed({
        requestId: request.requestId,
        id: request.id,
        value: parseRecordValue(request.value),
        baseRevision: request.baseRevision,
      });
    },
  );

  bridge.handleInvoke(RunnerHostInvoke.desktopStateSetPins, (event, raw) => {
    const request = setPinsSchema.parse(raw);
    return writes(event, request).setPins(request);
  });

  bridge.handleInvoke(
    RunnerHostInvoke.desktopStateSetClearTime,
    (event, raw) => {
      const request = setClearTimeSchema.parse(raw);
      return writes(event, request).setClearTime(request);
    },
  );

  bridge.handleInvoke(RunnerHostInvoke.desktopStateMarkSeen, (event, raw) => {
    const request = markSeenSchema.parse(raw);
    return writes(event, request).markSeen(request);
  });

  bridge.handleInvoke(
    RunnerHostInvoke.desktopStateClear,
    async (_event, raw): Promise<DesktopStateClearResult> => {
      const request = clearSchema.parse(raw);
      const done = await service.clear({ requestId: request.requestId });
      return { ...done, admission: accounts.current() };
    },
  );

  // One set for every window. A second observation of a token already
  // removed does not delete the account's newer records.
  const removedTokens = new Set<string>();
  const duplicateRemoval = (accountId: string, token: string): boolean => {
    if (removedTokens.size === 0) return false;
    if (token.length > 0 && !removedTokens.has(token)) return false;
    const live = bridge.authSession.get();
    if (live.token === null) return false;
    if (token.length > 0 && live.token === token) return false;
    const liveAccount = live.profile?.userId ?? null;
    return liveAccount === accountId || token.length === 0;
  };

  // A window leaving an account retires it, as each window deletes the
  // account it leaves. Only the named account's records are deleted: a late
  // retirement from a window that lagged behind a switch leaves the account
  // now admitted alone. The session end waits until the lane accepts the
  // delete, so a fresher session committed while this one was queued stays.
  bridge.handleInvoke(
    RunnerHostInvoke.desktopStateRetireAccount,
    async (_event, raw): Promise<void> => {
      const request = retireAccountSchema.parse(raw);
      await service.retireAccount({
        requestId: request.requestId,
        accountId: request.accountId,
        accepted: () => {
          const ended = bridge.authSession.retireCredential(
            request.accountId,
            request.credentialVersion,
          );
          if (!ended) accounts.retire(request.accountId);
        },
      });
      bridge.fanOut(RunnerHostEvent.authAccountRetired, request.accountId);
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.desktopStateRetireRemovedCredential,
    async (_event, raw): Promise<void> => {
      const request = retireRemovedCredentialSchema.parse(raw);
      if (duplicateRemoval(request.accountId, request.token)) return;
      removedTokens.add(request.token);
      await service.retireAccount({
        requestId: request.requestId,
        accountId: request.accountId,
        accepted: () => {
          const ended = bridge.authSession.endRemovedToken(
            request.accountId,
            request.token,
          );
          if (!ended) accounts.retire(request.accountId);
        },
      });
      bridge.fanOut(RunnerHostEvent.authAccountRetired, request.accountId);
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.desktopStateFenceCredential,
    (_event, raw): void => {
      const request = fenceCredentialSchema.parse(raw);
      bridge.authSession.fencePendingToken(request.token);
    },
  );

  // A closed window's binding goes with it.
  const forgetClosedWindows = (): void => {
    for (const windowId of accounts.boundWindows()) {
      if (bridge.windowRegistry.getRecordById(windowId) === null) {
        accounts.forgetWindow(windowId);
      }
    }
  };
  bridge.windowRegistry.on("change", forgetClosedWindows);

  bridge.disposeFns.push(
    () => {
      bridge.windowRegistry.off("change", forgetClosedWindows);
    },
    service.onChange((change) => {
      // In the clear's own turn, at acceptance: an account write that waited
      // behind it carries the admission before it and is refused.
      if (change.kind === "cleared") accounts.renew();
      publishChange(bridge, accounts, change);
    }),
    accounts.onAdmission((admission) => {
      bridge.fanOut(RunnerHostEvent.desktopStateAdmission, admission);
    }),
  );
}

function publishChange(
  bridge: DesktopStateIpcBridge,
  accounts: DesktopStateAdmissions,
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
