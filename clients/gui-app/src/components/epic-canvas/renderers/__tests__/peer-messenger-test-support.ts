import type { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type {
  HostRequestOptions,
  IHostMessenger,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";

/** Answers each request on the peer its authority names, so a tuple one
 *  computer holds is never answered by another. */
export class PeerMessenger implements IHostMessenger<HostRpcRegistry> {
  private readonly peers = new Map<
    string,
    MockHostMessenger<HostRpcRegistry>
  >();

  addPeer(hostId: string, peer: MockHostMessenger<HostRpcRegistry>): void {
    this.peers.set(hostId, peer);
  }

  request<Method extends keyof HostRpcRegistry & string>(
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
    return this.peerFor(options).request(method, params, options);
  }

  requestWithResponseTimeout<Method extends keyof HostRpcRegistry & string>(
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
    responseTimeoutMs: number,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
    return this.peerFor(options).requestWithResponseTimeout(
      method,
      params,
      responseTimeoutMs,
      options,
    );
  }

  private peerFor(
    options: HostRequestOptions,
  ): MockHostMessenger<HostRpcRegistry> {
    const hostId = options.authority.endpoint.hostId;
    const peer = this.peers.get(hostId);
    if (peer === undefined) throw new Error(`no peer named ${hostId}`);
    return peer;
  }
}
