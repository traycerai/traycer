import { notifyManager } from "@tanstack/react-query";
import {
  configure,
  getConfig,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect } from "vitest";
import type { UserEvent } from "@testing-library/user-event";
import type {
  EnvironmentSecretRemovalV12,
  EnvironmentSecretV12,
} from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  RETIRED_PROVIDER_VARIABLES,
  RETIRED_SECRET_ROW_FIELDS,
} from "@traycer/protocol/host/released-wire-rows";

// Testing Library's waits give up after one second unless told otherwise, so a
// slow machine could fail an arrival the test would still have seen. Every
// `findBy` and `waitFor` of a file that imports this one waits this long
// instead: under the test's own limit, so it still fails with its own error.
const ELEMENT_WAIT_MS = 15_000;
const elementWait = { priorMs: getConfig().asyncUtilTimeout };
beforeEach(() => {
  elementWait.priorMs = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: ELEMENT_WAIT_MS });
});
afterEach(() => {
  configure({ asyncUtilTimeout: elementWait.priorMs });
});

function asInput(element: HTMLElement): HTMLInputElement {
  if (!(element instanceof HTMLInputElement)) {
    throw new Error("Expected an HTMLInputElement");
  }
  return element;
}

export function secretRowFixture(
  overrides: Partial<EnvironmentSecretV12>,
): EnvironmentSecretV12 {
  return {
    ...RETIRED_SECRET_ROW_FIELDS,
    providerVariables: [...RETIRED_PROVIDER_VARIABLES],
    secretId: "sec-1",
    name: "STRIPE_KEY",
    kind: "api_key",
    protocol: "https",
    destinations: ["api.stripe.com"],
    currentVersionId: "ver-1",
    revoked: false,
    updatedAt: 1,
    variables: [],
    ...overrides,
  };
}

/**
 * A removal still being cleaned up on one host, which `failed` says could not
 * delete its copy.
 */
export function removalFixture(
  failed: boolean,
  at: number,
): EnvironmentSecretRemovalV12 {
  return {
    outcome: "revoked",
    revokedAt: at,
    destroyedAt: null,
    targets: [
      {
        target: "host",
        hostId: "host-a",
        hostName: "dev-box",
        state: "requested",
        at,
        failedAt: failed ? at : null,
      },
    ],
  };
}

/** A call a test holds open until it releases it. */
export interface HeldCall {
  /** Settles once the held call has reached the server. */
  readonly reached: Promise<void>;
  readonly release: () => void;
}

/** Holds the `callIndex`th (0-based) call of `key` until the test releases it. */
export function holdCall(
  harness: TeamPageHarness,
  key: string,
  callIndex: number,
): HeldCall {
  const answer = harness.cloudResponses.get(key);
  if (answer === undefined) throw new Error(`No handler for ${key}`);
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markReached: () => void = () => undefined;
  const reached = new Promise<void>((resolve) => {
    markReached = resolve;
  });
  let calls = 0;
  harness.cloudResponses.set(key, async (request) => {
    const index = calls;
    calls += 1;
    if (index === callIndex) {
      markReached();
      await gate;
    }
    return answer(request);
  });
  return { reached, release };
}

export async function openRowMenuAction(
  user: UserEvent,
  row: HTMLElement,
  actionTestId:
    | "secret-row-replace"
    | "secret-row-domain-limits"
    | "secret-row-remove",
): Promise<void> {
  await user.click(within(row).getByTestId("secret-row-menu"));
  await user.click(await screen.findByTestId(actionTestId));
}

/** Opens Domain limits from the menu and waits for its access read to settle. */
export async function openLimitsEditor(
  user: UserEvent,
  row: HTMLElement,
): Promise<HTMLElement> {
  await openRowMenuAction(user, row, "secret-row-domain-limits");
  const panel = await within(row).findByTestId("secret-row-access-panel");
  await waitFor(() => {
    expect(
      within(panel)
        .getByTestId("secret-access-add-pattern")
        .hasAttribute("disabled"),
    ).toBe(false);
  });
  return panel;
}

export function patternValues(panel: HTMLElement): string[] {
  return within(panel)
    .getAllByTestId("secret-access-pattern-input")
    .map((input) => asInput(input).value);
}

/** An MCP server declaration whose credential is the secret `secretId`. */
export function mcpServer(
  name: string,
  secretId: string,
): EnvironmentMcpServerDeclaration {
  return {
    serverId: `srv-${name}`,
    name,
    transport: "http",
    url: `https://${name}.example.test`,
    command: null,
    args: [],
    env: [],
    credential: {
      kind: "secret",
      secretId,
      secretName: "STRIPE_KEY",
      owned: false,
    },
    item: null,
  };
}

/**
 * Runs `run` with TanStack's scheduled observer notifications held, so a press
 * made inside it meets no pending state a notification would have drawn, then
 * lets them go.
 */
export async function holdingNotifications(
  run: () => Promise<void>,
): Promise<void> {
  const held: Array<() => void> = [];
  notifyManager.setScheduler((callback) => {
    held.push(callback);
  });
  try {
    await run();
  } finally {
    notifyManager.setScheduler((callback) => setTimeout(callback, 0));
    for (const callback of held) callback();
  }
}
