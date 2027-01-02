import {
  isBlockingRefusal,
  type DirectoryResult,
} from "@traycer-clients/shared/host-client/ordered-directory";
import type { RegisteredHostList } from "@traycer-clients/shared/host-client/remote-fetcher";

// A query can outlive access to a single row. Keep the response's own
// lookup through structural sharing and optimistic sandbox updates.
export class ScopedRegisteredHosts {
  private visible: RegisteredHostList;

  constructor(
    private readonly response: RegisteredHostList,
    private readonly view: Pick<
      Extract<DirectoryResult, { kind: "complete" | "partial" }>,
      "lookup"
    >,
  ) {
    this.visible = response;
  }

  snapshot() {
    const hosts = this.response.hosts.filter(
      ({ hostId }) => this.view.lookup(hostId).kind === "present",
    );
    const blockedHosts = this.response.blockedHosts?.filter(({ hostId }) => {
      const decision = this.view.lookup(hostId);
      return decision.kind === "withheld" && isBlockingRefusal(decision.reason);
    });
    const prior = this.visible;
    if (
      hosts.length !== prior.hosts.length ||
      hosts.some((row, i) => row !== prior.hosts[i]) ||
      blockedHosts?.length !== prior.blockedHosts?.length ||
      blockedHosts?.some((row, i) => row !== prior.blockedHosts?.[i])
    )
      this.visible = { hosts, ...(blockedHosts ? { blockedHosts } : {}) };
    return this.visible;
  }

  get hosts() {
    return this.snapshot().hosts;
  }

  get blockedHosts() {
    return this.snapshot().blockedHosts;
  }

  mapHosts(
    update: (
      host: RegisteredHostList["hosts"][number],
    ) => RegisteredHostList["hosts"][number],
  ) {
    const hosts = this.response.hosts.map(update);
    if (hosts.every((host, i) => host === this.response.hosts[i]))
      return undefined;
    return new ScopedRegisteredHosts({ ...this.response, hosts }, this.view);
  }
}
