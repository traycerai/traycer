import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { epicPinDispatchAdmitted } from "@/hooks/epic/use-epic-set-pinned-mutation";
import { useAuthStore } from "@/stores/auth/auth-store";

// Without cloud authorization, pinning requires local home and a host that
// negotiated epic.setPinned 1.1 support. Check the named host first, then
// fall back to the window only if the caller named none.

const PROFILE = { userId: "user-1", userName: "U", email: "u@example.com" };
const CONTEXT = { userId: "user-1", username: "U" };
const HOST_ID = "host-pin-admission";
// The two-host pair for the precedence rows at the end. Distinct values, because
// every "the epic's host, not the window's" claim is vacuous if they collapse.
const OWNING_HOST_ID = "host-owning-the-epic";
const WINDOW_HOST_ID = "host-the-window-follows";

function withheldVerdict(): void {
  useAuthStore.getState().setUnverifiedSession(PROFILE, CONTEXT);
}

function heldVerdict(): void {
  useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
}

function negotiate(version: { major: number; minor: number }): void {
  recordNegotiatedHostManifest(HOST_ID, { "epic.setPinned": version });
}

afterEach(() => {
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
});

describe("epicPinDispatchAdmitted", () => {
  beforeEach(() => {
    withheldVerdict();
  });

  it("admits a local-homed epic on a @1.1 host with the verdict withheld", () => {
    negotiate({ major: 1, minor: 1 });

    expect(
      epicPinDispatchAdmitted(
        { epicId: "e1", pinned: true, isLocalHome: true, hostId: null },
        HOST_ID,
      ),
    ).toBe(true);
  });

  it("admits a local-homed epic on a @1.1 host with the verdict held", () => {
    negotiate({ major: 1, minor: 1 });
    heldVerdict();

    expect(
      epicPinDispatchAdmitted(
        { epicId: "e1", pinned: true, isLocalHome: true, hostId: null },
        HOST_ID,
      ),
    ).toBe(true);
  });

  it("refuses a local-homed epic on a @1.0 host with the verdict withheld - isLocalHome alone is not enough", () => {
    negotiate({ major: 1, minor: 0 });

    expect(
      epicPinDispatchAdmitted(
        { epicId: "e1", pinned: true, isLocalHome: true, hostId: null },
        HOST_ID,
      ),
    ).toBe(false);
  });

  it("fails closed when the host never negotiated epic.setPinned at all", () => {
    // No `recordNegotiatedHostManifest` call at all: the registry has no
    // handshake for this host, so `readNegotiatedMethodVersion` answers
    // `null` (unknown) rather than a version - the "unknown" and "absent"
    // arms both land on the cloud gate, which is withheld here.
    expect(
      epicPinDispatchAdmitted(
        { epicId: "e1", pinned: true, isLocalHome: true, hostId: null },
        HOST_ID,
      ),
    ).toBe(false);
  });

  it("fails closed when the host completed a handshake but did not advertise epic.setPinned", () => {
    recordNegotiatedHostManifest(HOST_ID, {});

    expect(
      epicPinDispatchAdmitted(
        { epicId: "e1", pinned: true, isLocalHome: true, hostId: null },
        HOST_ID,
      ),
    ).toBe(false);
  });

  it("refuses a local-homed epic with a null host id, verdict withheld - the negotiation has nothing to read", () => {
    negotiate({ major: 1, minor: 1 });

    expect(
      epicPinDispatchAdmitted(
        { epicId: "e1", pinned: true, isLocalHome: true, hostId: null },
        null,
      ),
    ).toBe(false);
  });

  it("refuses a cloud-homed epic with the verdict withheld, even on a @1.1 host - the negotiation alone is not enough", () => {
    negotiate({ major: 1, minor: 1 });

    expect(
      epicPinDispatchAdmitted(
        { epicId: "e1", pinned: true, isLocalHome: false, hostId: null },
        HOST_ID,
      ),
    ).toBe(false);
  });

  it("admits a cloud-homed epic once the verdict is held", () => {
    heldVerdict();

    expect(
      epicPinDispatchAdmitted(
        { epicId: "e1", pinned: true, isLocalHome: false, hostId: null },
        HOST_ID,
      ),
    ).toBe(true);
  });

  it("asks about the EPIC's host when the variables name one, not the window's", () => {
    useAuthStore.getState().setUnverifiedSession(PROFILE, CONTEXT);
    recordNegotiatedHostManifest(OWNING_HOST_ID, {
      "epic.setPinned": { major: 1, minor: 1 },
    });
    recordNegotiatedHostManifest(WINDOW_HOST_ID, {
      "epic.setPinned": { major: 1, minor: 0 },
    });

    expect(
      epicPinDispatchAdmitted(
        {
          epicId: "e1",
          pinned: true,
          isLocalHome: true,
          hostId: OWNING_HOST_ID,
        },
        WINDOW_HOST_ID,
      ),
    ).toBe(true);
  });

  it("refuses when the NAMED host is the one that cannot serve it", () => {
    // A legacy host falls through to cloud, where a local epic has no row.
    useAuthStore.getState().setUnverifiedSession(PROFILE, CONTEXT);
    recordNegotiatedHostManifest(OWNING_HOST_ID, {
      "epic.setPinned": { major: 1, minor: 0 },
    });
    recordNegotiatedHostManifest(WINDOW_HOST_ID, {
      "epic.setPinned": { major: 1, minor: 1 },
    });

    expect(
      epicPinDispatchAdmitted(
        {
          epicId: "e1",
          pinned: true,
          isLocalHome: true,
          hostId: OWNING_HOST_ID,
        },
        WINDOW_HOST_ID,
      ),
    ).toBe(false);
  });
});
