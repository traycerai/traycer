export const CONNECT_FAILED_LINE = "Couldn't connect.";
const SETUP_TIME =
  "Teams is still setting up this bot. This can take a few hours.";

/** Visible words of a bot's Teams row, its list of teams and its Remove. */
export const TEAMS_ROW_COPY = {
  adding: (name: string) => `Adding @${name}`,
  cancelling: "Cancelling…",
  setupTime: SETUP_TIME,
  setupWait: `${SETUP_TIME} Traycer tells you when it's ready.`,
  stillAdding: (name: string, teams: readonly string[]) =>
    `Still adding @${name} to ${teams.length === 1 ? teams[0] : `${teams.length.toLocaleString()} teams`}.`,
  noTeamYet: "Not in a team yet",
  approvedForTeams: "Approved for Teams",
  approvedNoTeamYet: "Approved for Teams · not in a team yet",
  chooseTeams: "Choose teams",
  waitingForGlobalAdmin: "Waiting for a Global admin",
  waitingForApproval: "Waiting for approval",
  waitingForTeamsAdmin: "Waiting for a Teams admin",
  requestTurnedDown: "Request turned down",
  turnedDown: "A Teams admin turned this down.",
  lessAccess: "Ask for less access",
  sendAgain: "Send again",
  tryAgain: "Try again",
  approved: "Approved",
  signInToChooseTeams: "Sign in to choose teams",
  signInToAdd: (name: string) => `Sign in to add @${name}`,
  signInAgain: "Sign in again",
  stillHasToSignIn: (name: string | null) =>
    `Approved · ${name ?? "the admin"} still has to sign in`,
  signInEnded: (name: string | null) =>
    name === null ? "The sign-in ended." : `${name}'s sign-in ended.`,
  customAppsOff: (organization: string | null) =>
    `${organization ?? "Your organization"} blocks custom apps in Teams.`,
  accountCannotAdd: (name: string | null) =>
    `${name ?? "This account"} can't add apps to Teams.`,
  inNoTeam: (name: string | null) =>
    `${name ?? "This account"} isn't in any team.`,
  useAnotherAccount: "Use another account",
  nameTooLong: (limit: number) => `Teams allows ${String(limit)} letters.`,
  rename: "Rename",
  canConnect: (name: string) => `${name} can connect Teams`,
  approvedSoon: "Approved · Teams can take hours to show it",
  canTakeHours: "Teams can take hours to show it",
  changeAsked: (name: string) => `@${name} · new name waits for a Teams admin`,
  stillShows: (name: string) => `Teams still shows @${name}`,
  notIn: (name: string, teams: string) =>
    `@${name} can't answer in ${teams} yet`,
  everythingInOne: (place: string) => `everything in ${place}`,
  everythingInMany: (count: number) =>
    `everything in ${count.toLocaleString()} channels`,
  mentionsOnly: "mentions only",
  mentionsOnlyTeam: "Mentions only",
  mentionsOnlyInOne: (team: string) => `mentions only in ${team}`,
  mentionsOnlyInMany: (count: number) =>
    `mentions only in ${count.toLocaleString()} teams`,
  removedInTeams: "Removed in Teams · comes back with no teams",
  addAgain: "Add again",
  addToTeams: "Add to Teams",
  addToTeam: "Add to a team",
  addToAnotherTeam: "Add to another team",
  openInTeams: "Open in Teams",
  copyName: (name: string) => `Copy @${name}`,
  changeTeams: "Change teams",
  remove: "Remove from Teams",
  removeTitle: (name: string) => `Remove @${name} from Teams?`,
  removeAll: (teams: string) =>
    `It leaves ${teams}. Added again, it starts with no teams.`,
  removeStops: (teams: string) =>
    `It stops answering in ${teams}. Its app stays there until an admin deletes it.`,
  removeAppStays: "Its app stays in Teams until an admin deletes it.",
  addTo: (name: string) => `Add @${name} to`,
  teamsWith: (name: string) => `Teams with @${name}`,
  search: "Search teams",
  add: "Add",
  addingTeam: "Adding",
  noMatch: (name: string | null) =>
    `${name ?? "This account"} isn't in a team with that name.`,
  teamsFailed: "Couldn't load teams.",
  loadFailed: "Couldn't load.",
  changeFailed: "Couldn't change Teams. Try again.",
  retry: "Retry",
} as const;
