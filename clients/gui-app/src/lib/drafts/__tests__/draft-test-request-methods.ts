import { signedInAccount } from "@/lib/host/__tests__/signed-in-account";

/** A scripted host requester that handles both caller entry points. */
export function withDraftTestRequestMethods<
  Client extends { readonly request: unknown },
>(
  client: Client,
): Client & {
  readonly requestAsVersion: Client["request"];
  readonly getRequestContextUserId: () => string | null;
} {
  return {
    ...client,
    requestAsVersion: client.request,
    // The mirror reads whose account a write is made as.
    getRequestContextUserId: signedInAccount,
  };
}
