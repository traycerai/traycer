import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  DropdownMenu,
  DropdownMenuContent,
} from "@/components/ui/dropdown-menu";

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-a",
}));
vi.mock("../use-epic-open-deleted-artifacts", () => ({
  useEpicOpenDeletedArtifacts: () => () => undefined,
}));

import { DeletedArtifactsOpenMenuItem } from "../deleted-artifacts-open-menu-item";

const V2 = { major: 2, minor: 0 };

afterEach(() => {
  resetNegotiatedManifests();
});

function menu(separated: boolean) {
  render(
    <DropdownMenu open>
      <DropdownMenuContent>
        <DeletedArtifactsOpenMenuItem epicId="epic-1" separated={separated} />
      </DropdownMenuContent>
    </DropdownMenu>,
  );
  return screen.queryByTestId("epic-sidebar-more-open-deleted-artifacts");
}

describe("the Deleted artifacts menu item on a negotiated manifest", () => {
  it("is offered by a host that serves list, read and revive at 2.0 and no getBlob", () => {
    recordNegotiatedHostManifest("host-a", {
      "epic.deletedArtifacts.list": V2,
      "epic.deletedArtifacts.read": V2,
      "epic.deletedArtifacts.revive": V2,
    });

    expect(menu(true)).not.toBeNull();
    expect(screen.getByRole("separator")).toBeTruthy();
  });

  it("is hidden when the host cannot read a preview", () => {
    recordNegotiatedHostManifest("host-a", {
      "epic.deletedArtifacts.list": V2,
      "epic.deletedArtifacts.revive": V2,
    });

    expect(menu(true)).toBeNull();
    expect(screen.queryByRole("separator")).toBeNull();
  });
});
