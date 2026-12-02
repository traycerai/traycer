import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import { withCredentialsLock } from "@traycer/protocol/config/credentials-lock";
import {
  commitMutation,
  defaultSidecarState,
  readSidecar,
  type MutationKind,
  type WalTarget,
} from "@traycer/protocol/config/credentials-wal";

export async function commitFixtureCredentials(
  environment: string,
  op: MutationKind,
  target: WalTarget,
) {
  const credentialsPath = cliCredentialsPath(environment);
  const paths = {
    credentialsPath,
    metaPath: `${credentialsPath}.meta.json`,
  };
  const locked = await withCredentialsLock(
    {
      lockPath: `${credentialsPath}.lock`,
      reason: "host-token-epoch-test",
      waitMs: 1_000,
      pollIntervalMs: 25,
      signal: null,
    },
    async () => {
      const sidecar = await readSidecar(paths.metaPath);
      if (sidecar.kind === "malformed")
        throw new Error("the fixture sidecar was malformed");
      const currentState =
        sidecar.kind === "present" ? sidecar.state : defaultSidecarState(0);
      const outcome = await commitMutation({
        paths,
        op,
        target,
        currentState,
      });
      if (outcome.kind !== "committed") throw outcome.error;
      return outcome.state;
    },
  );
  if (!locked.acquired)
    throw new Error("the fixture credentials lock stayed busy");
  return locked.value;
}
