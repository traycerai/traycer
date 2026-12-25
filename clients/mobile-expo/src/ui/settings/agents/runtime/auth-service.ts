import type { AuthService as Service } from "@/lib/auth/auth-service";
import { authService } from "../../../auth/session";
import { sampleAuthService } from "../sample/account";
import { sampleIsOpen } from "../sample/mode";

/**
 * The reference's runtime makes and ends its own sign-in service, and two of
 * them would spend the same refresh token. So it is given the app's one here,
 * already started, and cannot end it. The sample is given one of its own.
 */
const shared: Service = new Proxy(authService, {
  get(service, name) {
    if (name === "dispose") return () => undefined;
    if (name === "startWithMainSession") return () => Promise.resolve();
    const value: unknown = Reflect.get(service, name, service);
    return typeof value === "function" ? value.bind(service) : value;
  },
});

export class AuthService {
  constructor() {
    return sampleIsOpen() ? sampleAuthService : shared;
  }
}
