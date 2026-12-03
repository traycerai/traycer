import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkCompatibility,
  connectionManifestSchema,
  splitConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/index";
import type { ConnectionManifest } from "@traycer/protocol/framework/ws-protocol";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { releasedCliFloorManifests } from "../../../../../protocol/src/host/__tests__/__fixtures__/released-cli-floor-manifests";
import {
  ANSWERS_AT_ONCE,
  STORED_SIGN_IN,
  openWorld,
  type HomeRef,
  type World,
} from "./expired-host-token-harness";
import { UnaryDoor } from "./expired-host-token-unary-door";
import { liveUnary } from "./expired-host-token-seams";
import { callHostRpc } from "../../internal/host-rpc";
import { HostRpcError } from "../../../../shared/host-transport/host-messenger";
import { routeIncompatibleRecovery } from "../../doctor/engine";
import { createCliCredentialsStore } from "../../store/credentials-store";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import { buildAgentListCommand } from "../agent-list";

const home = vi.hoisted((): HomeRef => ({ path: null }));
const computer = vi.hoisted(() => ({ version: "1.5.4" }));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => home.path ?? actual.homedir() };
});
vi.mock(
  "@traycer-clients/shared/auth/host-token-file",
  async (importOriginal) =>
    (await import("./expired-host-token-seams")).hostTokenFileModule(
      await importOriginal<
        typeof import("@traycer-clients/shared/auth/host-token-file")
      >(),
    ),
);
vi.mock("../../internal/cli-host-tokens", async (importOriginal) =>
  (await import("./expired-host-token-seams")).cliHostTokensModule(
    await importOriginal<typeof import("../../internal/cli-host-tokens")>(),
  ),
);
vi.mock("../../logger", async () =>
  (await import("./expired-host-token-seams")).loggerModule(),
);
vi.mock("../../host/pid-metadata", async (importOriginal) => {
  const seam = (await import("./expired-host-token-seams")).pidMetadataModule(
    await importOriginal<typeof import("../../host/pid-metadata")>(),
  );
  return {
    ...seam,
    readHostPidMetadata: async () => ({
      ...(await seam.readHostPidMetadata()),
      version: computer.version,
    }),
  };
});
vi.mock("../../internal/sign-in-environments", async (importOriginal) =>
  (await import("./expired-host-token-seams")).signInEnvironmentsModule(
    await importOriginal<
      typeof import("../../internal/sign-in-environments")
    >(),
  ),
);
vi.mock(
  "@traycer-clients/shared/host-client/host-ownership",
  async (importOriginal) =>
    (await import("./expired-host-token-seams")).hostOwnershipModule(
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-ownership")
      >(),
    ),
);
vi.mock(
  "../../../../shared/host-transport/whatwg-stream-ws-factory",
  async () =>
    (await import("./expired-host-token-seams")).streamFactoryModule(),
);
vi.mock("../../../../shared/host-transport/whatwg-ws-factory", async () =>
  (await import("./expired-host-token-seams")).unaryFactoryModule(),
);

/**
 * A person who updated the `traycer` command while their computer still runs
 * 1.5.4. The stand-in computer refuses the app's host-only token with no
 * reason, and for the stored sign-in runs the version check 1.5.4 runs on the
 * list the command sent (`ws-connection-handler.ts` at internal `859bbcb2b052`:
 * `checkCompatibility(registry, <its own list>, frame.manifest, "host")`). The
 * registry is today's: it only decides how methods both sides still have are
 * bridged, and the refusal below comes from methods the 1.5.4 list requires and
 * the command no longer sends.
 */

const COMPUTER_1_5_4 = (() => {
  const recorded = releasedCliFloorManifests.find(
    (entry) => entry.release === "cli-v1.5.4",
  );
  if (recorded === undefined) throw new Error("no recorded 1.5.4 list");
  return recorded.manifest;
})();

const TODAYS_LIST = splitConnectionManifest(
  hostRpcRegistry,
  RELEASED_FLOOR_METHOD_NAMES,
  SERVES_EVERY_INSTALLED_MAJOR,
).manifest;

/** The computer's door: the sign-in is admitted or refused by the version check on `list`. */
class ComputerDoor extends UnaryDoor {
  constructor(
    mint: ConstructorParameters<typeof UnaryDoor>[0],
    expiredHeld: string,
    private readonly list: ConnectionManifest,
  ) {
    super(mint, expiredHeld);
  }

  override heard(...args: Parameters<UnaryDoor["heard"]>): void {
    const [socket, frame] = args;
    if (frame.kind === "open" && frame.token === STORED_SIGN_IN) {
      const verdict = checkCompatibility(
        hostRpcRegistry,
        this.list,
        // The open frame's own floor list, as the command wrote it.
        connectionManifestSchema.parse(frame.manifest),
        "host",
      );
      if (!verdict.ok) {
        this.opens[socket.index] = {
          index: socket.index,
          token: frame.token,
          mintStillOut: false,
        };
        queueMicrotask(() => {
          socket.fireMessage({ kind: "fatalError", details: verdict.details });
        });
        return;
      }
    }
    super.heard(...args);
  }
}

let world: World;
let door: ComputerDoor;

function computerAt(list: ConnectionManifest): void {
  computer.version = list === COMPUTER_1_5_4 ? "1.5.4" : "2.0.0";
  door = new ComputerDoor(world.mint, world.expiredHeld, list);
  door.expired = ANSWERS_AT_ONCE("released");
  door.serve = (method) => {
    if (method === "agent.list")
      return {
        caller: { agentId: "agent-1", canSendMessages: true },
        scope: "user",
        agents: [],
      };
    throw new Error(`unexpected host RPC ${method}`);
  };
  liveUnary.door = door;
}

beforeEach(async () => {
  world = await openWorld(home, null);
});

afterEach(async () => {
  liveUnary.door = null;
  await world.close();
});

const LIST_AGENTS = {
  epicId: "epic-1",
  senderAgentId: "agent-1",
  scope: "user",
} as const;

/** `traycer agent list`, as the person ran it, and what it ended with. */
async function runAgentList(): Promise<CliError> {
  const running = buildAgentListCommand({
    epicId: "epic-1",
    senderAgentId: "agent-1",
    all: false,
    live: false,
    compact: false,
  })(world.ctx);
  const mintAsked = vi.waitFor(
    () => expect(world.mint.requests.length).toBeGreaterThan(0),
    { timeout: 5_000, interval: 5 },
  );
  await mintAsked;
  world.mint.respond("unavailable");
  try {
    await running;
  } catch (error) {
    if (error instanceof CliError) return error;
    throw error;
  }
  throw new Error("agent list was expected to fail");
}

describe("traycer agent list against a computer still on 1.5.4", () => {
  it("tells the person to update the computer with traycer host update, not the command line", async () => {
    computerAt(COMPUTER_1_5_4);

    const ended = await runAgentList();

    expect(ended.code).toBe(CLI_ERROR_CODES.HOST_INCOMPATIBLE);
    expect(ended.exitCode).toBe(1);
    expect(ended.message, ended.message).toContain("traycer host update");
    expect(ended.message, ended.message).not.toContain("CLI is out of date");
  });

  it("does not ask for a sign-in, and leaves the stored one in place", async () => {
    computerAt(COMPUTER_1_5_4);

    const ended = await runAgentList();

    expect(ended.code).not.toBe(CLI_ERROR_CODES.AUTH_NO_CREDENTIALS);
    expect(ended.code).not.toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    expect(ended.message).not.toContain("traycer login");
    const store = createCliCredentialsStore();
    try {
      expect((await store.read())?.token).toBe(STORED_SIGN_IN);
    } finally {
      store.dispose();
    }
  });

  it("gives traycer host doctor the computer as the side to update", async () => {
    computerAt(COMPUTER_1_5_4);
    const running = callHostRpc("agent.list", LIST_AGENTS).catch(
      (error: unknown) => error,
    );
    await vi.waitFor(
      () => expect(world.mint.requests.length).toBeGreaterThan(0),
      { timeout: 5_000, interval: 5 },
    );
    world.mint.respond("unavailable");
    const refused = await running;
    if (!(refused instanceof HostRpcError))
      throw new Error("the call was expected to be refused by the computer");

    const advice = routeIncompatibleRecovery(
      refused.code,
      refused.fatalDetails?.upgradeGuidance ?? null,
      "manual",
      computer.version,
    );

    expect(advice.terminalCommand, advice.plan.summary).toBe(
      "traycer host update",
    );
    expect(advice.plan.reinstallHost).toBe(true);
  });

  it("control: a computer whose list is today's admits the same sign-in and the command works", async () => {
    computerAt(TODAYS_LIST);

    const running = buildAgentListCommand({
      epicId: "epic-1",
      senderAgentId: "agent-1",
      all: false,
      live: false,
      compact: false,
    })(world.ctx);
    await vi.waitFor(
      () => expect(world.mint.requests.length).toBeGreaterThan(0),
      { timeout: 5_000, interval: 5 },
    );
    world.mint.respond("unavailable");

    expect(await running).toMatchObject({ exitCode: 0 });
    expect(door.requests.map((request) => request.method)).toEqual([
      "agent.list",
    ]);
  });
});
