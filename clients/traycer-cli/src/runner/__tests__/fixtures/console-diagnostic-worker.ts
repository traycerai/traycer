import { runCommand } from "../../runner";

// Log through console like the shared clients. The runner owns exit.
await runCommand(
  async (ctx) => {
    ctx.progress({
      stage: "probe",
      message: "probing",
      percent: null,
      bytes: null,
      totalBytes: null,
      workUnits: null,
    });
    console.log("[lib] log diagnostic");
    console.info("[lib] info diagnostic");
    console.debug("[lib] debug diagnostic");
    return { data: { ok: true }, human: "done", exitCode: 0 };
  },
  {
    json: process.env.WORKER_JSON === "1",
    quiet: false,
    noProgress: false,
    noBootstrap: true,
  },
);
