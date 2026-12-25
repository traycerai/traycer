import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { promptWithFileContent } from "@/lib/composer/file-attachments";
import type { ComputerClient, Thread } from "../../../../client";
import { callFrom } from "../../../../live/directory/rpc";
import {
  type OpenSetupDraft,
  setupFixLog,
} from "../../../settings/machine/sandboxes/setup/agent";
import type { SetupStore } from "../../../settings/machine/sandboxes/setup/store";
import { localFile } from "../../composer/local-files";
import { FILE_PUT_FLOOR } from "../../composer/uploads";

const prompt =
  "This setup's image did not build. Its log is attached. Fix the setup and propose it again.";

/**
 * Sends the bot a failed build's log and asks for a new proposal. Rejects when
 * the message did not go.
 */
export async function askToFixBuild(
  store: SetupStore,
  build: SandboxSetupBuild,
  { remote }: ComputerClient,
  thread: Thread,
): Promise<void> {
  if (remote === null) throw new Error("Reconnect to this computer.");
  const { attrs } = await setupFixLog(store, build);
  await callFrom(
    remote,
    FILE_PUT_FLOOR.method,
    FILE_PUT_FLOOR.version,
    {
      kind: "file",
      sha256: attrs.hash,
      bytesBase64: await localFile(attrs.hash).base64(),
      fileName: attrs.fileName,
      mediaType: attrs.mediaType,
    },
    null,
  );
  const refusal = await thread.sendContent(
    promptWithFileContent(prompt, attrs),
  );
  if (refusal !== null) throw new Error(refusal.reason);
}

/** The same in a new task, where the bot's own sandbox is gone. */
export async function askInNewTask(
  store: SetupStore,
  build: SandboxSetupBuild,
  open: OpenSetupDraft,
): Promise<void> {
  open(prompt, null, await setupFixLog(store, build));
}
