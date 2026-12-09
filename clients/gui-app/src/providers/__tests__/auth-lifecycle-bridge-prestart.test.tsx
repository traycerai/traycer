/**
 * The early agents at an identity change: the real `EpicSessionLifecycleBridge`
 * closes every stream opened for the outgoing account, whether a composer still
 * holds it or a Send handed it to a create.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearPrestartHosts,
  installPrestartHost,
} from "@/lib/epics/__tests__/new-chat-prestart-host-mocks";
import { mountPrestartComposer } from "@/lib/epics/__tests__/new-chat-prestart-composer";
import {
  FakePrestartClient,
  prestartLaunch,
} from "@/lib/epics/__tests__/new-chat-prestart-fixtures";
import { takeNewChatLaunchIds } from "@/lib/epics/new-chat-prestart";
import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";

const HOST_ID = "host-a";

const pins = { held: 0 };
let client = new FakePrestartClient("bridge-client");

function signIn(email: string, userId: string): void {
  act(() => {
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId, userName: email, email },
      contextMetadata: { userId, username: email },
      signedOutCause: null,
      namedRetirementAccountId: null,
    });
  });
}

function draftFor(draftKey: string) {
  return {
    draftKey,
    hostId: HOST_ID,
    eligible: true,
    launch: prestartLaunch({}),
  };
}

/** A held stream (draft-typing) and one a Send handed to its create (draft-sent). */
function openBothStreams() {
  const sent = mountPrestartComposer(draftFor("draft-sent"));
  sent.edit();
  const handed = client.live[0];
  act(() => {
    handed.emitState("ready", null);
  });
  takeNewChatLaunchIds("draft-sent", HOST_ID, prestartLaunch({}));

  const typing = mountPrestartComposer(draftFor("draft-typing"));
  typing.edit();
  const held = client.live.find((session) => session !== handed);
  if (held === undefined) throw new Error("the second composer opened none");
  expect(handed.closed).toBe(false);
  expect(held.closed).toBe(false);
  return { handed, held, typing };
}

beforeEach(() => {
  pins.held = 0;
  client = new FakePrestartClient("bridge-client");
  installPrestartHost(HOST_ID, client, pins);
  signIn("alice@example.com", "user-alice");
  render(
    <EpicSessionLifecycleBridge>
      <div />
    </EpicSessionLifecycleBridge>,
  );
});

afterEach(() => {
  cleanup();
  clearPrestartHosts();
  useAuthStore.getState().setSignedOutUnclassified();
});

describe("the early agents at an identity change", () => {
  it("closes every stream on a user switch", () => {
    const { handed, held, typing } = openBothStreams();

    signIn("bob@example.com", "user-bob");

    expect(handed.closed).toBe(true);
    expect(held.closed).toBe(true);
    expect(typing.isEdited()).toBe(false);
    expect(pins.held).toBe(0);
  });

  it("closes every stream on sign-out", () => {
    const { handed, held } = openBothStreams();

    act(() => useAuthStore.getState().setSignedOut());

    expect(handed.closed).toBe(true);
    expect(held.closed).toBe(true);
    expect(pins.held).toBe(0);
  });
});
