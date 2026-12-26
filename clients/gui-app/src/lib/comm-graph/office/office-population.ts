/**
 * WHO BELONGS TO WHOM, decided once for the whole office.
 *
 * Every view's plan, every team board and every directory row reads this one
 * answer. They have to: a floor that seats an agent in a team's room while the
 * board beside it counts that agent as a solo is not two opinions, it is a bug
 * with two symptoms.
 *
 * The shape is deliberately small - HQ, teams, solos, per host - because it is
 * the ONLY thing six different geometries can agree on. A tower storey, a
 * quiet stack row, a console tier and a city block are all just "a team" seen
 * from somewhere.
 *
 * Read literally, "a root's subtree is a team" makes a 309-agent epic with one
 * creator into ONE team, which leaves the Building view with an empty quiet
 * stack and the boards with nothing to say. So the split is one level finer: a
 * root's direct children are where teams begin, and its direct leaves - the
 * overwhelming majority in a triage-shaped epic - are solos.
 *
 * THE ANSWER DEPENDS ON THE AGENTS AND THE NAMED IDS, AND ON NOTHING ELSE. No
 * earlier answer is read, so one play position gives the same HQ, teams, rooms
 * and quiet stack whichever way it was reached. What must not change needlessly
 * is where a character SITS, and that is the plan's business: it seats people
 * around the desks they already have. A status never enters here at all; it
 * changes boards and lights.
 *
 * IT IS AN ANSWER ABOUT WHO IS THERE. An agent that a message still ahead will
 * bring has a desk kept for it and changes nothing else: it makes nobody a lead,
 * heads no office, and wakes no quiet team.
 */
import { compareByCreation } from "@/lib/comm-graph/office/office-layout";
import type { OfficeAgentInput } from "@/lib/comm-graph/office/office-types";

/**
 * Where an agent sits in the office's social order.
 *
 * - `hq` - the host's first-created root; it occupies HQ and leads no team.
 * - `team` - a member of exactly one team, the lead included.
 * - `solo` - everybody else: direct leaves, childless later roots, orphans,
 *   and members whose lead lives on another host.
 */
export type OfficeAgentClass = "hq" | "team" | "solo";

export interface OfficePopulationMember {
  readonly agentId: string;
  readonly hostId: string | null;
  readonly agentClass: OfficeAgentClass;
  /**
   * The team this agent is IN, for a `team` member. For a `solo` it is the
   * team whose accent it carries - a member stranded on another host keeps its
   * team's colour so the two read as one team across two buildings - and
   * `null` for a solo that belongs to no team at all.
   *
   * THIS IS THE ACCENT SOURCE. Read the colour from this field:
   * `members.get(id).agentClass` says whether the agent also sits in the room.
   */
  readonly teamId: string | null;
  /** There at this position, and not only given a desk to come to. */
  readonly shown: boolean;
  /**
   * A message of the picture names this agent, or for one who is not shown yet
   * a message just ahead does.
   */
  readonly named: boolean;
}

export interface OfficeTeam {
  /** The lead's agent id; a team is named by whoever leads it. */
  readonly teamId: string;
  readonly leadAgentId: string;
  readonly hostId: string | null;
  /**
   * The lead first, then the rest in creation order, with the ones who are not
   * shown yet. Only members on the team's OWN host: one that lives elsewhere is
   * a solo over there, and a room cannot seat somebody who is in another
   * building.
   */
  readonly memberAgentIds: ReadonlyArray<string>;
  /**
   * Any member who is there is named. A live team gets a room; any other goes to
   * the stack.
   */
  readonly live: boolean;
}

export interface OfficeHostPopulation {
  /** `null` is the "Unattributed" group: records that predate host binding. */
  readonly hostId: string | null;
  readonly hqAgentId: string | null;
  readonly teams: ReadonlyArray<OfficeTeam>;
  readonly solos: ReadonlyArray<OfficePopulationMember>;
}

export interface OfficePopulation {
  /** Host-id order with the hostless group last, exactly as floors stack. */
  readonly hosts: ReadonlyArray<OfficeHostPopulation>;
  readonly members: ReadonlyMap<string, OfficePopulationMember>;
  /** `null` for an id this partition has never seen. */
  classOf(agentId: string): OfficeAgentClass | null;
  /**
   * The team this agent belongs to, or `null` for one in no team. A stranded
   * solo gets the team it was split from, whose roster does not list it.
   */
  teamOf(agentId: string): OfficeTeam | null;
}

export interface OfficePopulationInput {
  /** Every agent with a place in the office, as the plan sees them. */
  readonly agents: ReadonlyArray<OfficeAgentInput>;
  /** The ones of `agents` who are there at the position. */
  readonly shownAgentIds: ReadonlySet<string>;
  /** The agents that the picture's messages name. */
  readonly namedAgentIds: ReadonlySet<string>;
  /** The agents that they or the messages just ahead of the position name. */
  readonly aheadAgentIds: ReadonlySet<string>;
}

/** The lineage, canonically ordered, with the roots picked out. */
interface Lineage {
  readonly byId: ReadonlyMap<string, OfficeAgentInput>;
  readonly ordered: ReadonlyArray<OfficeAgentInput>;
  readonly childrenByParent: ReadonlyMap<
    string,
    ReadonlyArray<OfficeAgentInput>
  >;
  /**
   * Agents with no parent AT ALL. Only these compete for HQ and for team
   * leadership: being unreachable is not the same as being in charge.
   */
  readonly trueRoots: ReadonlyArray<OfficeAgentInput>;
  /**
   * Agents whose parent is named but absent from the set (or is themselves).
   * They have nobody above them HERE, but that is a gap in what we can see,
   * not evidence of seniority - so they are solos, and so is everyone under
   * them, rather than a corner office built out of a missing record.
   */
  readonly orphans: ReadonlyArray<OfficeAgentInput>;
}

/** A class and a team, before the cross-host pass. */
interface Draft {
  agentClass: OfficeAgentClass;
  teamId: string | null;
}

/**
 * The lineage, with the two ways of having nobody above you kept APART.
 *
 * The floor plan folds them together - both open a cabin, because both need a
 * room - but the partition must not: "the first-created root is HQ" is a claim
 * about who started this epic, and an agent whose creator merely is not in the
 * set has told us nothing of the kind. Treating the two alike hands the corner
 * office to whichever record happens to be missing a parent.
 */
function buildLineage(agents: ReadonlyArray<OfficeAgentInput>): Lineage {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const ordered = [...agents].sort(compareByCreation);
  const childrenByParent = new Map<string, OfficeAgentInput[]>();
  const trueRoots: OfficeAgentInput[] = [];
  const orphans: OfficeAgentInput[] = [];
  for (const agent of ordered) {
    const parentId = agent.parentId;
    if (parentId === null) {
      trueRoots.push(agent);
      continue;
    }
    if (parentId === agent.id || !byId.has(parentId)) {
      orphans.push(agent);
      continue;
    }
    const siblings = childrenByParent.get(parentId);
    if (siblings === undefined) childrenByParent.set(parentId, [agent]);
    else siblings.push(agent);
  }
  return { byId, ordered, childrenByParent, trueRoots, orphans };
}

function childrenOf(
  lineage: Lineage,
  agentId: string,
): ReadonlyArray<OfficeAgentInput> {
  return lineage.childrenByParent.get(agentId) ?? [];
}

/**
 * One HQ per host: the first-created TRUE root that lives there. A host whose
 * agents are all somebody else's children has none, and says so - inventing an
 * HQ out of a middle manager would put a room's lead in the corner office.
 */
function hqIdsByHost(lineage: Lineage): ReadonlyMap<string, string> {
  const hqs = new Map<string, string>();
  for (const root of lineage.trueRoots) {
    const key = hostKey(root.hostId);
    if (hqs.has(key)) continue;
    hqs.set(key, root.id);
  }
  return hqs;
}

/**
 * A group key. `null` is a group of its own and needs a key no host id can
 * collide with: every named host's key is prefixed, so the bare word cannot be
 * produced by any host id at all.
 */
function hostKey(hostId: string | null): string {
  return hostId === null ? "unattributed" : `h:${hostId}`;
}

/**
 * Everyone under `rootId`, that agent included, given one draft.
 *
 * A team lead folds its whole subtree into its team; an orphan folds its whole
 * subtree into solos, because nobody under an agent we cannot place is any
 * more placeable than the agent itself.
 */
function foldSubtree(
  lineage: Lineage,
  rootId: string,
  drafts: Map<string, Draft>,
  draftOf: (agentId: string) => Draft,
): void {
  const pending: string[] = [rootId];
  while (pending.length > 0) {
    const currentId = pending.pop();
    if (currentId === undefined) continue;
    // A reparenting cycle names a child that is already somebody's; it keeps
    // the first team it was folded into rather than being claimed twice.
    if (drafts.has(currentId)) continue;
    drafts.set(currentId, draftOf(currentId));
    for (const child of childrenOf(lineage, currentId)) pending.push(child.id);
  }
}

function foldSubtreeIntoTeam(
  lineage: Lineage,
  leadId: string,
  drafts: Map<string, Draft>,
): void {
  foldSubtree(lineage, leadId, drafts, () => ({
    agentClass: "team",
    teamId: leadId,
  }));
}

function foldSubtreeAsSolos(
  lineage: Lineage,
  rootId: string,
  drafts: Map<string, Draft>,
): void {
  foldSubtree(lineage, rootId, drafts, () => ({
    agentClass: "solo",
    teamId: null,
  }));
}

/**
 * The topology alone: HQ, the teams that hang off it, the later roots that
 * lead their own, and the solos left over.
 */
function draftClasses(
  lineage: Lineage,
  hqs: ReadonlyMap<string, string>,
): Map<string, Draft> {
  const drafts = new Map<string, Draft>();
  for (const root of lineage.trueRoots) {
    if (drafts.has(root.id)) continue;
    if (hqs.get(hostKey(root.hostId)) !== root.id) {
      // A second or later root is a team in its own right when it has anybody
      // to lead, and a solo when it does not.
      if (childrenOf(lineage, root.id).length === 0) {
        drafts.set(root.id, { agentClass: "solo", teamId: null });
        continue;
      }
      foldSubtreeIntoTeam(lineage, root.id, drafts);
      continue;
    }
    drafts.set(root.id, { agentClass: "hq", teamId: null });
    for (const child of childrenOf(lineage, root.id)) {
      if (drafts.has(child.id)) continue;
      if (childrenOf(lineage, child.id).length === 0) {
        drafts.set(child.id, { agentClass: "solo", teamId: null });
        continue;
      }
      foldSubtreeIntoTeam(lineage, child.id, drafts);
    }
  }
  // An orphan and everyone below it: solos. Run after the true roots so that a
  // subtree already claimed by a real team keeps that team.
  for (const orphan of lineage.orphans) {
    if (drafts.has(orphan.id)) continue;
    foldSubtreeAsSolos(lineage, orphan.id, drafts);
  }
  // A reparenting cycle has no root to be reached from. Its agents are solos
  // rather than absent: an odd reading of the org beats a missing desk.
  for (const agent of lineage.ordered) {
    if (drafts.has(agent.id)) continue;
    drafts.set(agent.id, { agentClass: "solo", teamId: null });
  }
  return drafts;
}

/**
 * A member whose lead is in another building cannot sit in that lead's room,
 * so it becomes a solo where it actually lives - keeping the team id, which is
 * what the accent is drawn from.
 */
function strandCrossHostMembers(
  lineage: Lineage,
  drafts: ReadonlyMap<string, Draft>,
): void {
  for (const agent of lineage.ordered) {
    const draft = drafts.get(agent.id);
    if (draft === undefined || draft.teamId === null) continue;
    if (lineage.byId.get(draft.teamId)?.hostId === agent.hostId) continue;
    draft.agentClass = "solo";
  }
}

/**
 * A desk for each agent who is not shown yet, beside its team where it comes to
 * one that is there. Nobody else's draft changes for it.
 */
function draftArrivals(
  agents: ReadonlyArray<OfficeAgentInput>,
  shown: ReadonlyMap<string, Draft>,
): ReadonlyMap<string, Draft> {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const drafts = new Map(shown);
  for (const agent of agents) {
    if (shown.has(agent.id)) continue;
    const teamId = teamAbove(agent, byId, shown);
    const inItsBuilding =
      teamId !== null && byId.get(teamId)?.hostId === agent.hostId;
    drafts.set(agent.id, {
      agentClass: inItsBuilding ? "team" : "solo",
      teamId,
    });
  }
  return drafts;
}

/** The team of the nearest agent above this one who is there. */
function teamAbove(
  agent: OfficeAgentInput,
  byId: ReadonlyMap<string, OfficeAgentInput>,
  shown: ReadonlyMap<string, Draft>,
): string | null {
  // Reparenting can leave a cycle, which has nobody shown on it to stop at.
  const passed = new Set<string>();
  let { parentId } = agent;
  while (parentId !== null && !passed.has(parentId)) {
    const draft = shown.get(parentId);
    if (draft !== undefined) return draft.teamId;
    passed.add(parentId);
    parentId = byId.get(parentId)?.parentId ?? null;
  }
  return null;
}

interface HostGroup {
  readonly key: string;
  readonly hostId: string | null;
}

/** Host-id order with the hostless group last: exactly how storeys stack. */
function orderedHostKeys(
  agents: ReadonlyArray<OfficeAgentInput>,
): ReadonlyArray<HostGroup> {
  const named = new Set<string>();
  let hostless = false;
  for (const agent of agents) {
    if (agent.hostId === null) hostless = true;
    else named.add(agent.hostId);
  }
  const groups: HostGroup[] = [];
  for (const hostId of Array.from(named).sort()) {
    groups.push({ key: hostKey(hostId), hostId });
  }
  if (hostless) groups.push({ key: hostKey(null), hostId: null });
  return groups;
}

/** The drafts as members, in creation order. */
function sealMembers(
  input: OfficePopulationInput,
  drafts: ReadonlyMap<string, Draft>,
): ReadonlyMap<string, OfficePopulationMember> {
  const members = new Map<string, OfficePopulationMember>();
  for (const agent of [...input.agents].sort(compareByCreation)) {
    const draft = drafts.get(agent.id);
    if (draft === undefined) continue;
    const shown = input.shownAgentIds.has(agent.id);
    members.set(agent.id, {
      agentId: agent.id,
      hostId: agent.hostId,
      agentClass: draft.agentClass,
      teamId: draft.teamId,
      shown,
      named: (shown ? input.namedAgentIds : input.aheadAgentIds).has(agent.id),
    });
  }
  return members;
}

/**
 * HQ, teams and solos for every host, from the agents who are there, with a
 * place for each of the others that every plan is given.
 */
export function partitionOfficePopulation(
  input: OfficePopulationInput,
): OfficePopulation {
  const lineage = buildLineage(
    input.agents.filter((agent) => input.shownAgentIds.has(agent.id)),
  );
  const hqs = hqIdsByHost(lineage);
  const drafts = draftClasses(lineage, hqs);
  strandCrossHostMembers(lineage, drafts);
  const members = sealMembers(input, draftArrivals(input.agents, drafts));
  const teamsById = buildTeams(members);
  const hosts: OfficeHostPopulation[] = [];
  for (const group of orderedHostKeys(input.agents)) {
    const onHost = (hostId: string | null): boolean =>
      hostKey(hostId) === group.key;
    hosts.push({
      hostId: group.hostId,
      hqAgentId: hqs.get(group.key) ?? null,
      teams: Array.from(teamsById.values()).filter((team) =>
        onHost(team.hostId),
      ),
      solos: Array.from(members.values()).filter(
        (member) => member.agentClass === "solo" && onHost(member.hostId),
      ),
    });
  }

  return populationOf(hosts, members);
}

function populationOf(
  hosts: ReadonlyArray<OfficeHostPopulation>,
  members: ReadonlyMap<string, OfficePopulationMember>,
): OfficePopulation {
  const teamsById = new Map(
    hosts
      .flatMap((host) => host.teams)
      .map((team): [string, OfficeTeam] => [team.teamId, team]),
  );
  return {
    hosts,
    members,
    classOf: (agentId) => members.get(agentId)?.agentClass ?? null,
    teamOf: (agentId) => {
      const teamId = members.get(agentId)?.teamId;
      if (teamId === undefined || teamId === null) return null;
      return teamsById.get(teamId) ?? null;
    },
  };
}

/**
 * The buildings that somebody is in now, without anybody who is still to come.
 * The very same ones where nobody is.
 */
export function officeHostsNow({
  hosts,
  members,
}: OfficePopulation): ReadonlyArray<OfficeHostPopulation> {
  const isShown = (agentId: string): boolean =>
    members.get(agentId)?.shown === true;
  if ([...members.keys()].every(isShown)) return hosts;
  return hosts
    .map((host) => ({
      ...host,
      teams: host.teams.map((team) => ({
        ...team,
        memberAgentIds: team.memberAgentIds.filter(isShown),
      })),
      solos: host.solos.filter((member) => member.shown),
    }))
    .filter(
      ({ hqAgentId, solos, teams }) =>
        hqAgentId !== null || solos.length + teams.length > 0,
    );
}

/**
 * The office as it is without anybody who is still to come. The very same one
 * where nobody is.
 */
export function officePopulationNow(
  population: OfficePopulation,
): OfficePopulation {
  const hosts = officeHostsNow(population);
  if (hosts === population.hosts) return population;
  return populationOf(
    hosts,
    new Map([...population.members].filter(([, member]) => member.shown)),
  );
}

/**
 * The teams in their leads' creation order, each roster led by its lead and
 * otherwise in creation order. A lead always sits in the team it leads, so
 * every team has one.
 */
function buildTeams(
  members: ReadonlyMap<string, OfficePopulationMember>,
): ReadonlyMap<string, OfficeTeam> {
  const rosters = new Map<string, string[]>();
  // The leads first: a member's record can be older than its own lead's.
  for (const member of members.values()) {
    if (member.teamId === member.agentId) {
      rosters.set(member.agentId, [member.agentId]);
    }
  }
  for (const member of members.values()) {
    if (member.agentClass !== "team" || member.teamId === null) continue;
    if (member.teamId === member.agentId) continue;
    rosters.get(member.teamId)?.push(member.agentId);
  }
  const teams = new Map<string, OfficeTeam>();
  for (const [teamId, memberAgentIds] of rosters) {
    teams.set(teamId, {
      teamId,
      leadAgentId: teamId,
      hostId: members.get(teamId)?.hostId ?? null,
      memberAgentIds,
      live: memberAgentIds.some((id) => {
        const member = members.get(id);
        return member?.shown === true && member.named;
      }),
    });
  }
  return teams;
}
