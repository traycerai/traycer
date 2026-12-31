import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import { TaskListSectionHeading } from "../task-list-section-heading";

/**
 * A computer's group heading says, beside the computer's name, how its
 * connection stands: the footer's own words, read from that computer's lease.
 */

const HOST_ID = "host-b";
const OTHER_ID = "host-other";

const FLEET = [HOST_ID, OTHER_ID].map((hostId) => ({
  hostId,
  kind: "remote" as const,
  teamOwned: false,
  route: "relay" as const,
}));

/**
 * The real selection authority over a fleet of two computers, read as the app
 * reads it. Each case drives it to a lease of `HOST_ID` and says which, so a
 * change in how the authority words its leases shows up here first.
 */
function authority(): SelectionAuthorityFixture {
  return mountTestSelectionAuthority({ hosts: FLEET, pool: "disabled" });
}

function leaseStatusOf(
  fixture: SelectionAuthorityFixture,
  hostId: string,
): string | undefined {
  return fixture.snapshot().leases.find((lease) => lease.hostId === hostId)
    ?.status;
}

function word(): string | null {
  return (
    screen.queryByTestId("task-list-section-host-word")?.textContent ?? null
  );
}

afterEach(() => {
  cleanup();
});

describe("TaskListSectionHeading", () => {
  it("says Update required for an incompatible 1.x computer", () => {
    const fixture = authority();
    act(() => {
      fixture.reportIncompatible(HOST_ID, {
        code: "PROTOCOL_MAJOR_MISMATCH",
        hostVersion: "1.5.4",
        minSupportedVersion: "2.0.0",
        clientCompatibility: null,
      });
    });
    render(
      <TaskListSectionHeading
        heading={{ title: "My Mac", kind: "local", hostId: HOST_ID }}
        count={2}
      />,
    );
    expect(word()).toBe("Update required");
  });

  it("says Unavailable under the computer's name while its lease is dead", () => {
    const fixture = authority();
    act(() => {
      fixture.goCold(HOST_ID);
    });
    expect(leaseStatusOf(fixture, HOST_ID)).toBe("dead");
    render(
      <TaskListSectionHeading
        heading={{ title: "My Mac", kind: "local", hostId: HOST_ID }}
        count={2}
      />,
    );

    expect(screen.getByText("My Mac")).toBeTruthy();
    expect(word()).toBe("Unavailable");
  });

  it("draws the computer's state on a line of its own under the name and the count, so a narrow list keeps the name", () => {
    const fixture = authority();
    act(() => {
      fixture.goCold(HOST_ID);
    });
    render(
      <TaskListSectionHeading
        heading={{ title: "My Mac", kind: "local", hostId: HOST_ID }}
        count={2}
      />,
    );

    const name = screen.getByText("My Mac");
    const count = screen.getByText("2");
    const state = screen.getByTestId("task-list-section-host-word");
    // The name and the count share a row; the state is not in that row.
    const nameRow = count.parentElement;
    expect(nameRow?.contains(name)).toBe(true);
    expect(nameRow?.contains(state)).toBe(false);
    expect(
      name.compareDocumentPosition(state) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it("says Connecting while its lease is connecting", () => {
    const fixture = authority();
    expect(leaseStatusOf(fixture, HOST_ID)).toBe("connecting");
    render(
      <TaskListSectionHeading
        heading={{ title: "My Mac", kind: "local", hostId: HOST_ID }}
        count={2}
      />,
    );

    expect(word()).toBe("Connecting");
  });

  it("says Connecting while its host is expected back from a restart", () => {
    const fixture = authority();
    act(() => {
      fixture.connectComputer(HOST_ID);
      fixture.expectRestart(HOST_ID);
    });
    expect(leaseStatusOf(fixture, HOST_ID)).toBe("restarting-expected");
    render(
      <TaskListSectionHeading
        heading={{ title: "My Mac", kind: "local", hostId: HOST_ID }}
        count={2}
      />,
    );

    expect(word()).toBe("Connecting");
  });

  it("says nothing while its lease is ready", () => {
    const fixture = authority();
    act(() => {
      fixture.connectComputer(HOST_ID);
    });
    expect(leaseStatusOf(fixture, HOST_ID)).toBe("ready");
    render(
      <TaskListSectionHeading
        heading={{ title: "My Mac", kind: "local", hostId: HOST_ID }}
        count={2}
      />,
    );

    expect(screen.getByText("My Mac")).toBeTruthy();
    expect(word()).toBeNull();
  });

  it("follows the lease as it moves", () => {
    const fixture = authority();
    act(() => {
      fixture.goCold(HOST_ID);
    });
    render(
      <TaskListSectionHeading
        heading={{ title: "My Mac", kind: "local", hostId: HOST_ID }}
        count={2}
      />,
    );
    expect(word()).toBe("Unavailable");

    act(() => {
      fixture.connectComputer(HOST_ID);
    });
    expect(word()).toBeNull();
  });

  it("names how many tabs the group holds, for a screen reader as words", () => {
    render(
      <TaskListSectionHeading
        heading={{ title: "Personal", kind: "personal", hostId: null }}
        count={3}
      />,
    );

    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByText("Personal, 3")).toBeTruthy();
  });

  it("names a computer's group the host cannot answer for as one phrase: its name, its count, then why", () => {
    const fixture = authority();
    act(() => {
      fixture.goCold(HOST_ID);
    });
    render(
      <TaskListSectionHeading
        heading={{ title: "My Mac", kind: "local", hostId: HOST_ID }}
        count={2}
      />,
    );

    expect(screen.getByText("My Mac, 2, Unavailable")).toBeTruthy();
  });

  it("names a computer's group that answers as its name and count alone", () => {
    const fixture = authority();
    act(() => {
      fixture.connectComputer(HOST_ID);
    });
    render(
      <TaskListSectionHeading
        heading={{ title: "My Mac", kind: "local", hostId: HOST_ID }}
        count={2}
      />,
    );

    expect(screen.getByText("My Mac, 2")).toBeTruthy();
  });

  it("says nothing for a group that is no computer's, whatever the leases say", () => {
    const fixture = authority();
    act(() => {
      fixture.goCold(HOST_ID);
    });
    render(
      <TaskListSectionHeading
        heading={{ title: "Personal", kind: "personal", hostId: null }}
        count={2}
      />,
    );

    expect(screen.getByText("Personal")).toBeTruthy();
    expect(word()).toBeNull();
  });

  it("reads the lease of its own computer, not another's", () => {
    const fixture = authority();
    act(() => {
      fixture.connectComputer(HOST_ID);
      fixture.goCold(OTHER_ID);
    });
    render(
      <TaskListSectionHeading
        heading={{ title: "My Mac", kind: "local", hostId: HOST_ID }}
        count={2}
      />,
    );

    expect(word()).toBeNull();
  });

  it.each([
    { title: "Factories", kind: "factories" as const },
    { title: "Tasks", kind: "tasks" as const },
  ])("uses the $kind section heading and spoken count", ({ title, kind }) => {
    render(
      <TaskListSectionHeading
        heading={{ title, kind, hostId: null }}
        count={4}
      />,
    );

    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText("4")).toBeTruthy();
    expect(screen.getByText(`${title}, 4`)).toBeTruthy();
  });
});
