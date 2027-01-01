import { createVitest } from "vitest/node";
import { join } from "node:path";

const [pool, isolation, mode, scratch] = process.argv.slice(2);
const runner = await createVitest("test", {
  root: import.meta.dirname,
  config: mode !== "caller" ? join(import.meta.dirname, "project.mjs") : false,
  pool,
  isolate: isolation === "isolated",
  maxWorkers: 1,
  watch: false,
  include: [mode + ".probe.mjs"],
  provide: { scratch },
  fsModuleCachePath: join(scratch, "cache"),
});
try {
  await runner.start();
} finally {
  await runner.close();
}
