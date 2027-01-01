// Keep this file import-free. Importing the registry for instanceof checks
// would pull a second process-wide session cache into the replica worker.
/** A routed entry no longer describes the directory's current transport. */
export class StaleHostBindingAuthorityError extends Error {
  constructor(hostId: string) {
    super(`Host '${hostId}' changed before its request authority was captured`);
    this.name = "StaleHostBindingAuthorityError";
  }
}

/** Only stops dispatch. A later withdrawal can still end delivery. */
export const HOST_BINDING_DISPLACED = "host-binding-replaced";
