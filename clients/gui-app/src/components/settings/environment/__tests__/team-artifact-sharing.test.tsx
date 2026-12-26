import "../../../../../__tests__/test-browser-apis";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  environmentA2aScreeningPolicyChangeSchema,
  type EnvironmentA2aScreeningMode,
  type EnvironmentArtifactSharingPolicy,
} from "@traycer/protocol/host/environment/configuration-contracts";
import type { HostRpcRegistry } from "@/lib/host";
import { TeamMessageReview } from "@/components/settings/environment/team-message-review";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  mountSignedInTeamPage,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  ENV_A,
  screeningPolicyPath,
  screeningStatusClient,
  sharingPolicyPath,
  teamSource,
  writesSettled,
} from "./team-message-review-test-support";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));

const statusHost = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => statusHost.client,
}));

afterEach(() => {
  statusHost.client = null;
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

const screeningPutSchema = z.object({
  revision: z.string(),
  change: environmentA2aScreeningPolicyChangeSchema,
});
const sharingPutSchema = z.object({
  revision: z.string(),
  enabled: z.boolean(),
});

interface FakeAuthn {
  mode: EnvironmentA2aScreeningMode;
  enabled: boolean;
  sharingRevision: number;
  /** When set, every sharing GET answers this status. */
  failSharingGets: number | null;
  /** When set, a sharing PUT answers this status. */
  refuseSharingPuts: number | null;
  readonly screeningPuts: z.infer<typeof screeningPutSchema>[];
  readonly sharingPuts: z.infer<typeof sharingPutSchema>[];
}

function sharingPolicy(authn: FakeAuthn): EnvironmentArtifactSharingPolicy {
  const revision = String(authn.sharingRevision);
  const reason = authn.mode === "human" ? "human-review" : "disabled";
  return {
    enabled: authn.enabled,
    revision,
    verdict:
      authn.mode === "auto" && authn.enabled
        ? { allowed: true, reason: "allowed" }
        : { allowed: false, reason },
  };
}

/** The page over authn's two routes, whose sharing verdict follows the mode. */
function mountPage(initial: {
  readonly mode: EnvironmentA2aScreeningMode;
  readonly enabled: boolean;
  readonly failSharingGets: number | null;
}): { harness: TeamPageHarness; authn: FakeAuthn } {
  statusHost.client = screeningStatusClient(
    () => ({ status: "ok", autoAvailable: true }),
    true,
  );
  const harness = mountSignedInTeamPage(teamSource("admin"), {});
  const authn: FakeAuthn = {
    ...initial,
    sharingRevision: 5,
    refuseSharingPuts: null,
    screeningPuts: [],
    sharingPuts: [],
  };
  const json = (status: number, body: unknown) => ({
    status,
    text: JSON.stringify(body),
  });
  const screening = () => ({ mode: authn.mode, guide: null, revision: "3" });
  harness.cloudResponses.set(`GET ${screeningPolicyPath(ENV_A)}`, () =>
    json(200, screening()),
  );
  harness.cloudResponses.set(`PUT ${screeningPolicyPath(ENV_A)}`, (request) => {
    const body = screeningPutSchema.parse(request.body);
    authn.screeningPuts.push(body);
    if (body.change.kind === "mode") authn.mode = body.change.mode;
    return json(200, screening());
  });
  harness.cloudResponses.set(`GET ${sharingPolicyPath(ENV_A)}`, () =>
    authn.failSharingGets === null
      ? json(200, sharingPolicy(authn))
      : json(authn.failSharingGets, {}),
  );
  harness.cloudResponses.set(`PUT ${sharingPolicyPath(ENV_A)}`, (request) => {
    const body = sharingPutSchema.parse(request.body);
    authn.sharingPuts.push(body);
    if (authn.refuseSharingPuts !== null)
      return json(authn.refuseSharingPuts, {});
    if (body.revision !== String(authn.sharingRevision))
      return json(409, {
        code: "artifact_sharing_policy_stale",
        current: sharingPolicy(authn),
      });
    authn.enabled = body.enabled;
    authn.sharingRevision += 1;
    return json(200, sharingPolicy(authn));
  });
  render(<TeamMessageReview />, { wrapper: harness.Wrapper });
  return { harness, authn };
}

function sharingSwitch(): Promise<HTMLElement> {
  return screen.findByRole("switch", { name: "Artifact sharing" });
}

function isChecked(element: HTMLElement): boolean {
  return element.getAttribute("aria-checked") === "true";
}

async function chooseAuto(): Promise<void> {
  const auto = await screen.findByRole("button", { name: "Auto" });
  await waitFor(() => {
    expect(auto.hasAttribute("disabled")).toBe(false);
  });
  await userEvent.click(auto);
}

function dialog(): HTMLElement | null {
  return screen.queryByTestId("confirm-destructive-dialog");
}

async function pressInDialog(name: string): Promise<void> {
  await userEvent.click(
    within(screen.getByTestId("confirm-destructive-dialog")).getByRole(
      "button",
      { name },
    ),
  );
}

const TO_AUTO = [{ revision: "3", change: { kind: "mode", mode: "auto" } }];

describe("the artifact sharing switch", () => {
  it("turns sharing off at once, against the revision read", async () => {
    const { harness, authn } = mountPage({
      mode: "auto",
      enabled: true,
      failSharingGets: null,
    });
    const toggle = await sharingSwitch();
    expect(isChecked(toggle)).toBe(true);

    await userEvent.click(toggle);

    expect(dialog()).toBeNull();
    await writesSettled(harness);
    expect(authn.sharingPuts).toEqual([{ revision: "5", enabled: false }]);
    expect(isChecked(toggle)).toBe(false);
  });

  it("asks before turning sharing on, and sends nothing on Cancel", async () => {
    const { harness, authn } = mountPage({
      mode: "auto",
      enabled: false,
      failSharingGets: null,
    });
    const toggle = await sharingSwitch();

    await userEvent.click(toggle);
    expect(screen.getByText("Turn on artifact sharing?")).toBeTruthy();
    await pressInDialog("Cancel");
    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
    expect(authn.sharingPuts).toEqual([]);

    await userEvent.click(toggle);
    await pressInDialog("Turn on");
    await writesSettled(harness);

    expect(authn.sharingPuts).toEqual([{ revision: "5", enabled: true }]);
    expect(isChecked(toggle)).toBe(true);
    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
  });

  it("is off and disabled while Human review blocks sharing", async () => {
    mountPage({ mode: "human", enabled: true, failSharingGets: null });
    const toggle = await sharingSwitch();

    expect(isChecked(toggle)).toBe(false);
    expect(toggle.hasAttribute("disabled")).toBe(true);
    expect(
      screen.getByText(
        "Sharing is off while every incoming message is reviewed.",
      ),
    ).toBeTruthy();
  });

  it("shows the policy a stale write answers, with the conflict line", async () => {
    const { harness, authn } = mountPage({
      mode: "auto",
      enabled: true,
      failSharingGets: null,
    });
    const toggle = await sharingSwitch();
    authn.enabled = false;
    authn.sharingRevision = 6;
    // Only the write's answer can move the switch.
    authn.failSharingGets = 503;

    await userEvent.click(toggle);
    await writesSettled(harness);

    expect(isChecked(toggle)).toBe(false);
    expect(
      screen.getByText("Changed by another member a moment ago"),
    ).toBeTruthy();
  });

  it("says a forbidden change couldn't be saved", async () => {
    const { authn } = mountPage({
      mode: "auto",
      enabled: true,
      failSharingGets: null,
    });
    authn.refuseSharingPuts = 403;

    await userEvent.click(await sharingSwitch());

    expect(
      await screen.findByText("This change couldn't be saved."),
    ).toBeTruthy();
  });
});

describe("leaving Human review", () => {
  it("asks first while sharing is set on, then reads the setting again", async () => {
    const { authn } = mountPage({
      mode: "human",
      enabled: true,
      failSharingGets: null,
    });
    const toggle = await sharingSwitch();

    await chooseAuto();
    expect(
      screen.getByText(/^This also turns artifact sharing back on\./u),
    ).toBeTruthy();
    expect(authn.screeningPuts).toEqual([]);
    await pressInDialog("Switch to Auto");

    await waitFor(() => {
      expect(toggle.hasAttribute("disabled")).toBe(false);
    });
    expect(isChecked(toggle)).toBe(true);
    expect(authn.screeningPuts).toEqual(TO_AUTO);
  });

  it("asks nothing while sharing is set off", async () => {
    const { harness, authn } = mountPage({
      mode: "human",
      enabled: false,
      failSharingGets: null,
    });
    await sharingSwitch();

    await chooseAuto();

    expect(dialog()).toBeNull();
    await writesSettled(harness);
    expect(authn.screeningPuts).toEqual(TO_AUTO);
  });

  it("still asks when the sharing setting couldn't be read", async () => {
    const { authn } = mountPage({
      mode: "human",
      enabled: false,
      failSharingGets: 503,
    });
    await screen.findByText(/artifact sharing setting\./u);

    await chooseAuto();

    expect(screen.getByText(/^If artifact sharing is on,/u)).toBeTruthy();
    expect(authn.screeningPuts).toEqual([]);
  });
});
