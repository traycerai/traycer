import { app, dialog } from "electron";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import type { LinuxPackageType } from "./linux-update-guidance";

export function hasNoNewPrivileges(): boolean {
  try {
    return /^NoNewPrivs:\s*1$/m.test(readFileSync("/proc/self/status", "utf8"));
  } catch {
    // Without procfs, keep the usual install path and its manual fallback.
    return false;
  }
}

// The user manager starts an ordinary user service. Only polkit may authorize
// the package operation. Keep the file a literal argument, even with a '$' in
// the cache path, and never pass a command string to a shell.
const userService = [
  "--user",
  "--quiet",
  "--collect",
  "--service-type=exec",
  "--expand-environment=no",
];

export function installLinuxPackage(
  packageType: LinuxPackageType,
  file: string,
  restricted: boolean,
): void {
  // Have RPM enforce trust and integrity during the privileged transaction.
  // A separate check followed by an ordinary install could install a different
  // file if the updater cache changed between verification and installation.
  const install = [
    "--disable-internal-agent",
    ...(packageType === "deb"
      ? ["/usr/bin/dpkg", "-i"]
      : existsSync("/usr/bin/dnf")
        ? ["/usr/bin/dnf", "--setopt=localpkg_gpgcheck=1", "-y", "install"]
        : ["/usr/bin/rpm", "--define", "_pkgverify_level all", "-U"]),
    file,
  ];
  if (!restricted) {
    execFileSync("/usr/bin/pkexec", install, { stdio: "ignore" });
    return;
  }
  // Wait for the package manager's exit, not just service creation. A
  // cancelled prompt must never trigger a dependency repair or a second try.
  execFileSync(
    "/usr/bin/systemd-run",
    [...userService, "--wait", "--", "/usr/bin/pkexec", ...install],
    { stdio: "ignore" },
  );
}

export function reopenAfterLinuxUpdate(restricted: boolean): void {
  const args = process.argv.slice(1);
  // The first before-quit can be prevented while windows and the host drain.
  // Starting the replacement then would just activate the outgoing instance.
  app.once("quit", () => {
    app.releaseSingleInstanceLock();
    try {
      if (restricted) {
        // A detached child would still inherit the previous version's flag.
        // Keep the unit alive across subsequent detached restarts too.
        execFileSync(
          "/usr/bin/systemd-run",
          [
            ...userService,
            "--property=ExitType=cgroup",
            "--same-dir",
            // Match the launching session, including absent overrides. A stale
            // manager value could otherwise pick a different Electron profile.
            ...[
              "DISPLAY",
              "WAYLAND_DISPLAY",
              "XAUTHORITY",
              "HOME",
              "XDG_CONFIG_HOME",
              "XDG_CACHE_HOME",
              "XDG_DATA_HOME",
              "XDG_STATE_HOME",
            ].map((key) =>
              process.env[key] === undefined
                ? `--property=UnsetEnvironment=${key}`
                : `--setenv=${key}`,
            ),
            "--",
            process.execPath,
            ...args,
          ],
          { stdio: "ignore" },
        );
        return;
      }
      const child = spawn(process.execPath, args, {
        detached: true,
        stdio: "ignore",
      });
      child.once("error", showReopenMessage);
      child.unref();
    } catch {
      showReopenMessage();
    }
  });
}

function showReopenMessage(): void {
  dialog.showErrorBox(
    "Traycer updated",
    "Open Traycer again to use the new version.",
  );
}
