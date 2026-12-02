import type {
  LegacyImportAnswer,
  LegacyImportRequest,
} from "@traycer-clients/shared/legacy-import";
import { isRecord } from "@/lib/editor/prosemirror-json";

/** The main process's one-time import of what an earlier build kept in Chromium. */
export interface LegacyImportBridge {
  importLegacy(request: LegacyImportRequest): Promise<LegacyImportAnswer>;
}

/** The desktop main process's import, or `null` on the web and the phone. */
export function desktopLegacyImport(): LegacyImportBridge | null {
  const runnerHost: unknown = Reflect.get(globalThis, "runnerHost");
  if (!isRecord(runnerHost)) return null;
  const desktopState: unknown = runnerHost.desktopState;
  if (!isRecord(desktopState)) return null;
  const importLegacy = desktopState.importLegacy;
  if (typeof importLegacy !== "function") return null;
  return {
    importLegacy: async (request) => {
      const answer: unknown = await Reflect.apply(importLegacy, desktopState, [
        request,
      ]);
      if (isRecord(answer) && answer.kind === "done") return { kind: "done" };
      if (isRecord(answer) && answer.kind === "unsettled")
        return { kind: "unsettled" };
      if (
        isRecord(answer) &&
        answer.kind === "kept" &&
        typeof answer.revision === "number"
      )
        return { kind: "kept", revision: answer.revision };
      throw new Error("the legacy import answered nothing it can say");
    },
  };
}
