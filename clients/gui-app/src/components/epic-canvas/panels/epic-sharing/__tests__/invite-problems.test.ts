import { describe, expect, it } from "vitest";
import type { QueuedInvite } from "@/lib/epic-invites";
import { inviteProblemsMessage } from "../invite-problems";

function emailInvite(identifier: string): QueuedInvite {
  return { identifier, identifierType: "email", role: "editor" };
}

function handleInvite(identifier: string): QueuedInvite {
  return { identifier, identifierType: "github_handle", role: "editor" };
}

describe("inviteProblemsMessage", () => {
  it("formats a single missed email, a single missed handle, or returns null when nothing failed", () => {
    expect(
      inviteProblemsMessage({
        missedInvites: [emailInvite("person@example.com")],
        unlistedInvites: [],
        failedInvites: [],
      }),
    ).toBe(
      "No Traycer account found for person@example.com. Check the address or ask them to sign up with it, then invite them again.",
    );

    expect(
      inviteProblemsMessage({
        missedInvites: [handleInvite("sam")],
        unlistedInvites: [],
        failedInvites: [],
      }),
    ).toBe("No match for @sam. Ask for their Traycer email.");

    expect(
      inviteProblemsMessage({
        missedInvites: [],
        unlistedInvites: [],
        failedInvites: [],
      }),
    ).toBeNull();
  });

  it("groups multiple missed emails and handles with commas, email sentence first", () => {
    expect(
      inviteProblemsMessage({
        missedInvites: [
          handleInvite("sam"),
          emailInvite("first@example.com"),
          handleInvite("alex"),
          emailInvite("second@example.com"),
        ],
        unlistedInvites: [],
        failedInvites: [],
      }),
    ).toBe(
      "No Traycer account found for first@example.com, second@example.com. Check the address or ask them to sign up with it, then invite them again. No match for @sam, @alex. Ask for their Traycer email.",
    );
  });

  it("formats unlisted and failed invites individually and joins all four categories in order", () => {
    expect(
      inviteProblemsMessage({
        missedInvites: [],
        unlistedInvites: [emailInvite("unlisted@example.com")],
        failedInvites: [],
      }),
    ).toBe("Check the address and whether they\u2019ve joined Traycer.");

    expect(
      inviteProblemsMessage({
        missedInvites: [],
        unlistedInvites: [],
        failedInvites: [emailInvite("fail@example.com"), handleInvite("pat")],
      }),
    ).toBe("Couldn't invite fail@example.com, @pat");

    expect(
      inviteProblemsMessage({
        missedInvites: [emailInvite("person@example.com"), handleInvite("sam")],
        unlistedInvites: [emailInvite("unlisted@example.com")],
        failedInvites: [emailInvite("fail@example.com")],
      }),
    ).toBe(
      "No Traycer account found for person@example.com. Check the address or ask them to sign up with it, then invite them again. No match for @sam. Ask for their Traycer email. Check the address and whether they\u2019ve joined Traycer. Couldn't invite fail@example.com",
    );
  });
});
