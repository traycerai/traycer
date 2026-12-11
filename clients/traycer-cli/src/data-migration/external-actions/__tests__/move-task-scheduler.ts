import { readFile } from "node:fs/promises";
import type { RunResult } from "../../../service/process-runner";
import {
  buildScheduledTaskXml,
  setWindowsAccountSidResolverForTests,
  setWindowsDefinitionDepsForTests,
  setWindowsTaskHiddenProbeForTests,
  setWindowsTaskUserSidReaderForTests,
} from "../../../service/platforms/windows";
import { serviceLabelFor, windowsTaskName } from "../../../service/label";
import { config } from "../../../config";

export const CALLER_SID = "S-1-5-21-1111-2222-3333-1001";
export const OTHER_SID = "S-1-5-21-1111-2222-3333-1002";
export const CLI_IMAGE = "C:\\Program Files\\Traycer\\traycer.exe";
export const hostTaskName = windowsTaskName(
  serviceLabelFor(config.environment),
);

export const moveTaskName = (id: string): string => `\\Traycer\\Move-${id}`;

/** Task Scheduler as `schtasks` and the definition reader see it. */
export class FakeTaskScheduler {
  readonly tasks = new Map<string, string>();
  readonly commands: string[][] = [];
  /** The bytes each `/Create` handed over, before decoding. */
  readonly createdBytes: Buffer[] = [];
  refuse: "/Create" | "/Delete" | null = null;
  /** Task names whose definition read fails. */
  readonly unreadable = new Set<string>();
  /** Runs once a verb has taken effect. */
  onVerb: (verb: string, name: string) => void = () => undefined;

  readonly run = async (
    command: string,
    args: readonly string[],
  ): Promise<RunResult> => {
    if (command !== "schtasks") throw new Error(`unexpected ${command}`);
    const [verb = "", , name = ""] = args;
    this.commands.push(
      verb === "/Create" ? args.slice(0, 4) : Array.from(args),
    );
    if (verb === this.refuse) throw new Error(`${verb} refused`);
    if (verb === "/Create") {
      const bytes = await readFile(args[4] ?? "");
      this.createdBytes.push(bytes);
      this.tasks.set(name, bytes.toString("utf16le").replace(/^\uFEFF/u, ""));
    } else if (verb === "/Delete") {
      this.tasks.delete(name);
    } else {
      throw new Error(`unexpected schtasks ${verb}`);
    }
    this.onVerb(verb, name);
    return { stdout: "", stderr: "", exitCode: 0 };
  };

  install(): void {
    setWindowsTaskUserSidReaderForTests(() => CALLER_SID);
    setWindowsAccountSidResolverForTests(async () => null);
    setWindowsTaskHiddenProbeForTests(async () => false);
    setWindowsDefinitionDepsForTests({
      queryTaskXml: async (name) => {
        if (this.unreadable.has(name))
          return { kind: "failed", reason: "the read timed out" };
        const xml = this.tasks.get(name);
        return xml === undefined ? { kind: "absent" } : { kind: "xml", xml };
      },
      predictCli: () => Promise.reject(new Error("unexpected prediction")),
      resolveCli: () => Promise.reject(new Error("unexpected resolution")),
    });
  }

  uninstall(): void {
    setWindowsTaskUserSidReaderForTests(null);
    setWindowsAccountSidResolverForTests(null);
    setWindowsTaskHiddenProbeForTests(null);
    setWindowsDefinitionDepsForTests(null);
  }
}

/** The host's own registration, as the install writes it. */
export function hostTaskXml(
  windowsBootRunLevel: "LeastPrivilege" | "HighestAvailable" | null,
): string {
  return buildScheduledTaskXml(
    {
      label: serviceLabelFor(config.environment),
      cli: { command: CLI_IMAGE, args: [] },
      windowsBootRunLevel,
    },
    CALLER_SID,
    true,
  );
}
