import { mock } from "bun:test";
import * as os from "node:os";
import { admitWindowsCliPublication } from "../../../src/upgrade/windows-cli-publication";
import {
  buildScheduledTaskXml,
  setWindowsDefinitionDepsForTests,
  setWindowsTaskHiddenProbeForTests,
  setWindowsTaskUserSidReaderForTests,
} from "../../../src/service/platforms/windows";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { serviceLabelFor } from "../../../src/service/label";
import {
  proofLauncher,
  writeProofCliEvidence,
  proofStagedCliVersion,
  writeAndCheckProofInstall,
} from "./first-start-fixture";
import { buildProgram } from "../../../src/index";
import commands from "../commands.cjs";

for (const [argv, path] of [
  [commands.serviceStart, ["host", "service", "start"]],
  [commands.restart, ["host", "restart"]],
  [
    [...commands.supervisor, "host", "capabilities", "--has", "service-label"],
    ["host", "capabilities"],
  ],
  [
    [
      ...commands.supervisor,
      "host",
      "adoption-nonce",
      "--service-label",
      "ai.traycer.host.dev",
    ],
    ["host", "adoption-nonce"],
  ],
  [
    [
      ...commands.supervisor,
      "host",
      "start",
      "--service-label",
      "ai.traycer.host.dev",
      "--adoption-nonce",
      "c3349888-373c-47cd-ab5a-0b415dc54dbd",
    ],
    ["host", "start"],
  ],
] as const) {
  const program = buildProgram().exitOverride();
  let leaf = program;
  for (const name of path) {
    const next = leaf.commands.find((command) => command.name() === name);
    if (next === undefined) throw new Error(`Missing CLI command: ${name}`);
    leaf = next;
  }
  let parsed = false;
  leaf.action(() => {
    parsed = true;
  });
  await program.parseAsync(argv, { from: "user" });
  if (!parsed)
    throw new Error(`The proof CLI arguments did not parse: ${path.join(" ")}`);
}
console.log("Proof CLI commands parse");

const fixtureHome = process.argv[2];
if (fixtureHome === undefined)
  throw new Error("The proof preflight requires a disposable home");
const fixture = await mkdtemp(join(fixtureHome, "first-start-"));
try {
  const executablePath = join(fixture, "traycer-host.exe");
  await writeFile(executablePath, "disposable fixture bytes");
  await writeAndCheckProofInstall(executablePath);
  proofLauncher({
    cli: { command: join(fixture, "traycer.exe"), args: commands.supervisor },
    label: serviceLabelFor("dev"),
    fixtureVariables: [["HOME", fixture]],
    supervisorStderr: join(fixture, "supervisor-$&.stderr"),
    powerShellPath:
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    holdFirstSupervisorExit: false,
  });
  console.log(
    "Proof install record round-trips and launcher matches production bytes outside fixture instrumentation",
  );
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  if (originalPlatform === undefined)
    throw new Error("The platform descriptor is missing");
  const cli = {
    command: join(fixture, "traycer.exe"),
    args: commands.supervisor,
  };
  const label = serviceLabelFor("dev");
  const sid = "S-1-5-21-100-200-300-1001";
  const builtCli = process.argv[3];
  if (builtCli === undefined) {
    const header = Buffer.alloc(68);
    header.write("MZ", 0, "ascii");
    header.writeUInt32LE(64, 0x3c);
    header.write("PE\0\0", 64, "binary");
    const bootMarker = await readFile(
      new URL("../../windows-boot-task-capability.txt", import.meta.url),
    );
    await writeFile(cli.command, Buffer.concat([header, bootMarker]));
  } else {
    await copyFile(builtCli, cli.command);
  }
  const sha256 = await writeProofCliEvidence(cli.command, fixtureHome);
  const originalOs = { ...os };
  mock.module("node:os", () => ({ ...originalOs, platform: () => "win32" }));
  Object.defineProperty(process, "platform", { value: "win32" });
  setWindowsTaskUserSidReaderForTests(() => sid);
  setWindowsTaskHiddenProbeForTests(async () => false);
  try {
    for (const windowsBootRunLevel of [null, "HighestAvailable"] as const) {
      const xml = buildScheduledTaskXml(
        { label, cli, windowsBootRunLevel },
        sid,
        true,
      );
      setWindowsDefinitionDepsForTests({
        queryTaskXml: async () => ({ kind: "xml", xml }),
        predictCli: async () => cli,
        resolveCli: async () => cli,
      });
      const admitted = await admitWindowsCliPublication({
        label,
        stagedBinaryPath: cli.command,
        currentBinaryPath: null,
        candidate: {
          kind: "pending",
          version: proofStagedCliVersion,
          evidence: "signed-feed-v1",
        },
      });
      if (admitted.kind !== "admitted" || admitted.sha256 !== sha256)
        throw new Error(
          "The production restart gate did not verify the staged CLI",
        );
    }
    console.log(
      "Proof pending CLI passes the production signed-publication gate for Logon and Boot",
    );
  } finally {
    Object.defineProperty(process, "platform", originalPlatform);
    mock.module("node:os", () => originalOs);
    setWindowsDefinitionDepsForTests(null);
    setWindowsTaskHiddenProbeForTests(null);
    setWindowsTaskUserSidReaderForTests(null);
  }
} finally {
  await rm(fixture, { recursive: true, force: true });
}
