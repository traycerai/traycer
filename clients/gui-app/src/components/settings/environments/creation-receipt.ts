import { z } from "zod";
import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import { environmentStatusSchema } from "@traycer/protocol/environment/operation-codecs";
import type {
  EnvironmentCreate,
  StatusRequest,
} from "@traycer/protocol/environment/environment-operations";
import {
  EnvironmentCloudError,
  SECRETS_NO_ANSWER_MESSAGE,
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import { scopedPersistKey } from "@/lib/persist/keys";
import {
  operationIdentity,
  scopedAuthn,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import type { OwnerRow } from "./environment-creation";

const pendingSchema = z.strictObject({
  operationId: z.uuid(),
  fingerprint: z.uuid(),
  digest: z.string().min(1),
});

// Names and the chosen roster stay out of storage. A directory refresh can
// change the revision but must not turn a lost receipt into a new write.
function receiptKey(
  cloud: EnvironmentCloud,
  actor: StatusRequest["actor"],
  owner: OwnerRow["owner"],
  name: string,
) {
  return scopedPersistKey(
    "environment-create",
    canonicalJsonSha256([cloud.authnBaseUrl, actor, owner, name.trim()]),
  );
}

function pending(key: string) {
  const saved = window.localStorage.getItem(key);
  return saved === null ? null : pendingSchema.parse(JSON.parse(saved));
}

export function creationIdentity(
  cloud: EnvironmentCloud,
  identity: DirectoryIdentity,
  row: OwnerRow,
  name: string,
): StatusRequest {
  const fresh = operationIdentity(identity, row);
  const held = pending(receiptKey(cloud, fresh.actor, row.owner, name));
  return held
    ? {
        actor: fresh.actor,
        operationId: held.operationId,
        fingerprint: held.fingerprint,
      }
    : fresh;
}

function uncertain(): never {
  throw new EnvironmentCloudError(
    "no_response",
    SECRETS_NO_ANSWER_MESSAGE.change,
  );
}

async function readStatus(
  cloud: EnvironmentCloud,
  identity: DirectoryIdentity,
  payload: StatusRequest,
) {
  try {
    return await scopedAuthn(cloud, identity, {
      method: "scoped.operation.status",
      path: "api/v3/environments/operations/status",
      payload,
      schema: environmentStatusSchema,
    });
  } catch (error) {
    // The directory service returns 404 when it has no receipt yet.
    if (error instanceof EnvironmentCloudError && error.kind === "invalid")
      return null;
    return uncertain();
  }
}

function settle(
  key: string,
  operationId: string,
  answer: z.infer<typeof environmentStatusSchema> | null,
) {
  if (
    !answer ||
    answer.operationId !== operationId ||
    answer.kind === "pending" ||
    answer.kind === "pendingRecovery" ||
    answer.kind === "unknown" ||
    answer.kind === "authorityUnavailable"
  )
    return uncertain();
  if (answer.kind === "applied") {
    if (
      !("environmentId" in answer) ||
      !answer.effectIds.includes(answer.environmentId)
    )
      return uncertain();
    forget(key, operationId);
    return answer.environmentId;
  }
  forget(key, operationId);
  throw new Error(SETTINGS_REFUSED_MESSAGE);
}

function forget(key: string, operationId: string) {
  if (pending(key)?.operationId === operationId)
    window.localStorage.removeItem(key);
}

async function write(
  cloud: EnvironmentCloud,
  identity: DirectoryIdentity,
  input: EnvironmentCreate,
  key: string,
) {
  try {
    return await scopedAuthn(cloud, identity, {
      method: "scoped.environment.create",
      path: "api/v3/environments",
      payload: input,
      schema: environmentStatusSchema,
    });
  } catch (error) {
    if (
      error instanceof EnvironmentCloudError &&
      (error.kind === "invalid" || error.kind === "forbidden")
    ) {
      forget(key, input.operationId);
      throw new Error(SETTINGS_REFUSED_MESSAGE);
    }
    return null;
  }
}

export async function submitCreation(
  cloud: EnvironmentCloud,
  identity: DirectoryIdentity,
  input: EnvironmentCreate,
) {
  const { actor, operationId, fingerprint } = input;
  const key = receiptKey(cloud, actor, input.owner, input.name);
  const held = pending(key);
  const digest = canonicalJsonSha256(input);
  if (held) {
    const status = await readStatus(cloud, identity, {
      actor,
      operationId: held.operationId,
      fingerprint: held.fingerprint,
    });
    if (status) return settle(key, held.operationId, status);
    if (
      held.digest !== digest ||
      held.operationId !== operationId ||
      pending(key)?.operationId !== operationId
    )
      return uncertain();
  } else {
    window.localStorage.setItem(
      key,
      JSON.stringify({ operationId, fingerprint, digest }),
    );
  }
  const result = await write(cloud, identity, input, key);
  if (
    result &&
    result.kind !== "pending" &&
    result.kind !== "pendingRecovery" &&
    result.kind !== "unknown"
  )
    return settle(key, operationId, result);
  const status = await readStatus(cloud, identity, {
    actor,
    operationId,
    fingerprint,
  });
  return settle(key, operationId, status);
}
