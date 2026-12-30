import type { DirectoryGet } from "@traycer-clients/shared/host-client/directory-get-timing";
import type { WebContents } from "electron";
import { RunnerHostEvent } from "../../ipc-contracts/ipc-channels";

let sequence = 0;

/** Called after dispatch, before awaiting the HTTP answer. Never report a
 * verification join, push or auth rejection as a new read. */
export function noteDirectoryGet(
  sender: WebContents,
  path: DirectoryGet["path"],
  start: number,
  request: Promise<unknown>,
): void {
  const read = { sequence: ++sequence, path, start };
  const publish = (event: DirectoryGet) => {
    try {
      if (!sender.isDestroyed())
        sender.send(RunnerHostEvent.directoryGetTiming, event);
    } catch {
      // A closing window cannot take a timing sample.
    }
  };
  publish(read);
  const finish = () => publish({ ...read, end: Date.now() });
  void request.then(finish, finish);
}
