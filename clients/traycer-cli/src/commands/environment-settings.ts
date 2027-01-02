import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { hostInventory } from "./environment";
import type {
  StatusRequest,
  Owner,
} from "@traycer/protocol/environment/environment-operations";
import { environmentPath } from "@traycer-clients/shared/environment/environment-cloud";
import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import {
  sameOwner,
  environmentKeySchema,
  referenceSchema,
  revisionSchema,
  type EnvironmentVersion,
  type TargetedOperation,
} from "@traycer/protocol/environment/directory";
import type {
  ScopePreview,
  SettingList,
  ShareScope,
} from "@traycer/protocol/environment/environment-settings";
import { operationOutcomeSchema } from "@traycer/protocol/environment/operation-codecs";
import {
  settingListSchema,
  settingPreviewRequestSchema,
  shareScopeSchema,
  settingPreviewResultSchema,
} from "@traycer/protocol/environment/settings-codecs";
import {
  denied,
  stalePreview,
  actor,
  version,
  missing,
  request,
  requireMethod,
  resolveEnvironment,
  type EnvironmentRow,
  type EnvironmentSession,
} from "../internal/environment-directory";
import {
  saveOperation,
  outcomeUncertain,
  uncertain,
} from "../internal/environment-operations";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import type { CommandResult } from "../runner/runner";

type RecordItem = SettingList["items"][number];

// Only a share can be resumed here. Never store a setting value or a delivery credential.
const scopeSchema = z.strictObject({
  kind: z.literal("scope"),
  change: settingPreviewRequestSchema.omit({ inverseOf: true }).extend({
    scope: z.strictObject({
      kind: z.literal("here"),
      environmentId: environmentKeySchema,
    }),
    action: z.literal("share"),
    previewRef: referenceSchema,
  }),
  revision: revisionSchema,
  sourceId: referenceSchema.nullable(),
  previousScope: shareScopeSchema.nullable(),
});
type SavedScope = z.infer<typeof scopeSchema>;

function path(environmentId: string) {
  return environmentPath(environmentId) + "/settings";
}

function visible(session: EnvironmentSession, row: EnvironmentRow, id: string) {
  return session.rows.find(
    (candidate) =>
      candidate.environmentId === id && sameOwner(candidate.owner, row.owner),
  );
}

function readable(session: EnvironmentSession, row: EnvironmentRow) {
  if (
    !row.entry ||
    !row.capabilities.includes("readSettings") ||
    (session.actingAs !== null && session.actingAs !== row.environmentId)
  )
    throw denied();
  return row.entry;
}

function writable(session: EnvironmentSession, row: EnvironmentRow) {
  const entry = readable(session, row);
  if (
    !entry.capabilities.includes("changeSettings") ||
    !entry.capabilities.includes("shareFrom") ||
    !entry.capabilities.includes("shareInto") ||
    session.actingAs !== null
  )
    throw denied();
  requireMethod(session, "scoped.item.commit");
  requireMethod(session, "scoped.item.status");
  return { actor: actor(session, row.owner), target: version(entry) };
}

function checkScope(
  session: EnvironmentSession,
  row: EnvironmentRow,
  scope: ShareScope | null,
) {
  if (scope?.kind === "includingFuture") {
    const account = session.owners.find((item) =>
      sameOwner(item.owner, row.owner),
    );
    if (!account?.capabilities.includes("shareWithFuture")) throw denied();
  }
  if (scope?.kind !== "fixed") return;
  for (const id of scope.environmentIds) {
    const destination = visible(session, row, id);
    if (
      !destination?.capabilities.includes("shareInto") ||
      !destination.capabilities.includes("readSettings")
    )
      throw denied();
  }
}

function list(
  session: EnvironmentSession,
  row: EnvironmentRow,
  records: readonly RecordItem[],
): CommandResult {
  const { environmentId } = row;
  const output = records.map(
    ({ key, kind, os, source, itemRevision, state }) => {
      const scope = state === "following" ? source?.scope : undefined;
      const ids =
        scope?.kind === "fixed"
          ? [...scope.environmentIds].sort(
              (a, b) =>
                Number(b === environmentId) - Number(a === environmentId),
            )
          : scope?.kind === "here"
            ? [scope.environmentId]
            : [];
      const destinations = ids.flatMap((id) => {
        const destination = visible(session, row, id);
        return destination?.capabilities.includes("readSettings")
          ? [{ environmentId: id, name: destination.name }]
          : [];
      });
      return {
        key,
        kind,
        os,
        revision: itemRevision,
        scope: scope?.kind ?? null,
        destinations,
      };
    },
  );
  return {
    data: { environmentId, items: output },
    human: output
      .map((item) => {
        const names = item.destinations.map((destination) => destination.name);
        const description =
          item.scope === "includingFuture"
            ? "Shared with every environment"
            : item.scope === "fixed"
              ? "Shared with " + new Intl.ListFormat("en").format(names)
              : row.name;
        return item.key + "   " + description + " · revision " + item.revision;
      })
      .join("\n"),
    exitCode: 0,
  };
}

function checkPreview(
  preview: ScopePreview,
  operation: TargetedOperation,
  item: RecordItem,
) {
  if (
    !isDeepStrictEqual(preview.operation, operation) ||
    preview.conflicts.length ||
    preview.inverseOf !== null ||
    !isDeepStrictEqual(preview.previousScope, item.source?.scope ?? null) ||
    (item.source && !isDeepStrictEqual(item.source, preview.source))
  )
    throw stalePreview();
  const prior = preview.previousScope;
  if (prior?.kind === "fixed") {
    const ids = new Set(
      preview.before.map((item) => item.target.environmentId),
    );
    if (
      ids.size !== prior.environmentIds.length ||
      prior.environmentIds.some((id) => !ids.has(id))
    )
      throw stalePreview();
  }
  const os = item.os === "any" ? null : item.os;
  for (const rows of [preview.before, preview.after]) {
    if (
      new Set(rows.map((r) => r.target.environmentId)).size !== rows.length ||
      rows.some(
        (r) =>
          r.key !== item.key ||
          r.os !== os ||
          !sameOwner(r.target.owner, operation.target.owner),
      )
    )
      throw stalePreview();
  }
  const before = preview.before.find(
    (r) => r.target.environmentId === operation.target.environmentId,
  );
  if (
    before?.state !== "following" ||
    before.itemRevision !== item.itemRevision
  )
    throw stalePreview();
}

function reviewedChanges(
  session: EnvironmentSession,
  target: EnvironmentVersion,
  preview: ScopePreview,
) {
  const after = new Map(
    preview.after.map((item) => [item.target.environmentId, item]),
  );
  if (after.size !== preview.before.length) throw stalePreview();
  const removed = [];
  for (const item of preview.before) {
    const { environmentId } = item.target;
    const next = after.get(environmentId);
    if (!next || !isDeepStrictEqual(next.target, item.target))
      throw stalePreview();
    if (environmentId === target.environmentId) {
      if (next.state !== "following" || !isDeepStrictEqual(next.target, target))
        throw stalePreview();
      continue;
    }
    const row = session.rows.find((r) => r.environmentId === environmentId);
    if (
      !row?.entry ||
      !row.capabilities.includes("readSettings") ||
      !sameOwner(row.owner, target.owner)
    )
      throw denied();
    if (row.entry.generation !== item.target.generation) throw stalePreview();
    if (next.state !== (item.state === "exception" ? "exception" : "absent"))
      throw stalePreview();
    if (item.state === "following")
      removed.push({
        environmentId,
        name: row.name,
        computers: item.computers,
      });
  }
  const here = after.get(target.environmentId);
  if (!here) throw stalePreview();
  return { removed, revision: here.itemRevision };
}

export async function settings(
  session: EnvironmentSession,
  row: EnvironmentRow,
  change: { key: string; revision: string } | null,
): Promise<CommandResult> {
  const context = change ? writable(session, row) : null;
  if (context) requireMethod(session, "scoped.item.preview");
  else readable(session, row);
  const { environmentId } = row;
  const response = await request(
    session,
    "scoped.item.list",
    path(environmentId),
    settingListSchema,
  );
  const records = response.items.filter((item) => item.state !== "absent");
  if (!change || !context) return list(session, row, records);
  const matches = records.filter((item) => item.key === change.key);
  if (!matches.length) throw missing();
  const [item] = matches;
  const { key, kind, os, itemRevision, source } = item;
  if (
    matches.length !== 1 ||
    itemRevision !== change.revision ||
    item.state !== "following" ||
    source?.kind === "skill"
  )
    throw stalePreview();
  // Sharing a native item even with its own environment would create a source.
  if (!source)
    return {
      data: { environmentId, key, revision: itemRevision, changed: false },
      human: key + " is already limited to " + row.name + ".",
      exitCode: 0,
    };
  const previousScope = source.scope;
  checkScope(session, row, previousScope);
  const { actor, target } = context;
  const edit = {
    key,
    kind,
    os,
    itemRevision,
    scope: { kind: "here", environmentId },
    action: "share",
  } as const;
  const operation = {
    actor,
    target,
    operationId: randomUUID(),
    fingerprint: canonicalJsonSha256({ actor, body: { target, ...edit } }),
  };
  const payload = { operation, ...edit };
  const { preview, previewRef } = await request(
    session,
    "scoped.item.preview",
    { path: path(environmentId) + "/preview", body: payload },
    settingPreviewResultSchema,
  );
  checkPreview(preview, operation, item);
  const { removed, revision } = reviewedChanges(session, target, preview);
  const inventory = removed.some((item) => item.computers.length > 0)
    ? await hostInventory(session)
    : null;

  const saved: SavedScope = {
    kind: "scope",
    change: { ...payload, previewRef },
    previousScope,
    sourceId: source.sourceId,
    revision,
  };
  await saveOperation(
    session,
    row.owner,
    {
      actor,
      operationId: operation.operationId,
      fingerprint: operation.fingerprint,
    },
    saved,
  );
  const losses = removed.map(
    (item) =>
      "Remove from " +
      item.name +
      (item.computers.length
        ? " on " +
          new Intl.ListFormat("en").format(
            item.computers.map((id) => inventory?.get(id)?.displayName ?? id),
          )
        : "") +
      ".",
  );
  return {
    data: {
      environmentId,
      operationId: operation.operationId,
      key,
      revision: itemRevision,
      removed,
    },
    human:
      ["Keep in " + row.name + ".", ...losses].join(" ") +
      "\nReview " +
      operation.operationId +
      " before confirming.",
    exitCode: 0,
  };
}

async function status(session: EnvironmentSession, saved: SavedScope) {
  const { operationId, target } = saved.change.operation;
  return request(
    session,
    "scoped.item.status",
    { path: path(target.environmentId) + "/status", body: { operationId } },
    operationOutcomeSchema,
  );
}

async function commit(session: EnvironmentSession, saved: SavedScope) {
  const { operationId, target } = saved.change.operation;
  try {
    const result = await request(
      session,
      "scoped.item.commit",
      { path: path(target.environmentId) + "/commit", body: saved.change },
      operationOutcomeSchema,
    );
    if (result.kind !== "unknown") return result;
  } catch (error) {
    if (!outcomeUncertain(error)) throw error;
  }
  return status(session, saved).catch(() => {
    throw uncertain(operationId);
  });
}

function checkConfirmation(
  session: EnvironmentSession,
  saved: SavedScope,
  revision: string,
) {
  const { operation, scope, key, kind, os, itemRevision, action } =
    saved.change;
  const row = resolveEnvironment(session, operation.target.environmentId);
  const { actor, target } = writable(session, row);
  checkScope(session, row, saved.previousScope);
  if (
    saved.sourceId === null ||
    revision !== itemRevision ||
    scope.environmentId !== target.environmentId ||
    !isDeepStrictEqual(target, operation.target) ||
    canonicalJsonSha256({
      actor,
      body: { target, key, kind, os, itemRevision, scope, action },
    }) !== operation.fingerprint
  )
    throw stalePreview();
}

export async function resumeScope(
  session: EnvironmentSession,
  record: { owner: Owner; identity: StatusRequest; continuation?: unknown },
  revision: string | null,
): Promise<CommandResult> {
  const parsed = scopeSchema.safeParse(record.continuation);
  if (!parsed.success) throw missing();
  const saved = parsed.data;
  const { target: address, ...identity } = saved.change.operation;
  if (
    !sameOwner(record.owner, address.owner) ||
    !isDeepStrictEqual(record.identity, identity)
  )
    throw stalePreview();

  const {
    key,
    operation: { operationId, target },
  } = saved.change;
  const { environmentId } = target;
  const entry = readable(session, resolveEnvironment(session, environmentId));
  if (
    !sameOwner(entry.owner, target.owner) ||
    entry.generation !== target.generation
  )
    throw denied();
  if (revision !== null) checkConfirmation(session, saved, revision);
  const data =
    revision === null
      ? await status(session, saved)
      : await commit(session, saved);
  if (
    data.operationId !== operationId ||
    (data.kind === "applied" &&
      (data.effectIds.length !== 1 ||
        (saved.sourceId !== null && data.effectIds[0] !== saved.sourceId)))
  )
    throw uncertain(operationId);
  if (data.kind === "denied") throw denied();
  if (revision === null && data.kind !== "stalePreview")
    return { data, human: operationId + "   " + data.kind, exitCode: 0 };
  if (
    data.kind === "pending" ||
    data.kind === "pendingRecovery" ||
    data.kind === "unknown"
  )
    throw uncertain(operationId);
  if (data.kind !== "applied")
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: "Review the changes and try again.",
      details: data,
      exitCode: 1,
    });
  // A later edit can already have changed the listing when an old receipt is replayed.
  return {
    data: { environmentId, key, operationId, revision: saved.revision },
    human:
      "Updated " + key + " · revision " + saved.revision + " · " + operationId,
    exitCode: 0,
  };
}
