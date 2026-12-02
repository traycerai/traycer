export const HOST_UPDATE_RESUME_ACTIVATION_WHEN_IDLE =
  "hostUpdateResumeActivationWhenIdle";

const activationSupport = new WeakSet<object>();

/**
 * Keep the capability with the status response from the connection that
 * answered it. A reconnect to another host process must earn it again.
 */
export function noteHostUpdateIdleCapability(
  method: string,
  response: unknown,
  supported: boolean,
): void {
  if (
    supported &&
    method === "host.status" &&
    typeof response === "object" &&
    response !== null
  ) {
    activationSupport.add(response);
  }
}

export function hostStatusSupportsIdleActivation(response: unknown): boolean {
  return (
    typeof response === "object" &&
    response !== null &&
    activationSupport.has(response)
  );
}
