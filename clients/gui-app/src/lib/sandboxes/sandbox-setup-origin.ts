import { isRecord } from "@/lib/editor/prosemirror-json";

export interface SandboxSetupDraftOrigin {
  readonly hostId: string;
  readonly epicId: string;
  readonly environmentId: string;
  readonly repository: { readonly owner: string; readonly repo: string };
}

export function parseSetupOriginField(
  value: unknown,
): { readonly sandboxSetupOrigin?: SandboxSetupDraftOrigin } {
  if (
    !isRecord(value) ||
    typeof value.hostId !== "string" ||
    typeof value.epicId !== "string" ||
    typeof value.environmentId !== "string" ||
    !isRecord(value.repository) ||
    typeof value.repository.owner !== "string" ||
    typeof value.repository.repo !== "string"
  )
    return {};
  return {
    sandboxSetupOrigin: {
      hostId: value.hostId,
      epicId: value.epicId,
      environmentId: value.environmentId,
      repository: {
        owner: value.repository.owner,
        repo: value.repository.repo,
      },
    },
  };
}
