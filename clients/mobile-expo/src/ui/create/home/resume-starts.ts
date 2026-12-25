import { returnedSandboxMessageLine } from "@/lib/sandboxes/sandbox-strings";
import { sameJsonContent } from "@/stores/home/landing-draft-content";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import type { ComputerClient } from "../../../client";
import { readNewSandbox } from "../computers/new-sandbox";
import { rebuildMessage, RESUME_MS } from "../sandbox/rebuild";
import { startSandbox, useSandboxStarts } from "./sandbox-starts";
import { waitingSends, type WaitingSend } from "./waiting";

/** Goes on with the new tasks whose sandbox was starting when the app closed. */
export function resumeStarts(computer: ComputerClient) {
  const userId = computer.remote?.userId;
  for (const [draftId, row] of waitingSends.entries())
    if (
      row.userId === userId &&
      useSandboxStarts.getState().running[draftId] === undefined
    )
      void resume(computer, draftId, row);
}

async function resume(
  computer: ComputerClient,
  draftId: string,
  row: WaitingSend,
) {
  const { typed, settings, name, pressedAt } = row;
  const unchanged = () => {
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((item) => item.id === draftId);
    return draft !== undefined && sameJsonContent(draft.content, typed);
  };
  const late = Date.now() - pressedAt >= RESUME_MS;
  const content =
    late || !unchanged()
      ? null
      : await rebuildMessage(typed, computer.remote).catch(() => null);
  if (waitingSends.get(draftId) !== row) return;
  waitingSends.drop(draftId);
  if (!unchanged()) return;
  // The start page may have moved the draft onto its new sandbox already.
  const hostId =
    (readNewSandbox(draftId)?.requestId ?? null) === null ? row.hostId : null;
  if (
    content === null ||
    (hostId === null && readNewSandbox(draftId) === null)
  ) {
    useSandboxStarts.setState(({ stopped }) => ({
      stopped: { ...stopped, [draftId]: returnedSandboxMessageLine(true) },
    }));
    return;
  }
  await startSandbox({
    computer,
    draftId,
    hostId,
    name,
    message: { content, typed, settings, source: "enter" },
  });
}
