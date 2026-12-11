import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";

export interface EpicFocusSearch {
  readonly focusedAt: number | undefined;
  readonly focusArtifactId: string | undefined;
  readonly focusAgentPublicId: string | undefined;
  readonly focusThreadId: string | undefined;
  readonly migrationSource: "phase" | undefined;
  readonly focusPaneId: string | undefined;
  readonly focusTileInstanceId: string | undefined;
}

export function normalizeEpicFocusSearch(
  search: Record<string, unknown>,
): EpicFocusSearch {
  return {
    focusedAt: normalizeFocusedAt(search.focusedAt),
    focusArtifactId: normalizeFocusArtifactId(search.focusArtifactId),
    focusAgentPublicId: normalizeString(search.focusAgentPublicId),
    focusThreadId: normalizeString(search.focusThreadId),
    migrationSource: normalizeMigrationSource(search.migrationSource),
    focusPaneId: normalizeString(search.focusPaneId),
    focusTileInstanceId: normalizeString(search.focusTileInstanceId),
  };
}

function normalizeFocusedAt(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const normalized = raw.trim();
    if (normalized.length === 0) return undefined;
    const parsed = Number(normalized);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/**
 * The focused node's id. A chat named under an id from before the cloud held
 * it (a v1 task chain's `<taskId>-phase-conversation`) is focused by its cloud
 * id, the id it is listed under; every other id is its own.
 */
function normalizeFocusArtifactId(raw: unknown): string | undefined {
  const id = normalizeString(raw);
  return id === undefined ? undefined : cloudChatIdOf(id);
}

function normalizeString(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const normalized = raw.trim();
  return normalized.length > 0 ? normalized : undefined;
}

function normalizeMigrationSource(raw: unknown): "phase" | undefined {
  return raw === "phase" ? "phase" : undefined;
}
