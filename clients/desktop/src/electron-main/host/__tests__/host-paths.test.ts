import { describe, expect, it } from "vitest";
import { homedir } from "node:os"; // home-use homedir read expected host directory
import { join } from "node:path";
import {
  getHostFsLayout,
  labelForEnvironment,
  smAppServiceAgentLabelId,
} from "../host-paths";
import {
  serviceLabelFor,
  smAppServiceAgentLabelId as cliSmAppServiceAgentLabelId,
} from "../../../../../traycer-cli/src/service/label";
import { withDevDesktopSlot } from "@traycer-clients/shared/test-fixtures/dev-desktop-slot";

/**
 * Pin the cross-workspace contract: the desktop runner MUST look for the
 * host PID metadata at the environment-scoped path that the CLI supervisor
 * and the host runtime agree on. Prod = `~/.traycer/host/pid.json`;
 * dev = `~/.traycer/host/dev/pid.json`. Changing these without also
 * updating the host (the external Traycer Host) helper
 * `getDefaultHostPidMetadataPath` AND the CLI's
 * `clients/traycer-cli/src/store/paths.ts` breaks local host
 * discovery.
 */
describe("getHostFsLayout", () => {
  it("resolves the prod ~/.traycer/host/pid.json metadata path", () => {
    const layout = getHostFsLayout("production");
    expect(layout.environment).toBe("production");
    expect(layout.rootDir).toBe(join(homedir(), ".traycer", "host")); // home-use homedir read expected host directory
    expect(layout.pidMetadataFile).toBe(
      join(homedir(), ".traycer", "host", "pid.json"), // home-use homedir read expected PID file
    );
    expect(layout.logFile).toBe(
      join(homedir(), ".traycer", "host", "host.log"), // home-use homedir read expected log path
    );
  });

  it("resolves the prod path when environment='production' is passed explicitly", () => {
    const layout = getHostFsLayout("production");
    expect(layout.environment).toBe("production");
    expect(layout.rootDir).toBe(join(homedir(), ".traycer", "host")); // home-use homedir read expected host directory
    expect(layout.pidMetadataFile).toBe(
      join(homedir(), ".traycer", "host", "pid.json"), // home-use homedir read expected PID file
    );
    expect(layout.logFile).toBe(
      join(homedir(), ".traycer", "host", "host.log"), // home-use homedir read expected log path
    );
  });

  // Ticket 03 / plan D3: hand-mirrors `traycer-host/src/paths.ts`'s
  // `browserTraceLogPath`/`browserTelemetryLogPath` - same filenames, beside
  // `host.log` in the same slot-resolved `rootDir`, plus the `.1` rotation
  // siblings the shared writer (plan D2) renames the live file to.
  it("resolves the browser telemetry/trace files (+ .1 rotation siblings) beside host.log", () => {
    const layout = getHostFsLayout("production");
    const root = join(homedir(), ".traycer", "host"); // home-use homedir read expected host directory
    expect(layout.browserTelemetryFile).toBe(
      join(root, "browser-telemetry.jsonl"),
    );
    expect(layout.browserTelemetryRotatedFile).toBe(
      join(root, "browser-telemetry.jsonl.1"),
    );
    expect(layout.browserTraceFile).toBe(join(root, "browser-trace.jsonl"));
    expect(layout.browserTraceRotatedFile).toBe(
      join(root, "browser-trace.jsonl.1"),
    );
  });

  it("nests the dev environment one level deeper under ~/.traycer/host/dev/", () => {
    const layout = getHostFsLayout("dev");
    expect(layout.environment).toBe("dev");
    expect(layout.rootDir).toBe(join(homedir(), ".traycer", "host", "dev")); // home-use homedir read expected host directory
    expect(layout.pidMetadataFile).toBe(
      join(homedir(), ".traycer", "host", "dev", "pid.json"), // home-use homedir read expected PID file
    );
    expect(layout.logFile).toBe(
      join(homedir(), ".traycer", "host", "dev", "host.log"), // home-use homedir read expected log path
    );
  });

  // Channel-aware install record paths (Ticket 29cf341f). The host-
  // management IPC reads the install record from `installRecordFile`;
  // dev Desktop must point at `~/.traycer/host/dev/install/install.json`
  // so a `make dev-desktop` session never reads the production install
  // record (and never mutates prod via host-install/uninstall).
  it("exposes the prod install dir + install record at ~/.traycer/host/install/install.json", () => {
    const layout = getHostFsLayout("production");
    expect(layout.installDir).toBe(
      join(homedir(), ".traycer", "host", "install"), // home-use homedir read expected install directory
    );
    expect(layout.installRecordFile).toBe(
      join(homedir(), ".traycer", "host", "install", "install.json"), // home-use homedir read expected install record
    );
  });

  it("exposes the dev install dir + install record at ~/.traycer/host/dev/install/install.json", () => {
    const layout = getHostFsLayout("dev");
    expect(layout.installDir).toBe(
      join(homedir(), ".traycer", "host", "dev", "install"), // home-use homedir read expected install directory
    );
    expect(layout.installRecordFile).toBe(
      join(homedir(), ".traycer", "host", "dev", "install", "install.json"), // home-use homedir read expected install record
    );
  });

  it("uses a per-run dev host root when DEV_DESKTOP_SLOT is set", () => {
    withDevDesktopSlot("Worktree Slot", () => {
      const layout = getHostFsLayout("dev");
      const root = join(
        homedir(), // home-use homedir read expected dev slot
        ".traycer",
        "host",
        "dev-runs",
        "worktree-slot",
      );
      expect(layout.environment).toBe("dev");
      expect(layout.rootDir).toBe(root);
      expect(layout.pidMetadataFile).toBe(join(root, "pid.json"));
      expect(layout.logFile).toBe(join(root, "host.log"));
      expect(layout.installRecordFile).toBe(
        join(root, "install", "install.json"),
      );
    });
  });
});

/**
 * The service label namespaces the host's LaunchAgent / SMAppService
 * registration per slot. It MUST agree with the in-bundle plist the installer
 * ships (`scripts/desktop-install-cloud.js` `hostAgentLabel`) and the CLI's
 * `serviceLabelFor`: production keeps the bare `ai.traycer.host`; every other
 * slot nests under its own name. A dev-only fallback that mapped internal
 * `staging` builds onto `ai.traycer.host.dev` broke staging host bring-up.
 */
describe("labelForEnvironment", () => {
  it("keeps the bare ai.traycer.host id for production", () => {
    const label = labelForEnvironment("production");
    expect(label.id).toBe("ai.traycer.host");
    expect(label.appSupportDirName).toBe("Traycer");
  });

  it("nests the dev slot under ai.traycer.host.dev", () => {
    const label = labelForEnvironment("dev");
    expect(label.id).toBe("ai.traycer.host.dev");
    expect(label.appSupportDirName).toBe("Traycer-Dev");
  });

  it("uses a per-run dev service label when DEV_DESKTOP_SLOT is set", () => {
    withDevDesktopSlot("Worktree Slot", () => {
      const label = labelForEnvironment("dev");
      expect(label.id).toBe("ai.traycer.host.dev.worktree-slot");
      expect(label.displayName).toBe("Traycer Host (Dev worktree-slot)");
      expect(label.appSupportDirName).toBe("Traycer-Dev-worktree-slot");
    });
  });

  it("gives the internal staging slot its OWN ai.traycer.host.staging id (never the dev slot's)", () => {
    const label = labelForEnvironment("staging");
    expect(label.id).toBe("ai.traycer.host.staging");
    expect(label.displayName).toBe("Traycer Host (Staging)");
    expect(label.appSupportDirName).toBe("Traycer-Staging");
  });
});

/**
 * The desktop and the CLI each derive the SMAppService agent label
 * (`<cli-label>.agent`) with their own copy of the rule - separate bundles,
 * so neither can import the other at runtime. Unlike the injector/installer
 * copies (pinned by packaging tests against real bundles), this pair had no
 * parity guard, and its drift would be the quietest failure: the CLI would
 * silently probe a label nobody registers, so `service install` stops
 * refusing on Desktop machines and status/uninstall stop seeing the agent.
 * This test imports the REAL CLI derivation across the workspace boundary
 * and pins the two rules - and the underlying label ids - together.
 */
describe("smAppServiceAgentLabelId", () => {
  it("derives `<cli-label>.agent`", () => {
    expect(smAppServiceAgentLabelId("ai.traycer.host")).toBe(
      "ai.traycer.host.agent",
    );
    expect(smAppServiceAgentLabelId("ai.traycer.host.staging")).toBe(
      "ai.traycer.host.staging.agent",
    );
  });

  it("stays in lockstep with the CLI's derivation for every environment", () => {
    for (const environment of ["production", "staging", "dev"]) {
      expect(
        smAppServiceAgentLabelId(labelForEnvironment(environment).id),
      ).toBe(cliSmAppServiceAgentLabelId(serviceLabelFor(environment)));
    }
  });
});
