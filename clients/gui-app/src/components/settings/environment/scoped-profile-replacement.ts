import { z } from "zod";
import {
  scopedReplacementSchema,
  signInAuthorizationSchema,
} from "@traycer/protocol/environment/settings-codecs";
import type { SignInAuthorization } from "@traycer/protocol/environment/environment-settings";
import { authnHarnessConnectionsResponseSchema } from "@traycer-clients/shared/environment/authn-environment-schemas";
import {
  environmentPath,
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import { scopedAuthn } from "@/hooks/environment/scoped-authn";
import {
  itemScope,
  validateItemPreview,
  type Item,
} from "./scoped-item-intent";
import {
  canWriteItems,
  prepareItem,
  supports,
  type ItemContext,
  type Reviewed,
} from "./scoped-items";

const kindSchema = z.enum(["device_auth", "oauth_code"]);
const addressSchema = z.object({
  profileId: z.uuid(),
  harnessId: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  kind: kindSchema,
});
type Address = z.infer<typeof addressSchema>;
const connectionSchema = addressSchema.extend({
  status: z.enum(["pending", "connected", "staged"]),
  attemptId: z.uuid().optional(),
  signInAuthorization: signInAuthorizationSchema.optional(),
  deviceCode: z
    .object({
      userCode: z.string().min(1).max(64),
      verificationUri: z.url({ protocol: /^https$/ }),
      expiresAt: z.iso.datetime({ offset: true }),
      intervalSeconds: z.number().int().min(1).max(60),
    })
    .nullish(),
  signIn: z
    .object({
      url: z.url({ protocol: /^https$/ }),
      expiresAt: z.iso.datetime({ offset: true }),
    })
    .nullish(),
});
type Answer =
  | { kind: "verified"; signInAuthorization: SignInAuthorization }
  | {
      kind: "device_auth";
      attemptId: string;
      url: string;
      code: string;
      intervalMs: number;
      expiresAt: number;
    }
  | { kind: "oauth_code"; attemptId: string; url: string; expiresAt: number };

function refused(): never {
  throw new Error(SETTINGS_REFUSED_MESSAGE);
}

function pending(row: z.infer<typeof connectionSchema>): Answer {
  const { attemptId, deviceCode, signIn } = row;
  if (!attemptId || row.signInAuthorization) refused();
  if (row.kind === "device_auth" && deviceCode && !signIn) {
    const expiresAt = Date.parse(deviceCode.expiresAt);
    if (expiresAt <= Date.now()) refused();
    return {
      kind: "device_auth",
      attemptId,
      url: deviceCode.verificationUri,
      code: deviceCode.userCode,
      expiresAt,
      intervalMs: deviceCode.intervalSeconds * 1000,
    };
  }
  if (row.kind === "oauth_code" && signIn && !deviceCode) {
    const expiresAt = Date.parse(signIn.expiresAt);
    if (expiresAt <= Date.now()) refused();
    return { kind: "oauth_code", attemptId, url: signIn.url, expiresAt };
  }
  return refused();
}

export function verifyProfileAnswer(
  data: unknown,
  target: Address,
  attemptId: string | null,
): Answer {
  const row = connectionSchema.parse(data);
  if (
    row.profileId !== target.profileId ||
    row.harnessId !== target.harnessId ||
    row.kind !== target.kind
  )
    refused();
  if (row.status === "pending") {
    if (attemptId && row.attemptId !== attemptId) refused();
    return pending(row);
  }
  const auth = row.signInAuthorization;
  if (
    !auth ||
    !attemptId ||
    auth.attemptId !== attemptId ||
    (row.attemptId && row.attemptId !== attemptId)
  )
    refused();
  return { kind: "verified", signInAuthorization: auth };
}

export interface ProfileReview {
  review: Reviewed;
  target: Address;
  expectedBindingVersion: number | null;
  expectedAccount: string | null;
}

function connectionsPath(ctx: ItemContext) {
  return environmentPath(ctx.home.id) + "/secrets/harness-connections";
}

export async function previewProfile(
  cloud: EnvironmentCloud,
  ctx: ItemContext,
  item: Item,
  {
    shared,
    expectedAccount,
  }: { shared: boolean; expectedAccount: string | null },
): Promise<ProfileReview> {
  if (
    !canWriteItems(ctx) ||
    !supports(ctx, "scoped.profile.link") ||
    item.kind !== "managed_profile"
  )
    refused();
  const rows = await scopedAuthn(cloud, ctx.identity, {
    method: "scoped.profile.link",
    path: connectionsPath(ctx),
    schema: authnHarnessConnectionsResponseSchema,
  });
  const matches = rows.connections.filter(
    (row) => row.harnessId + ":" + row.profileId === item.key,
  );
  if (matches.length !== 1) refused();
  const match = matches[0];
  if (match.bindingVersion === undefined) refused();
  const target = addressSchema.parse(match);
  const review = await prepareItem(
    cloud,
    ctx,
    item,
    shared
      ? {
          action: "replace",
          scope: itemScope(item, ctx.home.id),
        }
      : {
          action: "onlyHere",
          scope: { kind: "here", environmentId: ctx.home.id },
        },
  );
  return {
    review,
    target,
    expectedBindingVersion: match.bindingVersion,
    expectedAccount,
  };
}

export async function startProfile(
  cloud: EnvironmentCloud,
  ctx: ItemContext,
  input: ProfileReview,
): Promise<Answer> {
  const { review, target, expectedBindingVersion } = input;
  const { request, result } = review;
  validateItemPreview(request, result);
  const scopedReplacement = scopedReplacementSchema.parse({
    request,
    previewRef: result.previewRef,
  });
  const payload = {
    kind: target.kind,
    harnessId: target.harnessId,
    expectedBindingVersion,
    scopedReplacement,
    ...(target.kind === "oauth_code"
      ? { expectedAccount: input.expectedAccount }
      : {}),
  };
  const row = await scopedAuthn(cloud, ctx.identity, {
    method: "scoped.profile.link",
    dispatchId: request.operation.operationId,
    path: connectionsPath(ctx) + "/" + target.profileId + "/connect",
    payload,
    schema: connectionSchema,
  });
  return verifyProfileAnswer(row, target, null);
}

export async function finishProfile(
  cloud: EnvironmentCloud,
  ctx: ItemContext,
  input: ProfileReview,
  {
    attempt,
    code,
  }: { attempt: Exclude<Answer, { kind: "verified" }>; code: string | null },
): Promise<Answer> {
  const { review, target, expectedBindingVersion } = input;
  if (Date.now() >= attempt.expiresAt || attempt.kind !== target.kind)
    refused();
  const { attemptId } = attempt;
  const base = {
    method: "scoped.profile.link" as const,
    dispatchId: review.request.operation.operationId,
  };
  const path = connectionsPath(ctx) + "/" + target.profileId;
  const payload = { expectedBindingVersion, attemptId };
  if (attempt.kind === "device_auth") {
    const row = await scopedAuthn(cloud, ctx.identity, {
      ...base,
      path: path + "/poll",
      payload,
      schema: connectionSchema,
    });
    return verifyProfileAnswer(row, target, attemptId);
  }
  if (!code || code.length > 4096) refused();
  const complete = { ...payload, code };
  const response = await scopedAuthn(cloud, ctx.identity, {
    ...base,
    path: path + "/complete",
    payload: complete,
    schema: z.object({ connection: connectionSchema, mismatch: z.null() }),
  });
  return verifyProfileAnswer(response.connection, target, attemptId);
}
export type ProfileAnswer = Answer;
