import { withStagedTeamToken } from "../../../host/team-install-token";
import { runCommand } from "../../runner";

// Worker for `cancelled-staged-run.test.ts`. A staged team install that is
// still awaiting between the stage and the commit, run through the REAL
// `runCommand` and `withStagedTeamToken`. HOME / USERPROFILE come from the
// parent, which owns the directory the stage is written under.
const TOKEN = "tkn_AbC123._~+/=-xyz";

await runCommand(
  async () => {
    await withStagedTeamToken(
      "production",
      TOKEN,
      "env_team-target",
      async () => {
        // A never-settling promise does not keep the event loop alive.
        setInterval(() => undefined, 60_000);
        process.stderr.write("staged\n");
        await new Promise<never>(() => undefined);
        return { exitCode: 0 };
      },
    );
    return { data: { ok: true }, human: null, exitCode: 0 };
  },
  {
    json: true,
    quiet: false,
    noProgress: true,
    noBootstrap: true,
  },
);
