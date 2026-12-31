import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { createContext, runInContext } from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { parse as parseYaml } from "yaml";

// Verification of the official Node tarball the SEA build downloads when the
// build machine's own `node` has no SEA fuse. A fuse alone cannot prove
// authenticity because a substituted archive can contain it too.

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
const TOOLCHAIN_PATH = path.join(
  REPO_ROOT,
  "scripts",
  "native-packaging",
  "sea-toolchain.cjs",
);

describe("this project is actually called by CI", () => {
  // CI uses a static matrix, so a local test target alone is insufficient.
  // Parse YAML to distinguish real steps and matrix entries from comments,
  // block scalars and similar entries in other jobs.
  const WORKFLOW = path.join(REPO_ROOT, ".github", "workflows", "test.yml");

  // Exactly the command the Test step is expected to run. Pinned whole, not
  // matched by parts: "runs the tests" is not a property of the tokens a
  // command contains. `echo '<the command>'` contains all of them and runs
  // nothing; `<the command> || true` contains all of them and reports success
  // whatever the tests do. Neither is reachable when the accepted value is a
  // single exact string.
  //
  // The cost is deliberate: changing a flag here reds this case until the pin
  // is updated with it. That is the trade - a check that needs maintaining
  // when the invocation genuinely changes, over one that cannot distinguish
  // running the tests from printing them.
  const EXPECTED_TEST_COMMAND =
    'bunx nx run-many --target=test --projects="${{ matrix.project }}" ' +
    "--outputStyle=stream ${{ matrix.test_args }} $TEST_EVIDENCE_ARGS " +
    "2>&1 | tee test-output.log";

  it("test.yml's matrix carries a row for the scripts project", () => {
    const workflow = parseYaml(readFileSync(WORKFLOW, "utf8"));
    const job = workflow.jobs.test;

    // Controls. Each can fail, and each is about the real `jobs.test`
    // structure, so a restructured workflow fails loudly here instead of
    // letting the assertions below pass over something that merely reads like
    // a matrix.
    expect(job).toBeTypeOf("object");
    const include = job.strategy.matrix.include;
    expect(Array.isArray(include)).toBe(true);
    const projects = include.map((row) => row.project);
    expect(projects).toContain("@traycer/protocol");
    expect(projects.length).toBeGreaterThan(5);

    const testSteps = job.steps.filter(
      (step) => step.run === EXPECTED_TEST_COMMAND,
    );
    expect(testSteps).toHaveLength(1);

    // `tee` exits 0 whatever it reads, so the pipeline above reports the tests'
    // status only under `pipefail`, and `shell: bash` is what sets it: the
    // implicit shell runs with `-e` alone.
    expect(testSteps[0].shell).toBe("bash");

    // And it must be switched on and gating, read as PARSED values. `if: false`
    // and `continue-on-error: true` are how work is actually disabled, and a
    // trailing comment on either (`if: false # temporarily disabled`) is
    // invisible to a raw-line check while YAML honours the boolean.
    //
    // The STEP's `if` is required to be ABSENT rather than merely not-false: a
    // dynamic `${{ ... }}` cannot be evaluated here, so a guard that allowed
    // one would be asserting something it cannot see. Both `continue-on-error`
    // keys stay required-absent too.
    //
    // The JOB carries the pull-request gate (a team PR into `main`,
    // `integration/*` or `land/*` skips it; the merge to `main` runs it once),
    // so its `if` cannot be absent. It must
    // equal exactly that gate text, whitespace-normalised: `if: false`, or any
    // other condition, still reds this, and the row cannot be switched off
    // unnoticed. The same string is pinned for every gated job in
    // ci-pull-request-gate.test.mjs.
    const PULL_REQUEST_GATE =
      "github.event_name != 'pull_request' || (github.base_ref != 'main' && !startsWith(github.base_ref, 'integration/') && !startsWith(github.base_ref, 'land/')) || github.event.pull_request.head.repo.full_name != github.repository || github.event.pull_request.user.type == 'Bot'";
    expect(testSteps[0].if).toBeUndefined();
    expect(String(job.if).replace(/\s+/g, " ").trim()).toBe(PULL_REQUEST_GATE);
    for (const scope of [testSteps[0], job]) {
      expect(scope["continue-on-error"]).toBeUndefined();
    }

    expect(projects).toContain("scripts");
  });

  // The row naming `scripts` and the row RUNNING something are different
  // claims, and `nx run-many` does not join them: given a project selector it
  // matches nothing, it exits 0. So a rename of the project, or a test target
  // that lost its config, leaves the matrix row pointing at nothing while
  // every assertion above still passes and CI stays green.
  //
  // Vitest fails when no tests are found. Verify that the target reaches
  // Vitest with an existing config and without --passWithNoTests.
  it("the matrix row names a project whose test target really runs vitest", () => {
    const project = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "scripts", "project.json"), "utf8"),
    );
    expect(project.name).toBe("scripts");

    // Allow complete commands only. A path capture could include shell
    // operators such as `||true;#/..`. Path normalization hides that segment
    // while the shell can still mask a test failure.
    const TEST_CONFIG = "scripts/vitest.config.ts";
    const ACCEPTED_TEST_COMMANDS = [
      `vitest run --config ${TEST_CONFIG}`,
      `bunx vitest run --config ${TEST_CONFIG}`,
      `npx vitest run --config ${TEST_CONFIG}`,
    ];
    const command = project.targets.test.options.command;
    expect(
      ACCEPTED_TEST_COMMANDS,
      `the test target's command is not one of the accepted invocations: ${command}`,
    ).toContain(command);

    // The config is resolved from the CONSTANT above, never from the command
    // string, so nothing a command could contain can steer this lookup. It must
    // be a regular file because existsSync also accepts a directory, as
    // a path ending in /.. can resolve to.
    const configPath = path.join(REPO_ROOT, TEST_CONFIG);
    expect(statSync(configPath).isFile()).toBe(true);

    // And this very file must be inside the project the row selects - the
    // cheapest possible proof that the selected target has something to run.
    expect(
      fileURLToPath(import.meta.url).startsWith(
        path.join(REPO_ROOT, "scripts") + path.sep,
      ),
    ).toBe(true);
  });
});

describe("official Node tarball download verification (Node-download pin)", () => {
  const requireFromHere = createRequire(import.meta.url);
  const toolchain = requireFromHere(TOOLCHAIN_PATH);
  const {
    OFFICIAL_NODE_TARBALL_SHA256,
    lookupPinnedTarballDigest,
    parseShasumsEntry,
    digestsMatch,
  } = toolchain;

  const PINNED_VERSION = "v24.20.0";
  const PINNED_DARWIN_ARM64_DIGEST =
    OFFICIAL_NODE_TARBALL_SHA256[PINNED_VERSION]["darwin-arm64"];
  const PINNED_LINUX_X64_DIGEST =
    OFFICIAL_NODE_TARBALL_SHA256[PINNED_VERSION]["linux-x64"];

  // Built from the committed pins so the fixture cannot silently drift from
  // OFFICIAL_NODE_TARBALL_SHA256. One text-mode record, one binary-mode
  // (`*`) record, and two unpinned-but-real-looking records that exercise
  // "no matching line" without accidentally hitting a tuple nodejs.org
  // actually publishes for this version (aix-ppc64, darwin-{arm64,x64},
  // linux-{arm64,ppc64le,s390x,x64}).
  const SHASUMS_FIXTURE = [
    `${PINNED_DARWIN_ARM64_DIGEST}  node-${PINNED_VERSION}-darwin-arm64.tar.gz`,
    `${PINNED_LINUX_X64_DIGEST} *node-${PINNED_VERSION}-linux-x64.tar.gz`,
    "deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef  " +
      `node-${PINNED_VERSION}-linux-arm64.tar.gz`,
  ].join("\n");

  describe("parseShasumsEntry", () => {
    it("returns the digest for a matching record", () => {
      expect(
        parseShasumsEntry(
          SHASUMS_FIXTURE,
          `node-${PINNED_VERSION}-darwin-arm64.tar.gz`,
        ),
      ).toBe(PINNED_DARWIN_ARM64_DIGEST.toLowerCase());
    });

    it("returns null when no line names the file (genuinely unpublished tuple)", () => {
      // solaris-sparc64 is not one of the tuples nodejs.org actually ships
      // for v24.20.0, so a real SHASUMS256.txt would not have this line
      // either - unlike aix/ppc64le/s390x, which DO exist and would make
      // this assertion pass for the wrong reason.
      expect(
        parseShasumsEntry(
          SHASUMS_FIXTURE,
          `node-${PINNED_VERSION}-solaris-sparc64.tar.gz`,
        ),
      ).toBeNull();
    });

    it("returns null for a filename from the wrong version", () => {
      expect(
        parseShasumsEntry(SHASUMS_FIXTURE, "node-v20.0.0-darwin-arm64.tar.gz"),
      ).toBeNull();
    });

    it("returns null on a truncated file with no complete record", () => {
      // Cuts the fixture mid-digest, before any filename appears - the
      // shape a download that died partway through would leave behind.
      const truncated = SHASUMS_FIXTURE.slice(0, 20);
      expect(
        parseShasumsEntry(
          truncated,
          `node-${PINNED_VERSION}-darwin-arm64.tar.gz`,
        ),
      ).toBeNull();
    });

    it("returns null for a record whose digest field is too short", () => {
      const shortDigestLine = `abc123  node-${PINNED_VERSION}-darwin-riscv64.tar.gz`;
      expect(
        parseShasumsEntry(
          shortDigestLine,
          `node-${PINNED_VERSION}-darwin-riscv64.tar.gz`,
        ),
      ).toBeNull();
    });

    it("parses a binary-mode `<digest> *<name>` record", () => {
      expect(
        parseShasumsEntry(
          SHASUMS_FIXTURE,
          `node-${PINNED_VERSION}-linux-x64.tar.gz`,
        ),
      ).toBe(PINNED_LINUX_X64_DIGEST.toLowerCase());
    });

    it("parses a CRLF-terminated line", () => {
      const crlfText = `${PINNED_DARWIN_ARM64_DIGEST}  node-${PINNED_VERSION}-darwin-arm64.tar.gz\r\n`;
      expect(
        parseShasumsEntry(
          crlfText,
          `node-${PINNED_VERSION}-darwin-arm64.tar.gz`,
        ),
      ).toBe(PINNED_DARWIN_ARM64_DIGEST.toLowerCase());
    });

    it("returns null when the requested filename is a strict prefix of a real entry", () => {
      expect(
        parseShasumsEntry(
          SHASUMS_FIXTURE,
          `node-${PINNED_VERSION}-darwin-arm64`,
        ),
      ).toBeNull();
    });
  });

  describe("lookupPinnedTarballDigest", () => {
    it("returns null for an unpinned version", () => {
      expect(
        lookupPinnedTarballDigest("v18.0.0", "darwin", "arm64"),
      ).toBeNull();
    });

    it("returns null for an unpinned arch under a pinned version", () => {
      expect(
        lookupPinnedTarballDigest(PINNED_VERSION, "darwin", "riscv64"),
      ).toBeNull();
    });

    it("returns null for 'toString' as the version (hasOwnProperty guard, not a prototype lookup)", () => {
      // Without the hasOwnProperty guard this would resolve
      // Object.prototype.toString and return a function instead of null.
      expect(
        lookupPinnedTarballDigest("toString", "darwin", "arm64"),
      ).toBeNull();
    });
  });

  describe("digestsMatch", () => {
    it("returns true for equal digests", () => {
      expect(
        digestsMatch(PINNED_DARWIN_ARM64_DIGEST, PINNED_DARWIN_ARM64_DIGEST),
      ).toBe(true);
    });

    it("returns false for different digests", () => {
      expect(
        digestsMatch(PINNED_DARWIN_ARM64_DIGEST, PINNED_LINUX_X64_DIGEST),
      ).toBe(false);
    });

    it("is case-insensitive", () => {
      expect(
        digestsMatch(
          PINNED_DARWIN_ARM64_DIGEST.toUpperCase(),
          PINNED_DARWIN_ARM64_DIGEST.toLowerCase(),
        ),
      ).toBe(true);
    });

    it("returns false for malformed input", () => {
      expect(digestsMatch("not-a-digest", PINNED_DARWIN_ARM64_DIGEST)).toBe(
        false,
      );
    });

    it("returns false when either side is null", () => {
      expect(digestsMatch(null, PINNED_DARWIN_ARM64_DIGEST)).toBe(false);
      expect(digestsMatch(PINNED_DARWIN_ARM64_DIGEST, null)).toBe(false);
    });
  });

  describe("pin vs published SHASUMS agreement (the composed check production runs)", () => {
    // This is the exact composition `assertPinAgreesWithPublishedShasums`
    // performs: look up the committed pin, parse the published entry for
    // the same tarball name, and compare them. Exercised as a pair so a
    // `digestsMatch` that always returned false could not pass the
    // mismatch case for the wrong reason - the match case is the vacuity
    // guard for it.
    it("agrees for a tarball whose fixture digest matches the committed pin (darwin-arm64)", () => {
      expect(
        digestsMatch(
          lookupPinnedTarballDigest(PINNED_VERSION, "darwin", "arm64"),
          parseShasumsEntry(
            SHASUMS_FIXTURE,
            `node-${PINNED_VERSION}-darwin-arm64.tar.gz`,
          ),
        ),
      ).toBe(true);
    });

    it("disagrees for a tarball whose fixture digest was mis-entered against the committed pin (linux-arm64)", () => {
      // The fixture's linux-arm64 record is the fabricated `deadbeef...`
      // digest, deliberately different from the real committed pin. This
      // is the scenario `assertPinAgreesWithPublishedShasums` exists to
      // catch: a pin copied from the wrong row, where the tarball and the
      // stale pin agree with each other but not with what nodejs.org
      // actually published.
      expect(
        digestsMatch(
          lookupPinnedTarballDigest(PINNED_VERSION, "linux", "arm64"),
          parseShasumsEntry(
            SHASUMS_FIXTURE,
            `node-${PINNED_VERSION}-linux-arm64.tar.gz`,
          ),
        ),
      ).toBe(false);
    });
  });

  describe("OFFICIAL_NODE_TARBALL_SHA256 table integrity", () => {
    // The only tuples `officialNodeDistTuple()` can ever ask for (see its
    // `platform`/`arch` maps in sea-toolchain.cjs). A version row missing
    // one of these fails closed on exactly one platform, discovered only
    // by whoever builds there; an extra key is a typo (e.g.
    // `darwin-x86_64`) that will never be looked up and will sit there
    // looking correct forever.
    const SUPPORTED_TUPLES = [
      "darwin-arm64",
      "darwin-x64",
      "linux-arm64",
      "linux-x64",
    ];

    it("every digest is a 64-char lowercase hex string", () => {
      for (const [version, perVersion] of Object.entries(
        OFFICIAL_NODE_TARBALL_SHA256,
      )) {
        for (const [tuple, digest] of Object.entries(perVersion)) {
          expect(digest, `${version} ${tuple}`).toMatch(/^[0-9a-f]{64}$/);
        }
      }
    });

    it("every version carries exactly the four supported tuples, no more, no fewer", () => {
      for (const [version, perVersion] of Object.entries(
        OFFICIAL_NODE_TARBALL_SHA256,
      )) {
        expect(Object.keys(perVersion).sort(), version).toEqual(
          [...SUPPORTED_TUPLES].sort(),
        );
      }
    });

    it("every version key looks like v<major>.<minor>.<patch>", () => {
      for (const version of Object.keys(OFFICIAL_NODE_TARBALL_SHA256)) {
        expect(version).toMatch(/^v\d+\.\d+\.\d+$/);
      }
    });
  });
});

// Helper tests cannot catch verification skipped or delayed until after
// extraction. Run the real module in a VM with
// an injected `require`, a synthetic `__dirname` (so `REPO_ROOT`, and with it
// the cache directory, land in a temp tree) and an injected `spawnSync` that
// fakes `curl` and runs the real `tar` over tiny fixture archives. Only the
// pin value is substituted, because a fixture tarball cannot have the digest
// of the real one; lookup, hashing, comparison, ordering, staging, extraction
// and publication are the shipped code.
describe("provisionOfficialNode production wiring (K2 cold review)", () => {
  const VERSION = "v24.20.0";
  const PLATFORM = "darwin";
  const ARCH = "arm64";
  const TUPLE = `${PLATFORM}-${ARCH}`;
  const DIST = `node-${VERSION}-${TUPLE}`;
  const TARBALL_NAME = `${DIST}.tar.gz`;
  const SENTINEL = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";

  const SOURCE = readFileSync(
    path.join(REPO_ROOT, "scripts", "native-packaging", "sea-toolchain.cjs"),
    "utf8",
  );

  function sha256(file) {
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  }

  // A minimal but REAL gzipped tar with the expected `<dist>/bin/node` layout,
  // whose "binary" carries the fuse sentinel so the post-extract checks pass.
  function makeArchive(scratch, label) {
    const stageDir = path.join(scratch, `stage-${label}`);
    const binDir = path.join(stageDir, DIST, "bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(path.join(binDir, "node"), `${label} ${SENTINEL}`, {
      mode: 0o755,
    });
    const file = path.join(scratch, `${label}.tar.gz`);
    execFileSync("tar", ["-czf", file, "-C", stageDir, DIST]);
    return file;
  }

  /**
   * Drive the real `provisionOfficialNode` over a synthetic filesystem.
   *
   * `interleave` is the race: a function called at the moment `tar` is about
   * to run, standing in for a SECOND provisioner on the same machine (the host
   * SEA build and the CLI SEA build are separate invocations) finishing its
   * own download. It receives the predictable shared pathname that the
   * pre-fix code downloaded to.
   */
  function drive({
    scratch,
    goodTarball,
    badTarball,
    pin,
    badDownload,
    interleave,
    version,
    syntheticRoot: presetRoot,
    shasumsStatus,
    shasumsBody,
    tarFails,
    failStagedExtractMkdir,
  }) {
    const syntheticRoot =
      presetRoot ?? mkdtempSync(path.join(scratch, "root-"));
    const cacheRoot = path.join(
      syntheticRoot,
      "node_modules",
      ".cache",
      "traycer-sea-node",
    );
    const sharedTarballPath = path.join(cacheRoot, TARBALL_NAME);
    const calls = [];
    let tarballSeenByTar = null;
    // `calls` records that tar was INVOKED; this records that it finished.
    // Tar is pushed to `calls` before it runs, so `calls` alone cannot tell a
    // failed extraction apart from a failed publication.
    let tarSucceeded = false;

    const spawnSync = (command, args) => {
      const last = args.at(-1);
      if (
        command === "curl" &&
        typeof last === "string" &&
        last.endsWith("SHASUMS256.txt")
      ) {
        calls.push("curl:shasums");
        if (shasumsStatus !== undefined && shasumsStatus !== 0) {
          return { status: shasumsStatus, stdout: "" };
        }
        return {
          status: 0,
          stdout: shasumsBody ?? `${pin}  ${TARBALL_NAME}\n`,
        };
      }
      if (command === "curl") {
        calls.push("curl:tarball");
        copyFileSync(
          badDownload ? badTarball : goodTarball,
          args[args.indexOf("-o") + 1],
        );
        return { status: 0 };
      }
      if (command === "tar") {
        calls.push("tar");
        if (tarFails === true) {
          return { status: 1 };
        }
        const target = args[args.indexOf("-xzf") + 1];
        if (interleave !== undefined) {
          interleave({ sharedTarballPath, targetGivenToTar: target });
        }
        tarballSeenByTar = target;
        // Real tar over the real staged archive: extraction is part of what
        // these cases are asserting about, so it is not stubbed.
        try {
          execFileSync("tar", args, { stdio: "ignore" });
          tarSucceeded = true;
          return { status: 0 };
        } catch {
          return { status: 1 };
        }
      }
      throw new Error(`Unexpected subprocess: ${command}`);
    };

    const moduleObj = { exports: {} };
    const context = createContext({
      module: moduleObj,
      exports: moduleObj.exports,
      __dirname: path.join(syntheticRoot, "scripts", "native-packaging"),
      Buffer,
      console: { warn() {}, log() {} },
      process: {
        version: version ?? VERSION,
        platform: PLATFORM,
        arch: ARCH,
        execPath: path.join(syntheticRoot, "host-node"),
        versions: {},
        env: {},
      },
      require: (name) => {
        if (name === "node:child_process") return { spawnSync, execFileSync };
        if (name === "node:fs" && failStagedExtractMkdir === true) {
          // Make the staging directory's own `ensureDir` throw, which is the
          // one failure between `mkdtemp` and the cleanup `finally`. Injected
          // through `require` because there is no filesystem state that
          // reproduces it: the staging path is random by construction.
          const realFs = createRequire(import.meta.url)("node:fs");
          return {
            ...realFs,
            mkdirSync(target, options) {
              if (String(target).endsWith(`${path.sep}x`)) {
                throw new Error("EACCES: simulated staging mkdir failure");
              }
              return realFs.mkdirSync(target, options);
            },
          };
        }
        if (name === "esbuild") return {};
        if (name.startsWith("node:"))
          return createRequire(import.meta.url)(name);
        throw new Error(`Unexpected import: ${name}`);
      },
    });
    runInContext(
      `${SOURCE}\nmodule.exports.__drive = provisionOfficialNode;`,
      context,
    );
    if (pin !== null) {
      moduleObj.exports.OFFICIAL_NODE_TARBALL_SHA256[VERSION][TUPLE] = pin;
    }

    let returned = null;
    let error = null;
    try {
      returned = moduleObj.exports.__drive();
    } catch (thrown) {
      error = thrown;
    }
    return {
      returned,
      error,
      calls,
      cacheRoot,
      sharedTarballPath,
      tarballSeenByTar,
      tarSucceeded,
      returnedBytes: returned === null ? null : readFileSync(returned, "utf8"),
      // Residue is only observable from OUTSIDE the function, and `afterAll`
      // would wipe it, so it is captured here at the moment the call returns.
      stagingLeftovers: existsSync(cacheRoot)
        ? readdirSync(cacheRoot).filter((entry) =>
            entry.startsWith("download-"),
          )
        : [],
    };
  }

  let scratch;
  let goodTarball;
  let badTarball;
  let goodPin;
  let badDigest;

  beforeAll(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "sea-provision-wiring-"));
    goodTarball = makeArchive(scratch, "verified");
    badTarball = makeArchive(scratch, "unverified");
    goodPin = sha256(goodTarball);
    badDigest = sha256(badTarball);
    // The fixtures must actually differ, or every assertion below is vacuous.
    expect(goodPin).not.toBe(badDigest);
  });

  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  it("POSITIVE CONTROL: a tarball matching the pin is extracted and its binary returned", () => {
    const run = drive({ scratch, goodTarball, badTarball, pin: goodPin });

    expect(run.error).toBeNull();
    expect(run.returnedBytes).toMatch(/^verified /);
    expect(run.calls).toEqual(["curl:shasums", "curl:tarball", "tar"]);
  });

  it("refuses a tarball whose digest does not match the pin, and never reaches tar", () => {
    // The wiring assertion the helper tests cannot make: if the digest
    // comparison were deleted from `provisionOfficialNode`, every pure test
    // above would still pass and this one would fail.
    const run = drive({
      scratch,
      goodTarball,
      badTarball,
      pin: goodPin,
      badDownload: true,
    });

    expect(run.error).not.toBeNull();
    expect(run.error.message).toMatch(/SHA-256 mismatch/);
    expect(run.error.message).toContain(goodPin);
    expect(run.error.message).toContain(badDigest);
    // Ordering is the point: extraction of unverified bytes is the thing
    // being prevented, so `tar` must not appear at all.
    expect(run.calls).not.toContain("tar");
    expect(run.returned).toBeNull();
  });

  it("a second provisioner writing the predictable shared path cannot substitute the extracted bytes", () => {
    // The cold review's reproduction. Pre-fix, the download went to
    // `<cacheRoot>/<tarballName>` - a pathname every concurrent invocation
    // computes identically - and `tar` REOPENED it after the hash had closed
    // it. A competing `curl -o` in that window truncated the verified file in
    // place and tar unpacked bytes this invocation never checked.
    let plantedAt = null;
    const run = drive({
      scratch,
      goodTarball,
      badTarball,
      pin: goodPin,
      interleave: ({ sharedTarballPath }) => {
        mkdirSync(path.dirname(sharedTarballPath), { recursive: true });
        copyFileSync(badTarball, sharedTarballPath);
        plantedAt = sharedTarballPath;
      },
    });

    // The plant really happened - otherwise this test would pass by doing
    // nothing, which is exactly the failure mode being guarded against.
    expect(plantedAt).not.toBeNull();
    expect(sha256(plantedAt)).toBe(badDigest);

    // And it changed nothing, because the file tar opens is private to this
    // invocation rather than the pathname the attacker can name.
    expect(run.error).toBeNull();
    expect(run.returnedBytes).toMatch(/^verified /);
    expect(run.tarballSeenByTar).not.toBe(run.sharedTarballPath);
    expect(run.tarballSeenByTar.startsWith(run.cacheRoot)).toBe(true);
  });

  it("does not reuse a cache entry published by the pre-namespace scheme", () => {
    // Raised by the cold review. The FIRST verified scheme could publish
    // unverified bytes under the key naming the GOOD digest, because its
    // download path was shared and tar reopened it after hashing. Those keys
    // are indistinguishable from correct ones, so the scheme namespace - not
    // the digest - is what retires them. Without the bump this poisoned tree
    // would be returned by the fast path with no subprocess at all.
    const syntheticRoot = mkdtempSync(path.join(scratch, "oldkey-"));
    const oldBinDir = path.join(
      syntheticRoot,
      "node_modules",
      ".cache",
      "traycer-sea-node",
      `${VERSION}-${TUPLE}-${goodPin}`,
      DIST,
      "bin",
    );
    mkdirSync(oldBinDir, { recursive: true });
    writeFileSync(path.join(oldBinDir, "node"), `poisoned ${SENTINEL}`, {
      mode: 0o755,
    });

    const run = drive({
      scratch,
      goodTarball,
      badTarball,
      pin: goodPin,
      syntheticRoot,
    });

    expect(run.error).toBeNull();
    expect(run.calls).toEqual(["curl:shasums", "curl:tarball", "tar"]);
    expect(run.returnedBytes).toMatch(/^verified /);
  });

  it("does not mistake a half-published tree for a winner of the publish race", () => {
    // The rename-loser branch must excuse ONLY "another invocation already
    // published a USABLE tree here". The dangerous near-miss is a destination
    // that exists and is non-empty - so the rename fails ENOTEMPTY - but
    // whose binary is not a real one. Testing presence alone would swallow
    // that error and return a path to a binary with no SEA fuse, which is
    // precisely the thing every other check in this function exists to
    // prevent, arrived at through the error path instead of the happy one.
    const syntheticRoot = mkdtempSync(path.join(scratch, "halfpublished-"));
    const occupiedBinDir = path.join(
      syntheticRoot,
      "node_modules",
      ".cache",
      "traycer-sea-node",
      `s2-${VERSION}-${TUPLE}-${goodPin}`,
      DIST,
      "bin",
    );
    mkdirSync(occupiedBinDir, { recursive: true });
    // Present, non-empty, and NOT fuse-bearing: a torn publish, not a winner.
    writeFileSync(path.join(occupiedBinDir, "node"), "truncated", {
      mode: 0o755,
    });

    const run = drive({
      scratch,
      goodTarball,
      badTarball,
      pin: goodPin,
      syntheticRoot,
    });

    expect(run.error).not.toBeNull();
    expect(run.returned).toBeNull();
    // This must be the PUBLICATION step failing, not extraction or layout.
    // `calls` cannot say so - tar is recorded before it runs - so assert that
    // extraction actually COMPLETED and that the error is the rename's own.
    expect(run.tarSucceeded).toBe(true);
    // renameSync propagates the original syscall and code. A message match
    // could accept an unrelated directory error after extraction.
    //
    // The codes are the POSIX destination-occupied family. Both lanes that
    // run this project are Linux, and dev boxes here are macOS; a Windows
    // run would report EPERM and is deliberately not accommodated, because
    // widening the list is how this assertion stops discriminating.
    expect(run.error.syscall).toBe("rename");
    expect(["ENOTEMPTY", "EEXIST", "ENOTDIR"]).toContain(run.error.code);
    expect(run.stagingLeftovers).toEqual([]);
  });

  // Exercise all three SHASUMS refusal paths.
  it("refuses when the published SHASUMS cannot be fetched", () => {
    const run = drive({
      scratch,
      goodTarball,
      badTarball,
      pin: goodPin,
      shasumsStatus: 22,
    });

    expect(run.error).not.toBeNull();
    expect(run.error.message).toMatch(/Could not fetch/);
    // Refused at the cross-check, so the 50 MB download never starts.
    expect(run.calls).toEqual(["curl:shasums"]);
    expect(run.stagingLeftovers).toEqual([]);
  });

  it("refuses when the published SHASUMS has no entry for the tarball", () => {
    const run = drive({
      scratch,
      goodTarball,
      badTarball,
      pin: goodPin,
      shasumsBody: `${"0".repeat(64)}  node-v24.20.0-linux-s390x.tar.gz\n`,
    });

    expect(run.error).not.toBeNull();
    expect(run.error.message).toMatch(/no SHA-256 entry/);
    expect(run.calls).toEqual(["curl:shasums"]);
  });

  it("refuses when the published SHASUMS disagrees with the committed pin", () => {
    const run = drive({
      scratch,
      goodTarball,
      badTarball,
      pin: goodPin,
      shasumsBody: `${badDigest}  ${TARBALL_NAME}\n`,
    });

    expect(run.error).not.toBeNull();
    expect(run.error.message).toMatch(/disagrees with/);
    expect(run.error.message).toContain(goodPin);
    expect(run.error.message).toContain(badDigest);
    expect(run.calls).toEqual(["curl:shasums"]);
  });

  it("accepts a completed competing publisher and returns its verified tree", () => {
    // The other side of the rename-loser branch, and the reason it cannot
    // simply throw: a concurrent invocation that has ALREADY published a
    // complete, fuse-bearing tree at this key is a legitimate winner. Without
    // a case here, replacing the catch body with an unconditional `throw`
    // would leave the suite green while breaking every concurrent build.
    const syntheticRoot = mkdtempSync(path.join(scratch, "winner-"));
    let inner = null;
    const run = drive({
      scratch,
      goodTarball,
      badTarball,
      pin: goodPin,
      syntheticRoot,
      interleave: () => {
        // A second LEGITIMATE publisher, not a hand-written tree. Writing the
        // winner's binary directly would prove only that the catch must not
        // always throw; it would not prove that two real provisions of the
        // same pinned digest agree. This runs the whole download, hash,
        // extract and rename against the SAME synthetic root.
        if (inner !== null) {
          return;
        }
        inner = drive({
          scratch,
          goodTarball,
          badTarball,
          pin: goodPin,
          syntheticRoot,
        });
      },
    });

    expect(inner).not.toBeNull();
    expect(inner.error).toBeNull();
    expect(inner.calls).toEqual(["curl:shasums", "curl:tarball", "tar"]);
    expect(inner.returnedBytes).toMatch(/^verified /);

    expect(run.error).toBeNull();
    expect(run.returned).toBe(inner.returned);
    expect(run.returnedBytes).toBe(inner.returnedBytes);
    expect(run.tarSucceeded).toBe(true);

    // Two INDEPENDENT provisions, not one archive seen twice. Both runs fetch
    // identical good bytes, so agreement on the returned bytes would hold just
    // as well for two invocations sharing a single fixed archive path - which
    // is precisely the pre-fix shared-path design this whole case is
    // downstream of. The distinctness of the paths `tar` was pointed at is
    // what says each invocation staged into its own private mkdtemp.
    expect(run.tarballSeenByTar).not.toBeNull();
    expect(inner.tarballSeenByTar).not.toBeNull();
    expect(run.tarballSeenByTar).not.toBe(inner.tarballSeenByTar);
    // Only THIS snapshot is meaningful: the inner one was taken while this
    // staging directory was still live, so it legitimately sees that sibling.
    expect(run.stagingLeftovers).toEqual([]);
  });

  it("leaves no staging directory behind on success", () => {
    const run = drive({ scratch, goodTarball, badTarball, pin: goodPin });
    expect(run.error).toBeNull();
    expect(run.stagingLeftovers).toEqual([]);
  });

  it("leaves no staging directory behind when the digest does not match", () => {
    const run = drive({
      scratch,
      goodTarball,
      badTarball,
      pin: goodPin,
      badDownload: true,
    });
    expect(run.error).not.toBeNull();
    // The rejected tarball is gone too, so a re-run cannot pick it up.
    expect(run.stagingLeftovers).toEqual([]);
  });

  it("leaves no staging directory behind when extraction fails", () => {
    const run = drive({
      scratch,
      goodTarball,
      badTarball,
      pin: goodPin,
      tarFails: true,
    });
    expect(run.error).not.toBeNull();
    expect(run.error.message).toMatch(/Failed to extract/);
    expect(run.stagingLeftovers).toEqual([]);
  });

  it("leaves no staging directory behind when staging setup itself fails", () => {
    // Cleanup must cover ensureDir failures immediately after mkdtemp.
    const run = drive({
      scratch,
      goodTarball,
      badTarball,
      pin: goodPin,
      failStagedExtractMkdir: true,
    });

    expect(run.error).not.toBeNull();
    expect(run.error.message).toMatch(/simulated staging mkdir failure/);
    expect(run.stagingLeftovers).toEqual([]);
  });

  it("reuses a verified cache without touching the network", () => {
    // The fast return at the top of `provisionOfficialNode`. Every other case
    // here starts from a cold, legacy, occupied or mid-race cache, so none of
    // them enters it - and a regression that fetched SHASUMS before returning
    // a warm verified cache would pass all of them while breaking every
    // offline and air-gapped rebuild.
    const syntheticRoot = mkdtempSync(path.join(scratch, "warm-"));

    const cold = drive({
      scratch,
      goodTarball,
      badTarball,
      pin: goodPin,
      syntheticRoot,
    });
    expect(cold.error).toBeNull();
    expect(cold.calls).toEqual(["curl:shasums", "curl:tarball", "tar"]);

    // Same root, and now the published SHASUMS fetch FAILS. Against a cold
    // cache that is fatal - the "cannot be fetched" case above proves it - so
    // surviving here can only mean nothing was fetched at all.
    const warm = drive({
      scratch,
      goodTarball,
      badTarball,
      pin: goodPin,
      syntheticRoot,
      shasumsStatus: 22,
    });

    expect(warm.error).toBeNull();
    expect(warm.calls).toEqual([]);
    expect(warm.returned).toBe(cold.returned);
    expect(warm.returnedBytes).toBe(cold.returnedBytes);
    expect(warm.stagingLeftovers).toEqual([]);
  });

  it("refuses an unpinned version before any network call is made", () => {
    const run = drive({
      scratch,
      goodTarball,
      badTarball,
      pin: null,
      version: "v0.0.1-unpinned",
    });

    expect(run.error).not.toBeNull();
    expect(run.error.message).toMatch(/No pinned SHA-256/);
    expect(run.calls).toEqual([]);
  });
});

describe("CLI Node 24.24.0 lockstep and bundleCjs target contract", () => {
  const requireFromHere = createRequire(import.meta.url);
  const toolchain = requireFromHere(TOOLCHAIN_PATH);

  const EXPECTED_NODE_24_24_SHA256 = {
    "linux-x64":
      "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937",
    "linux-arm64":
      "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8",
    "darwin-x64":
      "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272",
    "darwin-arm64":
      "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
    "win32-x64":
      "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc",
  };
  const EXPECTED_NODE_24_24_CHECKSUMS_SHA256 =
    "b32739fdcdf461db1b6a446350f9fbc8fe147e65bc38976015c6553181de21cb";

  function setupNodeVersions(workflowFile) {
    const workflow = parseYaml(
      readFileSync(
        path.join(REPO_ROOT, ".github", "workflows", workflowFile),
        "utf8",
      ),
    );
    const versions = [];
    for (const job of Object.values(workflow.jobs ?? {})) {
      for (const step of job.steps ?? []) {
        if (
          typeof step.uses === "string" &&
          step.uses.startsWith("actions/setup-node@")
        ) {
          versions.push(step.with?.["node-version"]);
        }
      }
    }
    return versions;
  }

  function extractBundleCjsCalls(source) {
    const calls = [];
    const matcher = /\bbundleCjs\(\s*\{/g;
    for (
      let match = matcher.exec(source);
      match !== null;
      match = matcher.exec(source)
    ) {
      const openBrace = match.index + match[0].length - 1;
      let depth = 0;
      let index = openBrace;
      for (; index < source.length; index += 1) {
        const ch = source[index];
        if (ch === "{") depth += 1;
        else if (ch === "}") {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      expect(depth).toBe(0);
      calls.push(source.slice(openBrace, index + 1));
      matcher.lastIndex = index + 1;
    }
    return calls;
  }

  it("pins 24.24.0 in tools-mirror.lock.json and OFFICIAL_NODE_TARBALL_SHA256 while retaining v24.20.0", () => {
    const lock = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "tools-mirror.lock.json"), "utf8"),
    );
    const nodeEntries = lock.artifacts.filter((entry) => entry.name === "node");
    expect(nodeEntries).toHaveLength(5);
    expect(
      new Set(nodeEntries.map((entry) => `${entry.os}-${entry.arch}`)),
    ).toEqual(new Set(Object.keys(EXPECTED_NODE_24_24_SHA256)));
    for (const entry of nodeEntries) {
      const tuple = `${entry.os}-${entry.arch}`;
      expect(entry.version, tuple).toBe("24.24.0");
      expect(entry.sha256, tuple).toBe(EXPECTED_NODE_24_24_SHA256[tuple]);
      if (entry.os === "linux" || entry.os === "darwin") {
        expect(
          toolchain.lookupPinnedTarballDigest("v24.24.0", entry.os, entry.arch),
          tuple,
        ).toBe(entry.sha256);
      }
    }

    const checksums = lock.artifacts.filter(
      (entry) => entry.name === "node-checksums",
    );
    expect(checksums).toHaveLength(1);
    expect(checksums[0].version).toBe("24.24.0");
    expect(checksums[0].sha256).toBe(EXPECTED_NODE_24_24_CHECKSUMS_SHA256);

    const v2420 = toolchain.OFFICIAL_NODE_TARBALL_SHA256["v24.20.0"];
    expect(v2420).toBeTypeOf("object");
    expect(Object.keys(v2420).sort()).toEqual([
      "darwin-arm64",
      "darwin-x64",
      "linux-arm64",
      "linux-x64",
    ]);
  });

  it("keeps CI and CLI workflows on 24.24.0, desktop publishing on 24.20.0, and the tool census aligned", () => {
    for (const workflowFile of [
      "publish-cli-package-managers.yml",
      "real-supervisor.yml",
      "browser-regressions.yml",
      "measurements.yml",
    ]) {
      const raw = readFileSync(
        path.join(REPO_ROOT, ".github", "workflows", workflowFile),
        "utf8",
      );
      expect(
        raw.split("\n").filter((line) => line.includes("24.20.0")),
        workflowFile,
      ).toEqual([]);
      const versions = setupNodeVersions(workflowFile);
      expect(versions.length, workflowFile).toBeGreaterThan(0);
      expect(versions, workflowFile).toEqual(
        Array(versions.length).fill("24.24.0"),
      );
    }

    for (const workflowFile of [
      "publish-desktop-cask.yml",
      "publish-desktop-windows-package-managers.yml",
    ]) {
      const versions = setupNodeVersions(workflowFile);
      expect(versions.length, workflowFile).toBeGreaterThan(0);
      expect(versions, workflowFile).toEqual(
        Array(versions.length).fill("24.20.0"),
      );
    }

    const census = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "tools-mirror.census.json"), "utf8"),
    );
    for (const workflowFile of ["pre-commit.yml", "test.yml"]) {
      const rows = census.filter(
        (row) =>
          row.workflow === `.github/workflows/${workflowFile}` &&
          typeof row.fetches === "string" &&
          row.fetches.startsWith("whole official Node "),
      );
      expect(rows.length, workflowFile).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.fetches, `${workflowFile}:${row.job}`).toBe(
          "whole official Node 24.24.0 archive",
        );
      }
    }

    for (const [workflowFile, expected] of [
      ["publish-cli-package-managers.yml", "Node.js 24.24.0"],
      ["real-supervisor.yml", "Node.js 24.24.0"],
      ["browser-regressions.yml", "Node.js 24.24.0"],
      ["measurements.yml", "Node.js 24.24.0"],
      ["publish-desktop-cask.yml", "Node.js 24.20.0"],
      ["publish-desktop-windows-package-managers.yml", "Node.js 24.20.0"],
    ]) {
      const rows = census.filter(
        (row) =>
          row.workflow === `.github/workflows/${workflowFile}` &&
          typeof row.step === "string" &&
          row.step.startsWith("actions/setup-node@"),
      );
      expect(rows.length, workflowFile).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.fetches, `${workflowFile}:${row.job}`).toBe(expected);
      }
    }
  });

  it("honours bundleCjs target (defaulting to node24 and preserving using under node26)", async () => {
    const workDir = mkdtempSync(path.join(tmpdir(), "sea-cli-target-"));
    try {
      const entry = path.join(workDir, "entry.js");
      writeFileSync(
        entry,
        "function f(r) { using x = r; return x; }\nmodule.exports = { f };\n",
        "utf8",
      );
      const defaultOut = path.join(workDir, "default.cjs");
      const node26Out = path.join(workDir, "node26.cjs");
      await toolchain.bundleCjs({
        entry,
        outfile: defaultOut,
        externals: [],
        cwd: workDir,
      });
      await toolchain.bundleCjs({
        entry,
        outfile: node26Out,
        externals: [],
        cwd: workDir,
        target: "node26",
      });
      expect(readFileSync(defaultOut, "utf8")).not.toContain("using x = r;");
      expect(readFileSync(node26Out, "utf8")).toContain("using x = r;");
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('passes target: "node24" on every bundleCjs call in CLI build and proof scripts', () => {
    for (const relPath of [
      "clients/traycer-cli/scripts/cli-sea-bundle.cjs",
      "clients/traycer-cli/scripts/build-cli-sea.cjs",
      "clients/traycer-cli/scripts/smoke-cli-exit-code.cjs",
      "clients/traycer-cli/scripts/windows-restoration-proof/package.cjs",
    ]) {
      const source = readFileSync(path.join(REPO_ROOT, relPath), "utf8");
      const calls = extractBundleCjsCalls(source);
      expect(calls.length, relPath).toBeGreaterThan(0);
      for (const call of calls) {
        expect(call, relPath).toMatch(/\btarget:\s*"node24"/);
      }
    }
  });
});
