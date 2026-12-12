import type { HostInstance, ReleasedHostMemory } from "./released-sign-on";

type Session = { readonly isRetired: boolean };
type Hosts = Pick<ReleasedHostMemory, "isCurrent">;

interface TaskContextSource {
  readonly session: WeakRef<Session>;
  readonly owner: WeakRef<HostInstance>;
  readonly hosts: WeakRef<Hosts>;
}

// Only the local multiplexed unary transport can vouch for a reply. A
// stream reconnect elsewhere on the host does not retire its unary socket.
// Neither the cache nor a projected answer should keep a transport alive.
const sources = new WeakMap<object, TaskContextSource>();

export function noteTaskContextSource(
  response: object,
  session: Session,
  owner: HostInstance,
  hosts: Hosts,
): void {
  sources.set(response, {
    session: new WeakRef(session),
    owner: new WeakRef(owner),
    hosts: new WeakRef(hosts),
  });
}

/** Follow a reply into a single-task projection or a structurally shared result. */
export function copyTaskContextSource(response: object, target: object): void {
  const source = sources.get(response);
  if (source === undefined) sources.delete(target);
  else sources.set(target, source);
}

export function taskContextSourceIsCurrent(
  response: object,
  hostId: string,
): boolean {
  const source = sources.get(response);
  const owner = source?.owner.deref();
  return (
    owner !== undefined &&
    owner.hostId === hostId &&
    source?.session.deref()?.isRetired === false &&
    source.hosts.deref()?.isCurrent(owner) === true
  );
}
