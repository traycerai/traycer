import { syncSecretRequestTerminalFromDetail } from "@/hooks/sandboxes/use-secret-request-resolve-mutation";
import {
  type SecretRequestDetailGrantPayload,
  type SecretRequestDetailQueryResult,
  type SecretRequestDetailRefetch,
} from "@/hooks/sandboxes/use-secret-request-detail-query";
import { clearSecretRequestUncertain } from "@/lib/sandboxes/secret-request-state";

export type GrantRequestDetailPayload = SecretRequestDetailGrantPayload;

export type { SecretRequestDetailRefetch };

export function grantRequestDetailFromQuery(
  data: SecretRequestDetailQueryResult | undefined,
): GrantRequestDetailPayload | null {
  if (data === undefined || data.kind !== "ok") {
    return null;
  }
  return data.detail;
}

export function syncGrantRequestFromDetailRefetch(input: {
  readonly userId: string | null;
  readonly environmentId: string;
  readonly requestId: string;
  readonly detail: GrantRequestDetailPayload;
}): void {
  if (input.userId === null) {
    return;
  }
  clearSecretRequestUncertain({
    userId: input.userId,
    environmentId: input.environmentId,
    requestId: input.requestId,
  });
  syncSecretRequestTerminalFromDetail({
    userId: input.userId,
    environmentId: input.environmentId,
    detail: input.detail,
  });
}
