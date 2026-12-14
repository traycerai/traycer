import {
  LegacyLandingPickMigration,
  type LandingPreferenceWindows,
} from "../windows/legacy-landing-picks";
import {
  removeRemotePartitions,
  renewRemotePartitionWriterId,
} from "../browser-view/remote-network/remote-partition-store";
import { landingStagingShown } from "../windows/landing-staging-shown";
import type { SelectionAuthoritySnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { accountPreferenceOperationSchema } from "@traycer-clients/shared/account-preference-operations";
import { devicePreferenceOperationSchema } from "@traycer-clients/shared/device-preference-operations";
import { legacyImportRequestSchema } from "@traycer-clients/shared/legacy-import";
import {
  openingDraftRequestSchema,
  openingDraftPurgeSchema,
} from "@traycer-clients/shared/opening-chat-draft";
import { randomUUID } from "node:crypto";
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
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";
import { parseJsonValue } from "../../ipc-contracts/window-state-parsers";
import type { DesktopStateAdmissions } from "../desktop-state/desktop-state-admissions";
import {
  asRecordValue,
  type DesktopStateService,
  type LandingStagingRetirements,
  type DesktopStateWrites,
} from "../desktop-state/desktop-state-service";
import { log } from "../app/logger";
import type { RemovedAccountCredentials } from "@traycer/protocol/config/credentials-mutation";
import type { DesktopAuthSession } from "../auth/desktop-auth-session";
import type { FileTokenStore } from "../auth/file-token-store";
import { loggableError } from "@traycer-clients/shared/platform/desktop-state-fault";

/** The main-process services used by the desktop state invokes. */
export interface DesktopStateIpcBridge {
  readonly perWindowState?: LandingPreferenceWindows;
  pinHostAbsentFromCompleteFleet?(hostId: string): boolean;
  selectionSnapshot?(): SelectionAuthoritySnapshot | null;
  readonly authSession: Pick<
    DesktopAuthSession,
    "get" | "getProjection" | "fenceRemovedToken" | "recordCredentialEnd"
  >;
  readonly authTokenStore?: Partial<
    Pick<FileTokenStore, "onCredentialRemoved" | "get" | "subscribe">
  >;
  readonly disposeFns: Array<() => void>;
  readonly windowRegistry: {
    getRecordById(windowId: string): { readonly windowId: string } | null;
    getRecordByWebContentsId(id: number): { readonly windowId: string } | null;
    on(event: "change", listener: () => void): void;
    off(event: "change", listener: () => void): void;
  };
  handleInvoke(
    channel: string,
    handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown,
  ): void;
  handleSync(channel: string, compute: () => unknown): void;
  fanOut(channel: string, payload: unknown): void;
  safeSendToWindow(
    windowId: string,
    channel: string,
    payload: unknown,
  ): boolean;
}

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
  appliedClearRevision: revisionSchema.default(0),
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
  value: z.unknown().optional(),
  clearRevision: revisionSchema.optional(),
  edit: z
    .strictObject({
      version: revisionSchema,
      initialize: z.unknown().optional(),
      operation: z
        .union([
          accountPreferenceOperationSchema,
          devicePreferenceOperationSchema,
        ])
        .optional(),
      fields: z.array(
        z.discriminatedUnion("kind", [
          z.strictObject({
            kind: z.literal("delete"),
            path: z.array(z.string()).min(1).max(32),
            draftId: z.string().min(1).max(256).optional(),
          }),
          z.strictObject({
            kind: z.literal("set"),
            path: z.array(z.string()).min(1).max(32),
            value: z.unknown(),
          }),
        ]),
      ),
    })
    .optional(),
});
const removeSchema = z.strictObject({
  requestId: requestIdSchema,
  id: recordIdSchema,
  admissionId: writeAdmissionSchema,
  clearRevision: revisionSchema,
});
const saveConfirmedSchema = z.strictObject({
  requestId: requestIdSchema,
  id: recordIdSchema,
  admissionId: writeAdmissionSchema,
  operation: devicePreferenceOperationSchema,
  version: revisionSchema,
  clearRevision: revisionSchema,
});
const setPinsSchema = z.strictObject({
  requestId: requestIdSchema,
  id: recordIdSchema,
  admissionId: writeAdmissionSchema,
  version: revisionSchema,
  clearRevision: revisionSchema,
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
  clearRevision: revisionSchema,
});
const markSeenSchema = z.strictObject({
  requestId: requestIdSchema,
  id: recordIdSchema,
  admissionId: writeAdmissionSchema,
  version: revisionSchema,
  markKey: z.string().min(1).max(MAX_ID_LENGTH),
  seenAt: timeSchema,
  clearRevision: revisionSchema,
});
const awaitDurableSchema = z.strictObject({ requestId: requestIdSchema });
const clearSchema = z.strictObject({ requestId: requestIdSchema });
/** Answers with what ends the copy of old landing picks (`LegacyLandingPickMigration.dispose`). */
export function registerDesktopStateIpc(
  bridge: DesktopStateIpcBridge,
  service: DesktopStateService,
  accounts: DesktopStateAdmissions,
  retirements: LandingStagingRetirements | null,
): () => Promise<void> {
  const windows = bridge.perWindowState;
  const landingMigration =
    windows === undefined
      ? null
      : new LegacyLandingPickMigration(windows, service);
  if (landingMigration !== null && windows !== undefined) {
    bridge.disposeFns.push(
      () => void landingMigration.dispose(),
      windows.onDurableLandingLineage(() => {
        service.pruneRetiredLandingPicks((owner, accountId) =>
          !windows.requiresLandingAdmission() && accountId !== null
            ? windows.retiredLandingPickKeys(accountId)
            : windows.retiredLandingPickKeysForOwner(owner),
        );
      }),
      windows.onDurableLandingClaim((accountId, isEligible) => {
        const stillAdmitted = (): boolean =>
          accounts
            .boundWindows()
            .some(
              (windowId) =>
                bridge.windowRegistry.getRecordById(windowId) !== null &&
                isEligible(windowId),
            );
        if (!stillAdmitted()) return;
        landingMigration.accountBound(accountId, stillAdmitted);
      }),
    );
    if (retirements !== null) {
      service.setLandingStagingPlacement(
        landingStagingShown(
          windows,
          (windowId) => bridge.windowRegistry.getRecordById(windowId) !== null,
          () => bridge.selectionSnapshot?.() ?? null,
        ),
      );
      bridge.disposeFns.push(
        service.trackMirroredDraftRetirements(retirements),
      );
    }
  }
  accounts.trackStagingCutoffs(() => service.stagingCutoffs());
  const windowOf = (event: IpcMainInvokeEvent): string | null =>
    bridge.windowRegistry.getRecordByWebContentsId(event.sender.id)?.windowId ??
    null;

  // Judged in the operation's own turn, so a write that waited behind a
  // sign-out, a switch or a clear is refused even though it arrived first.
  // An account record's delete needs the binding too: a sign-out's files go
  // with the main process's own retirement, and a delete without one could
  // come from before an outside switch, which keeps the old account's picks.
  const writes = (
    event: IpcMainInvokeEvent,
    admission: { readonly admissionId: number | null },
  ): DesktopStateWrites => {
    const windowId = windowOf(event);
    const windowLifetime =
      windowId === null ? undefined : accounts.windowLifetime(windowId);
    return service.admitting(
      (id) => {
        if (service.routeOf(id.key)?.scope !== "account") return;
        if (
          id.accountId === null ||
          windowId === null ||
          windowLifetime === undefined ||
          windowOf(event) !== windowId ||
          accounts.windowLifetime(windowId) !== windowLifetime ||
          admission.admissionId === null ||
          !accounts.canWrite(windowId, id.accountId, admission.admissionId)
        ) {
          const error = new Error("Window is not bound under this admission");
          error.name = "DesktopStateAdmissionError";
          throw error;
        }
      },
      (hostId) => bridge.pinHostAbsentFromCompleteFleet?.(hostId) === true,
    );
  };

  bridge.handleInvoke(RunnerHostInvoke.desktopStateAdmission, () =>
    accounts.current(),
  );
  bridge.handleInvoke(
    RunnerHostInvoke.desktopStateLoadAccount,
    async (event, raw): Promise<DesktopStateLoadAccountResult> => {
      const request = loadAccountSchema.parse(raw);
      const windowId = windowOf(event);
      let windowLifetime: symbol | undefined;
      const windowCurrent = (): boolean =>
        windowId !== null && windowOf(event) === windowId;
      const stillAdmitted = (): boolean =>
        windowId !== null &&
        windowCurrent() &&
        windowLifetime !== undefined &&
        accounts.windowLifetime(windowId) === windowLifetime &&
        accounts.canWrite(windowId, request.accountId, request.admissionId);
      const importReport: DesktopStateImportReport = request.importReport;
      const loaded =
        windowId === null
          ? null
          : await service.loadAccount({
              requestId: request.requestId,
              accountId: request.accountId,
              ...(windows === undefined
                ? {}
                : {
                    landingDraftKeysToPrune: () =>
                      windows.retiredLandingPickKeys(request.accountId),
                  }),
              importReport,
              emailImport: request.emailImport,
              // A window that closed while the load was queued is not bound again.
              admit: () => {
                if (
                  !windowCurrent() ||
                  !accounts.bind(
                    windowId,
                    request.admissionId,
                    request.accountId,
                    request.appliedClearRevision,
                  )
                )
                  return false;
                windowLifetime = accounts.windowLifetime(windowId);
                return windowLifetime !== undefined;
              },
              stillAdmitted,
            });
      if (loaded === null) {
        return {
          kind: "stale",
          requestId: request.requestId,
          admission: accounts.current(),
        };
      }
      if (
        windowId !== null &&
        windows !== undefined &&
        (!stillAdmitted() ||
          !(await windows.bindLandingAccount(
            windowId,
            request.accountId,
            request.admissionId,
          )) ||
          !stillAdmitted())
      ) {
        return {
          kind: "stale",
          requestId: request.requestId,
          admission: accounts.current(),
        };
      }
      if (windowId !== null) {
        landingMigration?.accountBound(request.accountId, stillAdmitted);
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

  bridge.handleSync(RunnerHostSync.desktopStateNoticeFrom, () =>
    service.publishedClearRevision(),
  );

  bridge.handleInvoke(RunnerHostInvoke.desktopStateOpen, (_event, raw) => {
    const request = openSchema.parse(raw);
    const importReport: DesktopStateImportReport = request.importReport;
    return service.open({ requestId: request.requestId, importReport });
  });

  bridge.handleInvoke(
    RunnerHostInvoke.desktopStateOpeningDraft,
    (event, raw) => {
      const admission = {
        admissionId: z.number().int().positive(),
        clearRevision: revisionSchema,
      };
      const request = z
        .union([
          openingDraftRequestSchema.extend(admission),
          openingDraftPurgeSchema.extend(admission),
        ])
        .parse(raw);
      const windowId = windowOf(event);
      if (windowId === null) throw new Error("Unknown draft window");
      const senderId = event.sender.id;
      const lifetime = accounts.windowLifetime(windowId);
      return service.openingDraft(
        "purge" in request
          ? request
          : {
              ...request,
              writer: JSON.stringify([windowId, request.writer]),
            },
        () =>
          lifetime !== undefined &&
          bridge.windowRegistry.getRecordByWebContentsId(senderId)?.windowId ===
            windowId &&
          accounts.windowLifetime(windowId) === lifetime &&
          accounts.canWrite(
            windowId,
            request.scope.accountId,
            request.admissionId,
          ),
        // Account binding runs in the desktop state lane. A window that
        // holds an earlier projection must be excluded before the rename.
        () => accounts.boundWindows().every((id) => id === windowId),
      );
    },
  );

  bridge.handleInvoke(RunnerHostInvoke.desktopStateSetItem, (event, raw) => {
    const request = writeSchema.parse(raw);
    return writes(event, request).setItem({
      requestId: request.requestId,
      id: request.id,
      ...(request.value === undefined
        ? {}
        : { value: parseRecordValue(request.value) }),
      clearRevision: request.clearRevision ?? 0,
      ...(request.edit === undefined
        ? {}
        : {
            edit: {
              version: request.edit.version,
              ...(request.edit.initialize === undefined
                ? {}
                : { initialize: parseRecordValue(request.edit.initialize) }),
              ...(request.edit.operation === undefined
                ? {}
                : { operation: request.edit.operation }),
              fields: request.edit.fields.map((field) => {
                if (field.kind === "delete") return field;
                const value = parseJsonValue(field.value);
                if (value === undefined)
                  throw new Error("invalid preference field value");
                return { ...field, value };
              }),
            },
          }),
    });
  });

  bridge.handleInvoke(RunnerHostInvoke.desktopStateRemoveItem, (event, raw) => {
    const request = removeSchema.parse(raw);
    return writes(event, request).removeItem({
      requestId: request.requestId,
      id: request.id,
      clearRevision: request.clearRevision,
    });
  });

  bridge.handleInvoke(
    RunnerHostInvoke.desktopStateSaveConfirmed,
    (event, raw) => {
      const request = saveConfirmedSchema.parse(raw);
      return writes(event, request).saveConfirmed({
        requestId: request.requestId,
        id: request.id,
        operation: request.operation,
        version: request.version,
        clearRevision: request.clearRevision,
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
    RunnerHostInvoke.desktopStateAwaitDurable,
    (_event, raw) => service.awaitDurable(awaitDurableSchema.parse(raw)),
  );

  bridge.handleInvoke(
    RunnerHostInvoke.desktopStateImportLegacy,
    (event, raw) => {
      const request = legacyImportRequestSchema.parse(raw);
      // The stash's rows go to the window whose pass converted them.
      if (
        request.family === "stash" &&
        request.scan.kind === "complete" &&
        request.scan.batch.windowId !== windowOf(event)
      ) {
        throw new Error("a stash import names another window");
      }
      return service.importLegacy(request);
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.desktopStateClear,
    async (_event, raw): Promise<DesktopStateClearResult> => {
      const request = clearSchema.parse(raw);
      // The clear is accepted and proven first, so a refused clear deletes
      // nothing. Real tabs' remote partitions go next, guests closed, data and
      // index rows proven on disk, before the reply, so a reply still means
      // they are gone too. Then this desktop names itself anew to every home.
      // The primary jar is not touched here, so neither are the sign-outs from
      // it a home has not answered: each stays held until its home answers.
      const done = await service.clear({ requestId: request.requestId });
      const reply = { ...done, admission: accounts.current() };
      await removeRemotePartitions(() => true);
      await renewRemotePartitionWriterId();
      return reply;
    },
  );

  const endRemovedCredential = ({
    accountId,
    token,
  }: RemovedAccountCredentials): void => {
    bridge.authSession.fenceRemovedToken(token);
    const live = bridge.authSession.get();
    const committedToken =
      live.profile?.userId === accountId &&
      bridge.authSession.get().credentialVersion === live.credentialVersion
        ? live.token
        : null;
    const ended = bridge.authSession.recordCredentialEnd({
      accountId,
      token,
      committedToken,
      retired: true,
    });
    if (ended) return;
    accounts.retire(accountId);
    bridge.fanOut(
      RunnerHostEvent.authSessionChange,
      bridge.authSession.getProjection(),
    );
  };

  const logRetirementFailure = (error: unknown): void => {
    log.error("[desktop-state] could not retire the removed credential", {
      error: loggableError(error),
    });
  };
  const unsubscribeRemoval = bridge.authTokenStore?.onCredentialRemoved?.(
    (removed) => {
      void service
        .retireAccount({
          requestId: randomUUID(),
          accountId: removed.accountId,
          legacyEmail: removed.legacyEmail,
          accepted: () => {
            const before = accounts.current().admissionId;
            bridge.fanOut(RunnerHostEvent.authAccountRetired, {
              accountId: removed.accountId,
              legacyEmail: removed.legacyEmail,
            });
            endRemovedCredential(removed);
            if (accounts.current().admissionId === before)
              accounts.retire(removed.accountId);
          },
        })
        .catch(logRetirementFailure);
    },
  );
  if (unsubscribeRemoval !== undefined)
    bridge.disposeFns.push(unsubscribeRemoval);
  bridge.disposeFns.push(
    service.onAccountFence(() => {
      if (accounts.current().accountId !== null) accounts.renewAccountView();
    }),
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
      // behind it carries the admission before it and is refused, and so is
      // a landing draft's content from before it.
      if (change.kind === "cleared") {
        windows?.clearLandingDrafts(change.revision).catch((error: unknown) => {
          log.error("[desktop-state] could not clear the landing drafts", {
            error: loggableError(error),
          });
        });
        accounts.renew(change.revision);
      }
      publishChange(bridge, accounts, change);
    }),
    accounts.onAdmission((admission) => {
      bridge.fanOut(RunnerHostEvent.desktopStateAdmission, admission);
    }),
  );
  return () => landingMigration?.dispose() ?? Promise.resolve();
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
