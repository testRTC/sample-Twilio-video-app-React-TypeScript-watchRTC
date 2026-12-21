/**
 * The `onDetect` payload as the demo reads it.
 *
 * The SDK does not export a payload type yet (its delivery arrives at plan Steps 13-14), so the demo mirrors the field
 * names here. Every name is taken from the frozen payload list, schemaVersion 1 (R-251; watchrtc-detect
 * `docs/aidlc-knowledge/03-architecture-and-sdk.md` "Payload", lines 146-157) and the additive optional fields of
 * requirement FR12.6 (same section, lines 157-161). No other field is read. The literal unions (`state`, `severity`, `window`, `question`,
 * `direction`) are the ones in that list and in the SDK's `src/voice-signals/detector-contract.ts`. Fields whose type
 * the documents do not fix are typed `unknown` and are not displayed. When the SDK exports its own payload type, this
 * file is replaced by an import of it.
 *
 * Checked against the SDK's actual payload on 2026-11-25 (plan Step 16 part 2; watchrtc-sdk 7ee5b63,
 * `src/live-windowing/detect-session.ts` payloadOf and reportConfigError): every field the SDK sets is named here.
 * The SDK's `lib/` does not export its `DetectPayload` type from the package root, and that type is loose
 * (`{ schemaVersion, state, [field]: unknown }`), so this list stays. Two differences from part 1's list:
 * - `configErrors` is the additive optional field of a `config_error` payload (P-78 (R-424, S-92); named as
 *   `capabilities()` names it, P-79 (R-425)). Added here typed `unknown`; it is not displayed.
 * - On a `config_error` the SDK leaves `eventTimestamp` out only when its clock (`Date.now()`) fails; the demo keeps
 *   the field required.
 *
 * RTC-5740 (2026-12-18): the measured fields the panel now shows are typed as the SDK sets them (payloadOf, from the
 * engine's `RoutingGrade` and `Observation`): `impairedShare` a share from 0 to 1, `impairedShareSpanMs` in ms,
 * `severityMetrics` a map of named statistics (`pooled`, `p90`), `episodeCount` a count. The three fields of R-603 are
 * added: `routingWorthy`, `routingSeverity` (Q3's own verdict; `severity` stays the condition's band) and
 * `mainFactor` (a factor code, shown in a tooltip only until the SDK ships a text table for it).
 */

export type DetectState = 'raised' | 'refresh' | 'cleared' | 'config_error';
export type DetectSeverity = 'informational' | 'warning' | 'critical';
export type DetectWindowName = 'W1' | 'W2' | 'W3' | 'W4';
export type DetectQuestion = 'Q1' | 'Q2' | 'Q3' | 'Q4';
export type DetectDirection = 'inbound' | 'outbound' | 'path' | 'device' | 'session';

export interface DetectPayload {
  schemaVersion: number;
  signalId?: string;
  definitionVersion?: string;
  catalogueVersion?: string;
  status?: string;
  state: DetectState;
  severity?: DetectSeverity;
  direction?: DetectDirection;
  peerConnectionId?: string | null;
  streamId?: string | null;
  ssrc?: number;
  window?: DetectWindowName;
  question?: DetectQuestion;
  provisional?: boolean;
  windowStart?: number;
  windowEnd?: number;
  /** Q3: the share of the W3 block that was impaired, from 0 to 1 (R-61, R-175). */
  impairedShare?: number;
  /** Q3: the named level statistics of the W3 block, such as `pooled` and `p90` (R-13, R-61). */
  severityMetrics?: { [metric: string]: number };
  /** Q3: the number of episodes that started in the W3 block (R-61). */
  episodeCount?: number;
  persisted?: unknown;
  /** Factor codes. Raw codes: shown in a tooltip only (UI file section 8.1). */
  contributingFactors?: string[];
  /** A reason code. Raw code: shown in a tooltip only (UI file section 8.1). */
  reason?: string;
  side?: string;
  correlatedWith?: unknown;
  coverage?: unknown;
  shadow?: boolean;
  sessionId?: string;
  conditionId?: string;
  eventTimestamp: number;
  // FR12.6 additive optional fields (R-251)
  connectedAnchor?: unknown;
  ptimeMs?: unknown;
  ptimeSource?: unknown;
  measuredPtimeMs?: unknown;
  measuredPtimeSampleCount?: unknown;
  /** Q3: the span in ms that `impairedShare` was measured over (R-335). */
  impairedShareSpanMs?: number;
  clearCause?: string;
  // RTC-5740 (R-603) additive optional fields, Q3 payloads only, each absent when the Q3 grade does not set it
  /** Q3: whether the W3 block is worth routing (R-13, R-87). */
  routingWorthy?: boolean;
  /** Q3: Q3's own band for the W3 block. Not the condition's band, which stays in `severity`. */
  routingSeverity?: DetectSeverity;
  /** Q3: the main factor code. Raw code: shown in a tooltip only (UI file section 8.1). */
  mainFactor?: string;
  // config_error only (P-78 (R-424)); not displayed
  configErrors?: unknown;
}

/** Signal #1, the only signal the pilot builds (06-signal-catalogue.md §3 #1). */
export const SIGNAL_1_ID = 'voice.loss.inbound';
