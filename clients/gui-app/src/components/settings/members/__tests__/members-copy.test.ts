import { describe, expect, it } from "vitest";
import {
  roleChangeBody,
  roleChangeConfirmLabel,
  roleChangeTitle,
  inviteSentBody,
  roleChangeAsksFirst,
  legacyRoleNotice,
  memberDetailLine,
  memberRemovedToastBody,
  memberRowTitle,
  removePreviewTitle,
  seeButNotChangeLine,
} from "@/components/settings/members/copy";
import type { MembersListMember } from "@/components/settings/members/types";

describe("inviteSentBody", () => {
  it.each([
    ["admin", "an admin"],
    ["editor", "an editor"],
    ["viewer", "a viewer"],
  ] as const)("names a %s with its article", (role, phrase) => {
    expect(inviteSentBody("sam@acme.test", "Acme", role)).toBe(
      `We emailed sam@acme.test. They join Acme as ${phrase} when they accept.`,
    );
  });
});

function member(overrides: Partial<MembersListMember>): MembersListMember {
  return {
    userId: "u-1",
    displayName: "Priya Rao",
    email: "priya@acme.test",
    effectiveRole: "editor",
    linkedPlan: false,
    inviteState: "accepted",
    invitedAddress: null,
    ...overrides,
  };
}

/** NEW-154-2: the row, the preview and the toast call one person one name. */
describe("one name everywhere", () => {
  it("names the row by name with the email on its sub-line", () => {
    const row = member({});
    expect(memberRowTitle(row, false)).toBe("Priya Rao");
    expect(
      memberDetailLine(row, {
        isSelf: false,
        isLastAdmin: false,
        viewerIsAdmin: true,
      }),
    ).toBe("priya@acme.test");
  });

  it("lets the email stand in as the name only when the person has none", () => {
    const row = member({ displayName: null });
    expect(memberRowTitle(row, false)).toBe("priya@acme.test");
    expect(
      memberDetailLine(row, {
        isSelf: false,
        isLastAdmin: false,
        viewerIsAdmin: true,
      }),
    ).toBe("");
    expect(
      removePreviewTitle("priya@acme.test", "priya@acme.test", "Acme"),
    ).toBe("Remove priya@acme.test from Acme");
  });

  it("names the preview by name with the email beside it", () => {
    expect(removePreviewTitle("Priya Rao", "priya@acme.test", "Acme")).toBe(
      "Remove Priya Rao (priya@acme.test) from Acme",
    );
  });

  // The toast's own title and raising are asserted through MembersView; what
  // belongs here is that its body uses the same one name.
  it("names the toast body by the same name", () => {
    expect(memberRemovedToastBody("Priya Rao", "Acme")).toBe(
      "Priya Rao is no longer in Acme.",
    );
  });
});

/** NEW-154-26: the roles notice says whether anyone's access actually changed. */
describe("legacyRoleNotice", () => {
  it("says every member already could edit when nobody gained editing", () => {
    expect(legacyRoleNotice("Acme", [])).toBe(
      "With this update every existing member can edit Acme's settings, as each one already could. Set a role beside each name to change that.",
    );
  });

  it("names the one person who gained editing", () => {
    expect(legacyRoleNotice("Acme", ["Priya"])).toBe(
      "With this update every existing member can edit Acme's settings. Priya can now edit. Set a role beside each name to change that.",
    );
  });

  it("joins two and three names who gained editing", () => {
    expect(legacyRoleNotice("Acme", ["Priya", "Grace"])).toContain(
      "Priya and Grace can now edit.",
    );
    expect(legacyRoleNotice("Acme", ["Priya", "Grace", "Ada"])).toContain(
      "Priya, Grace and Ada can now edit.",
    );
  });
});

/** A lower role and the admin role are confirmed; other promotions are not. */
describe("role changes that need a confirm", () => {
  it("treats admin to editor as a demotion", () => {
    expect(roleChangeAsksFirst("admin", "editor")).toBe(true);
  });

  it.each([
    ["editor", "admin"],
    ["viewer", "admin"],
    ["editor", "viewer"],
  ] as const)("asks before %s to %s", (from, to) => {
    expect(roleChangeAsksFirst(from, to)).toBe(true);
  });

  it.each([
    ["editor", "editor"],
    ["admin", "admin"],
    ["viewer", "editor"],
  ] as const)("does not ask about %s to %s", (from, to) => {
    expect(roleChangeAsksFirst(from, to)).toBe(false);
  });

  it("says a viewer made admin also gains the settings", () => {
    const fromEditor = roleChangeBody("Priya", "Acme", "editor", "admin");
    expect(fromEditor).toBe(
      "Priya will be able to invite and remove people and change everyone's role, including yours.",
    );
    expect(roleChangeBody("Priya", "Acme", "viewer", "admin")).toBe(
      `${fromEditor} They will also be able to change Acme's settings.`,
    );
  });

  it("asks the question with the role being given", () => {
    expect(roleChangeTitle("Priya", "Acme", "editor")).toBe(
      "Change Priya's role in Acme to editor?",
    );
    expect(roleChangeTitle("Priya", "Acme", "viewer")).toBe(
      "Change Priya's role in Acme to viewer?",
    );
  });

  it("says what an editor loses on the way to viewer", () => {
    expect(roleChangeBody("Priya", "Acme", "editor", "viewer")).toBe(
      "Priya can no longer change Acme's settings. They can still see them.",
    );
  });

  it("says both losses when an admin goes straight to viewer", () => {
    expect(roleChangeBody("Priya", "Acme", "admin", "viewer")).toBe(
      "Priya can no longer invite people or change roles. Priya can no longer change Acme's settings. They can still see them.",
    );
  });

  it("says what an admin loses on the way to editor", () => {
    expect(roleChangeBody("Priya", "Acme", "admin", "editor")).toBe(
      "Priya can no longer invite people or change roles.",
    );
  });

  it("names the role on the button", () => {
    expect(roleChangeConfirmLabel("editor")).toBe("Change to editor");
    expect(roleChangeConfirmLabel("viewer")).toBe("Change to viewer");
  });
});

/** NEW-154-24: one standing line for a read-only configuration, on every page. */
describe("seeButNotChangeLine", () => {
  it("says what the reader can and cannot do", () => {
    expect(seeButNotChangeLine("Acme")).toBe(
      "You can see Acme's settings but not change them.",
    );
  });
});
