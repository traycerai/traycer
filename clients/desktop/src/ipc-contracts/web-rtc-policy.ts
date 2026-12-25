/**
 * The page policy that closes WebRTC, for the response that brings a page:
 * every address stays allowed, by either pattern, and redirects too. The
 * second pattern is for addresses without a host, such as `mailto:`.
 */
export const WEB_RTC_POLICY_HEADER = "Connection-Allowlist";
export const WEB_RTC_POLICY =
  '("*://*:*/*" "*:*");redirects=allow;webrtc=block';
