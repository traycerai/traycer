import { onTestFinished } from "vitest";
import {
  setWindowsDefinitionDepsForTests,
  setWindowsTaskHiddenProbeForTests,
  setWindowsTaskUserSidReaderForTests,
} from "../../service/platforms/windows";

// Only the readable definition proves a different principal. A failed
// definition query and a denied file open reveal no account identity.
export function simulateWindowsTask(
  visibility: "readable" | "hidden" | "failed",
): void {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  if (platform === undefined) throw new Error("missing platform descriptor");
  onTestFinished(() => {
    Object.defineProperty(process, "platform", platform);
    setWindowsTaskHiddenProbeForTests(null);
    setWindowsDefinitionDepsForTests(null);
    setWindowsTaskUserSidReaderForTests(null);
  });
  Object.defineProperty(process, "platform", { value: "win32" });
  setWindowsTaskUserSidReaderForTests(() => "S-1-5-21-1000-2000-3000-1002");
  setWindowsTaskHiddenProbeForTests(async () => visibility === "hidden");
  setWindowsDefinitionDepsForTests({
    queryTaskXml: async () =>
      visibility !== "readable"
        ? { kind: "failed", reason: "definition query failed" }
        : {
            kind: "xml",
            xml: "<Task><Principals><Principal><UserId>S-1-5-21-1000-2000-3000-1001</UserId></Principal></Principals></Task>",
          },
    predictCli: async () => {
      throw new Error("unexpected CLI prediction");
    },
    resolveCli: async () => {
      throw new Error("unexpected CLI resolution");
    },
  });
}
