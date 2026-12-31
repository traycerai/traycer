"use strict";

// Smoke test for the production CLI SEA artifact. Verifies that:
//
//   1. `dist-sea/traycer[.exe]` exists (`build:sea` ran first).
//   2. The binary executes with `PATH=""` so neither user-installed
//      `node` nor `bun` can be picked up - proving the SEA blob carries
//      its own Node runtime end-to-end.
//   3. The expected commander surface is reachable (`traycer --version`
//      returns a non-empty version string).
//   4. `node:sqlite` works INSIDE the SEA: the binary reads a fixture
//      chat-store stamp through `traycer host store-formats --json`.
//   5. `host start`, as a service definition starts it, runs the supervisor's
//      own parts, reports the version `--version` does, and still holds no more
//      program text than its budget once it watches a host.
//
// `PATH=""` is the best-effort local approximation of "machine with no
// Node/Bun installed". On Windows PATH always includes the system32
// directory regardless, so we settle for clearing user PATH entries
// rather than emptying it entirely.
//
// Why (4) is here and not in the vitest suites. The store-format floor - the
// gate that refuses a host downgrade over chat stores it cannot read - reads
// those stamps through Node's BUILT-IN `node:sqlite`, chosen precisely so the
// CLI ships no native addon (`scripts/build-cli-sea.cjs`). "Built-in" is a
// property of the Node runtime the SEA embeds, and the suites run under bun
// and a developer's node, neither of which is that runtime. Node also still
// labels the module "active development", so an embedded-runtime bump can
// move it without any source change here. This script runs on EVERY release
// platform (`release-cli.yml`, `macos-15-intel` included), which makes it the
// only check positioned to catch that before the binary ships - and the
// failure it catches is silent by construction: every survey error maps to
// `indeterminate`, so a broken engine would present as a floor that refuses
// every downgrade rather than as a crash.

const { spawn, spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
const { MAX_START_BYTES } = require("./cli-sea-parts.cjs");

/** How long a supervisor watches its host before its program text is read. */
const SUPERVISOR_WATCH_MS = 10_000;

// Must match `chat-store-survey.ts` (`chat_db_meta` / `schema_version`, and
// the `epic-state/<epicId>/chat/chat.db` layout) and the host's own schema
// writer. A drift here shows up as this smoke reporting no epics, so the
// assertion below insists the epic is PRESENT, never merely that the command
// exited 0.
const FIXTURE_EPIC_ID = "smoke-epic-0000-0000-0000-000000000000";
const FIXTURE_CHAT_DB_FORMAT = 9;

const workspaceRoot = path.resolve(__dirname, "..");
const binaryName = process.platform === "win32" ? "traycer.exe" : "traycer";
const binaryPath = path.join(workspaceRoot, "dist-sea", binaryName);

function fail(msg) {
  console.error(`[cli smoke] FAIL: ${msg}`);
  process.exit(1);
}

function buildCleanPath() {
  if (process.platform === "win32") {
    // Keep just system32; everything else (node/bun installers, scoop,
    // chocolatey) lives in user-controlled PATH segments.
    const sysRoot = process.env.SystemRoot || "C:\\Windows";
    return `${sysRoot}\\System32`;
  }
  // POSIX: empty PATH makes `node`/`bun` fall through to nothing; the
  // SEA binary uses its embedded Node and shouldn't shell out to either.
  return "";
}

async function main() {
  if (!fs.existsSync(binaryPath)) {
    fail(
      `${binaryPath} not found. Run \`bun run --filter @traycer-clients/traycer-cli build:sea\` first.`,
    );
  }
  if (process.platform === "win32") {
    const marker = fs.readFileSync(
      path.join(__dirname, "windows-boot-task-capability.txt"),
    );
    const binary = fs.readFileSync(binaryPath);
    const offset = binary.indexOf(marker);
    if (offset === -1 || offset !== binary.lastIndexOf(marker)) {
      fail(
        "The Windows CLI payload must contain exactly one boot registration capability marker.",
      );
    }
  }

  const cleanEnv = { ...process.env, PATH: buildCleanPath() };
  // Some shells (esp. zsh on macOS) inherit PATH via a `path` env var
  // when launching child processes; strip those casing variants too.
  delete cleanEnv.NODE;
  delete cleanEnv.BUN_INSTALL;

  const result = runVersionProbe(cleanEnv);
  if (result.error) {
    fail(
      `Failed to spawn ${binaryPath}: ${result.error.message || result.error}`,
    );
  }
  if (result.status !== 0) {
    fail(
      `\`traycer --version\` exited with status=${result.status}, stderr=${result.stderr}`,
    );
  }
  const out = (result.stdout || "").trim();
  if (out.length === 0) {
    fail("`traycer --version` produced no stdout");
  }
  // Regression guard for ticket:e86b8372-…/284b9132-… - the pre-fix
  // entrypoint advertised a hardcoded `0.0.0` regardless of what
  // `TRAYCER_CLI_VERSION` injected. The local-fallback sentinel is
  // `0.0.0-local`, so we only refuse the bare `0.0.0` shape here.
  if (out === "0.0.0") {
    fail(
      `\`traycer --version\` reported the pre-fix placeholder '0.0.0'; the SEA build is not consuming TRAYCER_CLI_VERSION`,
    );
  }
  // When the build environment injected an expected version, assert
  // the SEA reports it exactly. CI release workflows always set this;
  // local builds skip the check.
  const expected = process.env.TRAYCER_CLI_VERSION_EXPECT;
  if (typeof expected === "string" && expected.length > 0 && out !== expected) {
    fail(
      `\`traycer --version\` reported '${out}' but the test harness expected '${expected}' (TRAYCER_CLI_VERSION_EXPECT)`,
    );
  }
  if (typeof expected === "string" && expected.length > 0) {
    const hostileEnv = {
      ...cleanEnv,
      TRAYCER_CLI_VERSION: "0.0.0-local",
    };
    const hostileResult = runVersionProbe(hostileEnv);
    if (hostileResult.status !== 0) {
      fail(
        `hostile-env \`traycer --version\` exited with status=${hostileResult.status}, stderr=${hostileResult.stderr}`,
      );
    }
    const hostileOut = (hostileResult.stdout || "").trim();
    if (hostileOut !== expected) {
      fail(
        `hostile-env \`traycer --version\` reported '${hostileOut}' but expected baked version '${expected}'`,
      );
    }
  }

  let chatDbFormat;
  let supervisorBytes;
  try {
    chatDbFormat = probeChatStoreFormats(cleanEnv);
    supervisorBytes = await probeSupervisor(cleanEnv, out);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }

  console.log(
    `[cli smoke] OK platform=${process.platform} arch=${process.arch} version="${out}" chatDbFormat=${chatDbFormat} supervisorText=${supervisorBytes} path-isolation=${JSON.stringify(cleanEnv.PATH)}`,
  );
}

function runVersionProbe(env) {
  return spawnSync(binaryPath, ["--version"], {
    env,
    encoding: "utf8",
  });
}

// Point the binary at a throwaway home and make it read a real SQLite file.
//
// The home is redirected rather than passed as a flag because `store/paths.ts`
// roots everything at `os.homedir()`, which Node resolves from `$HOME` on
// POSIX and `%USERPROFILE%` on Windows. That keeps the smoke off the running
// user's `~/.traycer` - it must never survey, or be confused by, a real
// installation - without adding a test-only flag to the shipped surface.
function probeChatStoreFormats(baseEnv) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "traycer-cli-smoke-"));
  try {
    const env = { ...baseEnv, HOME: home, USERPROFILE: home };
    // Pass 1 on an EMPTY home, for the data root the binary itself resolves.
    // Never a path this script composes: the root is environment-dependent
    // (`store/paths.ts` nests non-production environments), so a hardcoded
    // `.traycer/host` would silently survey an empty directory and report a
    // pass with no epics - the shape of a green run that proved nothing.
    const discovered = runStoreFormats(env, "on an empty home");
    const hostHome = discovered.data.hostHome;
    if (typeof hostHome !== "string" || hostHome.length === 0) {
      throw new Error(
        `\`host store-formats --json\` reported no hostHome; data=${JSON.stringify(discovered.data)}`,
      );
    }
    if ((discovered.data.epics || []).length > 0) {
      throw new Error(
        `the smoke's throwaway home is not empty - it may be surveying a real installation at ${hostHome}`,
      );
    }

    writeFixtureChatDb(hostHome);
    const event = runStoreFormats(env, "over the fixture store");
    const failures = event.data.failures || [];
    if (failures.length > 0) {
      // The load-bearing assertion. `node:sqlite` missing, unloadable, or
      // unable to open the file all land HERE as a failure entry rather than
      // as a non-zero exit, so a smoke that only checked the exit code would
      // pass on exactly the breakage this exists to catch.
      throw new Error(
        `\`host store-formats --json\` could not read the fixture store: ${JSON.stringify(failures)}`,
      );
    }
    const epic = (event.data.epics || []).find(
      (row) => row.epicId === FIXTURE_EPIC_ID,
    );
    if (epic === undefined) {
      throw new Error(
        `\`host store-formats --json\` did not report the fixture epic; data=${JSON.stringify(event.data)}`,
      );
    }
    if (epic.chatDbFormat !== FIXTURE_CHAT_DB_FORMAT) {
      throw new Error(
        `fixture epic reported chatDbFormat=${epic.chatDbFormat}, expected ${FIXTURE_CHAT_DB_FORMAT}`,
      );
    }
    if (process.platform === "win32") {
      probeWindowsBytesOnlyInstall(env, home, hostHome);
    }
    return epic.chatDbFormat;
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

// The supervisor keeps every program text it has loaded for as long as the host
// runs, so this asks the running process itself which ones it holds. A late
// import that every start takes, or a start that runs the whole CLI after all,
// shows only here. So does a supervisor without the version baked into the
// executable: it takes the shell's, and publishes that one.
async function probeSupervisor(baseEnv, version) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "traycer-cli-smoke-"));
  const env = {
    ...baseEnv,
    HOME: home,
    USERPROFILE: home,
    TRAYCER_CLI_VERSION: "0.0.0-ambient",
    // The stand-in host can end at once, which the supervisor reports as a
    // crash. As in a sandbox, the report stays in the throwaway home.
    TRAYCER_SANDBOX: "1",
  };
  const { hostHome } = runStoreFormats(env, "on an empty home").data;
  installStandInHost(hostHome);
  const supervisor = spawn(
    binaryPath,
    [
      "host",
      "start",
      "--service-label",
      "ai.traycer.host.smoke",
      "--find-adoption-nonce",
    ],
    {
      env: { ...env, NODE_OPTIONS: "--inspect=127.0.0.1:0" },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  const ended = new Promise((resolve) => supervisor.once("exit", resolve));
  try {
    const inspector = await Promise.race([
      inspectorUrl(supervisor.stderr),
      ended.then((code) => {
        throw new Error(`\`host start\` ended with status=${code}`);
      }),
    ]);
    await sleep(SUPERVISOR_WATCH_MS);
    const parts = (await loadedScripts(inspector)).filter((script) =>
      script.url.includes("/traycer/"),
    );
    const names = parts.map((script) => path.posix.basename(script.url));
    if (!names.includes("host-start-entry.js")) {
      throw new Error(
        "`host start --service-label` runs the whole CLI, not the supervisor's parts",
      );
    }
    const bytes = parts.reduce((sum, script) => sum + script.length, 0);
    if (bytes > MAX_START_BYTES) {
      throw new Error(
        `a supervisor watching its host holds ${bytes} bytes of program text, over the ${MAX_START_BYTES} it may keep: ${names.join(", ")}`,
      );
    }
    const { cliVersion } = JSON.parse(
      fs.readFileSync(path.join(hostHome, "supervisor.json"), "utf8"),
    );
    if (cliVersion !== version) {
      throw new Error(
        `the supervisor published version '${cliVersion}', but \`traycer --version\` reports '${version}'`,
      );
    }
    return bytes;
  } finally {
    supervisor.kill();
    await ended;
    // Windows holds a folder until the last process in it is gone.
    fs.rmSync(home, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
  }
}

// A host that only stays. Windows has no script `host start` can run directly,
// so there it is this Node, which refuses the host's arguments and ends.
function installStandInHost(hostHome) {
  const install = path.join(hostHome, "install");
  fs.mkdirSync(install, { recursive: true });
  let executablePath = process.execPath;
  if (process.platform !== "win32") {
    executablePath = path.join(install, "host");
    fs.writeFileSync(executablePath, "#!/bin/sh\nexec /bin/sleep 60\n", {
      mode: 0o755,
    });
  }
  const at = new Date(0).toISOString();
  fs.writeFileSync(
    path.join(install, "install.json"),
    JSON.stringify({
      installId: "00000000-0000-4000-8000-000000000001",
      version: "0.0.0-local",
      runtimeVersion: null,
      platform: process.platform,
      arch: process.arch,
      installedAt: at,
      source: { kind: "local-file", value: executablePath },
      archiveSha256: null,
      signatureVerifiedAt: at,
      signatureKeyId: "none",
      sizeBytes: 1,
      executablePath,
      executableSha256: null,
    }),
  );
}

function inspectorUrl(stderr) {
  return new Promise((resolve) => {
    let text = "";
    stderr.setEncoding("utf8");
    stderr.on("data", (chunk) => {
      text += chunk;
      const url = /ws:\/\/\S+/.exec(text)?.[0];
      if (url !== undefined) resolve(url);
    });
  });
}

/** Every program text the process at `url` holds. */
function loadedScripts(url) {
  return new Promise((resolve, reject) => {
    const scripts = [];
    const socket = new WebSocket(url);
    socket.addEventListener("error", () =>
      reject(new Error("the supervisor's inspector did not answer")),
    );
    socket.addEventListener("open", () =>
      socket.send(JSON.stringify({ id: 1, method: "Debugger.enable" })),
    );
    // V8 reports every script it holds before it answers.
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data);
      if (message.method === "Debugger.scriptParsed") {
        scripts.push({
          url: message.params.url,
          length: message.params.length,
        });
      }
      if (message.id !== 1) return;
      socket.close();
      resolve(scripts);
    });
  });
}

function probeWindowsBytesOnlyInstall(env, home, hostHome) {
  const dataHome = path.join(home, ".traycer");
  const hostRoot = path.join(dataHome, "host");
  const scope = path.relative(hostRoot, hostHome);
  if (scope.startsWith("..") || path.isAbsolute(scope)) {
    throw new Error(
      "the Windows install smoke resolved a host outside its throwaway home",
    );
  }
  const cliHome = path.join(dataHome, "cli", scope);
  const slot = path.join(cliHome, "bin", "traycer.exe");
  const manifestPath = path.join(cliHome, "manifest.json");
  const stale = Buffer.from("stale CLI slot fixture");
  const manifest = JSON.stringify({
    version: "1.0.0",
    installedAt: new Date(0).toISOString(),
    binaryPath,
    source: "manual",
    pendingUpgrade: null,
  });
  fs.mkdirSync(path.dirname(slot), { recursive: true });
  fs.writeFileSync(slot, stale);
  fs.writeFileSync(manifestPath, manifest);
  fs.writeFileSync(path.join(hostHome, "pid.json"), "{}");
  const before = snapshotTree(home);

  const result = spawnSync(
    binaryPath,
    [
      "host",
      "install",
      "--from",
      path.join(home, "unused.zip"),
      "--no-service-register",
      "--json",
    ],
    { env, encoding: "utf8" },
  );
  const event = parseResultEvent(result.stdout || "");
  if (
    result.status !== 1 ||
    event?.status !== "error" ||
    event.error?.code !== "E_INVALID_ARGUMENT" ||
    event.error.details?.evidence !== "pid-record"
  ) {
    throw new Error(
      `the Windows SEA did not refuse the non-empty host slot: ${result.stderr || result.stdout}`,
    );
  }
  if (JSON.stringify(snapshotTree(home)) !== JSON.stringify(before)) {
    throw new Error(
      "the Windows SEA changed the throwaway home with install evidence already present at entry",
    );
  }
}

function snapshotTree(root) {
  return fs
    .readdirSync(root, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((dirent) => {
      const { name } = dirent;
      const entry = path.join(root, name);
      if (dirent.isDirectory() || dirent.isSymbolicLink()) {
        const contents = dirent.isDirectory()
          ? snapshotTree(entry)
          : fs.readlinkSync(entry);
        const stat = fs.lstatSync(entry);
        return [name, stat.mode, stat.size, stat.mtimeMs, contents];
      }
      const fd = fs.openSync(entry, "r");
      try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile()) {
          throw new Error(`Unexpected file type in smoke fixture: ${entry}`);
        }
        const contents = createHash("sha256")
          .update(fs.readFileSync(fd))
          .digest("hex");
        return [name, stat.mode, stat.size, stat.mtimeMs, contents];
      } finally {
        fs.closeSync(fd);
      }
    });
}

function runStoreFormats(env, context) {
  const result = spawnSync(binaryPath, ["host", "store-formats", "--json"], {
    env,
    encoding: "utf8",
  });
  if (result.error) {
    throw new Error(
      `Failed to spawn \`host store-formats\` ${context}: ${result.error.message || result.error}`,
    );
  }
  if (result.status !== 0) {
    throw new Error(
      `\`host store-formats --json\` ${context} exited with status=${result.status}, stderr=${result.stderr}`,
    );
  }
  const event = parseResultEvent(result.stdout || "");
  if (event === null) {
    throw new Error(
      `\`host store-formats --json\` ${context} emitted no terminal result event; stdout=${JSON.stringify(result.stdout)}`,
    );
  }
  if (event.status !== "ok") {
    throw new Error(
      `\`host store-formats --json\` ${context} reported ${event.error && event.error.code}: ${event.error && event.error.message}`,
    );
  }
  return event;
}

function writeFixtureChatDb(hostHome) {
  const chatDir = path.join(hostHome, "epic-state", FIXTURE_EPIC_ID, "chat");
  fs.mkdirSync(chatDir, { recursive: true });
  const dbPath = path.join(chatDir, "chat.db");

  // Written by a child process that EXITS WITHOUT CLOSING the database, which
  // is the only reliable way to leave an un-checkpointed `-wal` behind:
  // SQLite checkpoints and unlinks the write-ahead log when the last
  // connection closes cleanly, which would fold the stamp into the main file
  // and quietly turn this back into the rollback-journal case it is meant to
  // replace. An abandoned `-wal` is also the exact shape a crash-looping host
  // leaves on a real machine, and the design names a read-only open over one
  // as its main source of an INDETERMINATE verdict - so if the SEA cannot
  // recover a stamp from it, the floor refuses installs on machines whose
  // files are fine.
  //
  // The harness's own Node, not the SEA's: this is the fixture WRITER, and it
  // is deliberately a different runtime from the reader under test. A harness
  // Node without `node:sqlite` cannot produce the fixture at all, so it fails
  // loudly here rather than skipping the check that matters.
  const writer = [
    "const { DatabaseSync } = require('node:sqlite');",
    `const db = new DatabaseSync(${JSON.stringify(dbPath)});`,
    "db.exec('PRAGMA journal_mode=WAL');",
    // Byte-for-byte the host's own `CHAT_DB_META_DDL`, and the stamp written
    // as TEXT the way the host writes it (`String(version)`). A fixture that
    // stored an integer would still pass - the survey parses both - and would
    // stop proving that the shape on a real machine is readable.
    "db.exec('CREATE TABLE IF NOT EXISTS chat_db_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');",
    `db.prepare('INSERT INTO chat_db_meta (key, value) VALUES (?, ?)').run('schema_version', ${JSON.stringify(String(FIXTURE_CHAT_DB_FORMAT))});`,
    // No `db.close()`, deliberately. See above.
    "process.exit(0);",
  ].join("\n");
  const written = spawnSync(process.execPath, ["-e", writer], {
    encoding: "utf8",
  });
  if (written.status !== 0) {
    throw new Error(
      `could not write the WAL chat-store fixture with this Node (${process.version}); stderr=${written.stderr}`,
    );
  }

  // The fixture is only worth what its shape proves, so prove the shape. If a
  // future Node checkpoints on exit anyway, this smoke would silently go back
  // to exercising a plain database and nothing would say so.
  const walPath = `${dbPath}-wal`;
  if (!fs.existsSync(walPath)) {
    throw new Error(
      `the fixture store has no ${path.basename(walPath)}; this smoke is meant to exercise a read-only open over a write-ahead log`,
    );
  }
}

// The runner emits NDJSON: zero or more `progress` lines, then exactly one
// terminal `result`. Take the LAST result line so a future progress event
// cannot break this parse.
function parseResultEvent(stdout) {
  let found = null;
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (parsed && parsed.type === "result") found = parsed;
  }
  return found;
}

main().catch((error) =>
  fail(error instanceof Error ? error.message : String(error)),
);
