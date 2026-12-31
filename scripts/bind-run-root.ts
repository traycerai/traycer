import { inject } from "vitest";
import { RUN_ROOT_KEY } from "./run-root-key";

const worker: unknown = Reflect.get(globalThis, "__vitest_worker__");
if (worker && typeof worker === "object") {
  Object.defineProperty(worker, Symbol.for("traycer.vitest.runRoot"), {
    value: inject(RUN_ROOT_KEY),
    configurable: true,
  });
}
