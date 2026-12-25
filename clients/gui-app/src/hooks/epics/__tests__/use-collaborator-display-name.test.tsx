import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SharedTaskCollaboratorsContext,
  type SharedTaskCollaborators,
} from "@/hooks/epic/task-shared-reads-context";
import { useCollaboratorDisplayName } from "@/hooks/epics/use-collaborator-display-name";
import type { EpicCollaboratorView } from "@/hooks/epics/use-epic-collaborators-query";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import { useAuthStore } from "@/stores/auth/auth-store";

const EPIC_ID = "task-1";
const PERSON = "user-sam";
const ADDRESS = "someone@example.com";

/** What each place calls the person; a place without them is left out. */
interface Sources {
  readonly viewer?: string;
  readonly collaborator?: string;
  readonly member?: string;
}

function nameFrom(sources: Sources, epicId: string): string | null {
  const { viewer, collaborator, member } = sources;
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: viewer === undefined ? "user-viewer" : PERSON,
      userName: viewer ?? "Vera Viewer",
      email: "viewer@example.com",
    },
  });
  const rows = collaborator === undefined ? [] : [row(collaborator)];
  const people: SharedTaskCollaborators = {
    epicId,
    collaborators: {
      directUsers: rows,
      teams: [],
      ownerTeam: null,
      flatRows: rows,
    },
  };
  const queryClient = new QueryClient();
  const wrapper = (props: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <SharedTaskCollaboratorsContext value={people}>
        <PersonMembersContext
          value={(userId) =>
            userId === PERSON && member !== undefined
              ? { displayName: member, avatarUrl: null }
              : null
          }
        >
          {props.children}
        </PersonMembersContext>
      </SharedTaskCollaboratorsContext>
    </QueryClientProvider>
  );
  return renderHook(() => useCollaboratorDisplayName(epicId, PERSON), {
    wrapper,
  }).result.current;
}

function row(displayName: string): EpicCollaboratorView {
  return {
    key: `user:${PERSON}`,
    userId: PERSON,
    displayName,
    email: "",
    handle: "",
    avatarUrl: null,
    role: "editor",
    accessSource: "direct-user",
    teamId: null,
    teamName: null,
  };
}

describe("useCollaboratorDisplayName", () => {
  beforeEach(() => {
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  afterEach(() => {
    cleanup();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  it("names the signed-in person where no list has them", () => {
    expect(nameFrom({ viewer: "Sam Rivera" }, EPIC_ID)).toBe("Sam Rivera");
  });

  it("names a member of the team where the task's list has nobody", () => {
    expect(nameFrom({ member: "Sam Rivera" }, EPIC_ID)).toBe("Sam Rivera");
  });

  it("takes the task's name for a person before the team's", () => {
    expect(
      nameFrom({ collaborator: "Sam Rivera", member: "S. Rivera" }, EPIC_ID),
    ).toBe("Sam Rivera");
  });

  it("asks the team where the task's list only repeats the id", () => {
    expect(
      nameFrom({ collaborator: PERSON, member: "Sam Rivera" }, EPIC_ID),
    ).toBe("Sam Rivera");
  });

  it.each(["viewer", "collaborator", "member"] as const)(
    "never calls a person by an email address the %s record holds",
    (source) => {
      expect(nameFrom({ [source]: ADDRESS }, EPIC_ID)).toBeNull();
    },
  );

  it("names nobody without a task", () => {
    expect(nameFrom({ viewer: "Sam Rivera" }, "")).toBeNull();
  });
});
