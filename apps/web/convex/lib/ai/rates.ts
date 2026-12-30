// Published list prices for the providers that bill by time or by request
// rather than by token, and that state no price per call.
//
// These are estimates by construction, and a row priced from here is stored
// as `costStatus: "estimated"` so a bill can tell it apart from a figure the
// provider stated. Volume is what the ledger records faithfully; when a real
// invoice or a usage API arrives, it corrects the price without needing the
// call to be re-run. Keep each rate next to where it was read from, and the
// date it was read - a stale rate that looks authoritative is worse than no
// rate at all.

// A mate's phone line, every part billed by the
// minute, and both carriers' phone legs by the whole minute begun.
// Telnyx: telnyx.com/pricing/elastic-sip, US local, 2026-12-23, by the
// whole minute.
// LiveKit: livekit.com/pricing, Ship plan, 2026-10-25; the SIP and agent
// minutes are what Cloud charges past the plan's allowance, and Inference
// prices each model by the minute of audio or session, whichever it is.
export const TELNYX_INBOUND_USD_PER_MINUTE = 0.0032;
export const TELNYX_OUTBOUND_USD_PER_MINUTE = 0.005;
// What Telnyx adds for a leg our server steers (telnyx.com/pricing/call-control,
// 2026-12-23): on the caller's leg by the whole minute, on the leg to OpenAI,
// which has no trunk charge, by six seconds.
export const TELNYX_VOICE_API_USD_PER_MINUTE = 0.002;
export const TELNYX_SIP_LEG_STEP_SECONDS = 6;
// Plivo: plivo.com/sip-trunking/pricing, Zentrunk US local, 2026-12-23
// (outbound "starts at"; check the account's rate deck). "Billing interval
// for the US is 60/60".
export const PLIVO_INBOUND_USD_PER_MINUTE = 0.0028;
export const PLIVO_OUTBOUND_USD_PER_MINUTE = 0.0046;
export const LIVEKIT_SIP_USD_PER_MINUTE = 0.004;
export const LIVEKIT_AGENT_USD_PER_MINUTE = 0.01;
/** LiveKit Inference, per minute, by model id; a model not listed is priced at its kind's default. */
export const LIVEKIT_INFERENCE_USD_PER_MINUTE: Record<string, number> = {
  "deepgram/nova-3": 0.0048,
  "deepgram/nova-2-phonecall": 0.0048,
  "cartesia/sonic-3": 0.03,
  "fishaudio/s2.1-pro": 0.009,
  "fishaudio/s2-pro": 0.009,
  "gradium/default": 0.0288,
  // On our own OpenAI key, not Inference: the audio API's own per-minute estimate (platform.openai.com/docs/pricing, 2026-11-06).
  "openai/gpt-4o-mini-tts": 0.015,
  "openai/gpt-4.1-mini": 0.0015,
  "openai/gpt-5-mini": 0.0011,
  "openai/gpt-5.6-luna": 0.0008,
  // Speech-to-speech: the one model is the line's ears, brain and voice.
  "openai/gpt-realtime-2.1-mini": 0.0216,
  "openai/gpt-realtime-2.1": 0.0676,
  // shortcut: the estimate omits LiveKit's $0.004/text message, add it when the agent reports message counts.
  "xai/grok-voice-3.0": 0.08,
  "google/gemini-3.8-live": 0.0182,
};
export const LIVEKIT_INFERENCE_DEFAULT_USD_PER_MINUTE = { stt: 0.0058, tts: 0.03, llm: 0.0015 } as const;

export const perMinute = (seconds: number, usdPerMinute: number): number => (seconds / 60) * usdPerMinute;

/** Seconds as a carrier bills them: every step begun counts whole. */
export const billedSeconds = (seconds: number, step = 60): number => Math.ceil(Math.max(0, seconds) / step) * step;

export function livekitInferenceUsd(kind: "stt" | "tts" | "llm", model: string, seconds: number): number {
  return perMinute(seconds, LIVEKIT_INFERENCE_USD_PER_MINUTE[model] ?? LIVEKIT_INFERENCE_DEFAULT_USD_PER_MINUTE[kind]);
}
