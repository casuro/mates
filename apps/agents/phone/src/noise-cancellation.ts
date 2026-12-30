/**
 * What cleans a phone call's sound before the voice hears it, as an option
 * of the LiveKit session's audio input: nothing. LiveKit's own filter,
 * @livekit/noise-cancellation-node, comes under LiveKit's terms of service
 * and only works on LiveKit Cloud. To use it, add the package and return
 * { noiseCancellation: TelephonyBackgroundVoiceCancellation() }.
 */
export function noiseCancellation(): Record<string, never> {
  return {};
}
