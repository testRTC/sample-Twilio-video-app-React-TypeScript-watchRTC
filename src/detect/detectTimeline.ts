import { DetectDirection, DetectPayload, DetectSeverity } from './detectPayload';

/**
 * The Detect panel's model, built from delivered `onDetect` payloads. Pure: the panel and the tests share it.
 *
 * RTC-5740 (UI file `detect-sample-app-ui-rework.md`, sections 4 to 6 and 10.2). The model is split in two:
 * - current state, per condition (`ConditionTimeline.current`): the band of the latest raise or re-raise, open or
 *   cleared, the raise and clear times, and the latest measured values from the newest Q3 payload. A raise, a re-raise
 *   and a clear change it. A refresh changes only the measured values, in place, and never adds a row.
 * - event history, per condition (`ConditionTimeline.events`): every event, in arrival order, for the event list.
 *
 * Grouping is by who it affects (`direction`), then signal, then condition. Peer connection and stream ids are kept on
 * each event, for the event list's tooltip only.
 *
 * A `config_error` is never shown in the host UI (R-233; FD 11.6.1; S-119, 2026-11-25): `addPayload` returns the
 * timeline it is given, unchanged. The developer sees it as the SDK's one "[watchRTC detect]" console line (R-395)
 * and through `detect.capabilities().configErrors` (R-425).
 *
 * Every word the panel shows comes from a payload field, with one named exception (section 5.4): the band arrow, and
 * the choice of `raised` against `re-raised`, both from whether the panel already holds an earlier event with the same
 * `conditionId`. No signal text is written here; titles and descriptions come from the SDK's `describe()`.
 */

/** One delivered event, as the event list and its tooltip read it. */
export interface TimelineEvent {
  state: DetectPayload['state'];
  severity?: DetectSeverity;
  window?: DetectPayload['window'];
  question?: DetectPayload['question'];
  eventTimestamp: number;
  provisional?: boolean;
  clearCause?: string;
  routingWorthy?: boolean;
  routingSeverity?: DetectSeverity;
  // Raw values, for the row's tooltip only (sections 5.4 and 8.1).
  reason?: string;
  contributingFactors?: string[];
  mainFactor?: string;
  peerConnectionId?: string;
  streamId?: string;
}

/** The measured values of the newest Q3 payload for a condition (section 5.2). Each is absent when not delivered. */
export interface Measurement {
  at: number;
  impairedShare?: number;
  impairedShareSpanMs?: number;
  /** Kept for the popup's measured detail (`popupLevel`); the panel does not show it (review of 2026-12-18). */
  severityMetrics?: { [metric: string]: number };
  episodeCount?: number;
  routingWorthy?: boolean;
  routingSeverity?: DetectSeverity;
}

/** A condition's current state (section 4): what the headline and the measurement block show. */
export interface ConditionState {
  /** The band of the latest raise or re-raise. */
  severity?: DetectSeverity;
  /** True while the newest raise or refresh carries `provisional` (R-139). */
  provisional: boolean;
  raisedAt?: number;
  clearedAt?: number;
  clearCause?: string;
  /** From the newest Q3 payload; undefined until the first one arrives ("measuring", decision 9.12). */
  measurement?: Measurement;
}

export interface ConditionTimeline {
  conditionId: string;
  signalId?: string;
  direction?: DetectDirection;
  /** The series this condition belongs to: what tells two conditions of one signal apart (`streamLabels`). */
  streamId?: string;
  current: ConditionState;
  events: TimelineEvent[];
}

export interface SignalGroup {
  signalId?: string;
  conditions: ConditionTimeline[];
}

export interface DirectionGroup {
  /** Undefined for a payload with no `direction`: its conditions are shown without a direction label. */
  direction?: DetectDirection;
  signals: SignalGroup[];
}

export type DetectTimeline = DirectionGroup[];

const SEVERITY_RANK: { [severity: string]: number } = { informational: 0, warning: 1, critical: 2 };

/** The group order: a fixed order, so groups never move as events arrive. */
const DIRECTION_ORDER: Array<DetectDirection | undefined> = [
  'inbound',
  'outbound',
  'path',
  'device',
  'session',
  undefined,
];

/** Section 6: the group label is the direction word alone, and nothing longer. */
export const DIRECTION_LABELS: { [direction in DetectDirection]: string } = {
  inbound: 'Incoming',
  outbound: 'Outgoing',
  path: 'Network path',
  device: 'This device',
  session: 'This session',
};

const copyCondition = (c: ConditionTimeline): ConditionTimeline => ({
  ...c,
  current: { ...c.current },
  events: c.events.slice(),
});

const copyTimeline = (timeline: DetectTimeline): DetectTimeline =>
  timeline.map(d => ({
    direction: d.direction,
    signals: d.signals.map(s => ({ signalId: s.signalId, conditions: s.conditions.map(copyCondition) })),
  }));

const findCondition = (timeline: DetectTimeline, conditionId: string) => {
  for (const d of timeline) {
    for (const s of d.signals) {
      const found = s.conditions.find(c => c.conditionId === conditionId);
      if (found) return { direction: d, signal: s, condition: found };
    }
  }
  return undefined;
};

const findOrAdd = <T>(list: T[], match: (item: T) => boolean, create: () => T): T => {
  const found = list.find(match);
  if (found) return found;
  const created = create();
  list.push(created);
  return created;
};

const toEvent = (payload: DetectPayload): TimelineEvent => {
  const event: TimelineEvent = { state: payload.state, eventTimestamp: payload.eventTimestamp };
  if (payload.severity !== undefined) event.severity = payload.severity;
  if (payload.window !== undefined) event.window = payload.window;
  if (payload.question !== undefined) event.question = payload.question;
  if (payload.provisional === true) event.provisional = true;
  if (payload.clearCause !== undefined) event.clearCause = payload.clearCause;
  if (payload.routingWorthy !== undefined) event.routingWorthy = payload.routingWorthy;
  if (payload.routingSeverity !== undefined) event.routingSeverity = payload.routingSeverity;
  if (payload.reason !== undefined) event.reason = payload.reason;
  if (payload.contributingFactors !== undefined) event.contributingFactors = payload.contributingFactors;
  if (payload.mainFactor !== undefined) event.mainFactor = payload.mainFactor;
  if (payload.peerConnectionId) event.peerConnectionId = payload.peerConnectionId;
  if (payload.streamId) event.streamId = payload.streamId;
  return event;
};

const measurementOf = (payload: DetectPayload): Measurement => {
  const m: Measurement = { at: payload.eventTimestamp };
  if (typeof payload.impairedShare === 'number') m.impairedShare = payload.impairedShare;
  if (typeof payload.impairedShareSpanMs === 'number') m.impairedShareSpanMs = payload.impairedShareSpanMs;
  if (payload.severityMetrics && typeof payload.severityMetrics === 'object')
    m.severityMetrics = payload.severityMetrics;
  if (typeof payload.episodeCount === 'number') m.episodeCount = payload.episodeCount;
  if (payload.routingWorthy !== undefined) m.routingWorthy = payload.routingWorthy;
  if (payload.routingSeverity !== undefined) m.routingSeverity = payload.routingSeverity;
  return m;
};

/** Returns a new timeline with the payload added; the input is not changed. */
export function addPayload(timeline: DetectTimeline, payload: DetectPayload): DetectTimeline {
  // R-233 (S-119): a config_error is not shown in the panel.
  if (payload.state === 'config_error') return timeline;

  const next = copyTimeline(timeline);
  const conditionId = payload.conditionId || `${payload.state}@${payload.eventTimestamp}`;

  let condition: ConditionTimeline;
  const existing = findCondition(next, conditionId);
  if (existing) {
    condition = existing.condition;
  } else {
    const direction = findOrAdd(
      next,
      d => d.direction === payload.direction,
      () => ({ direction: payload.direction, signals: [] })
    );
    const signal = findOrAdd(
      direction.signals,
      s => s.signalId === payload.signalId,
      () => ({ signalId: payload.signalId, conditions: [] })
    );
    condition = {
      conditionId,
      signalId: payload.signalId,
      direction: payload.direction,
      current: { provisional: false },
      events: [],
    };
    if (payload.streamId) condition.streamId = payload.streamId;
    signal.conditions.push(condition);
  }

  condition.events.push(toEvent(payload));
  const current = condition.current;
  if (payload.state === 'raised') {
    if (current.raisedAt === undefined) current.raisedAt = payload.eventTimestamp;
    if (payload.severity !== undefined) current.severity = payload.severity;
    current.provisional = payload.provisional === true;
  } else if (payload.state === 'refresh') {
    current.provisional = payload.provisional === true;
    if (payload.question === 'Q3') current.measurement = measurementOf(payload);
  } else if (payload.state === 'cleared') {
    current.clearedAt = payload.eventTimestamp;
    current.clearCause = payload.clearCause;
    current.provisional = false;
  }
  next.sort((a, b) => DIRECTION_ORDER.indexOf(a.direction) - DIRECTION_ORDER.indexOf(b.direction));
  return next;
}

/** Raise-to-clear duration in ms, or undefined while the condition is open. */
export function raiseToClearMs(condition: ConditionTimeline): number | undefined {
  const { raisedAt, clearedAt } = condition.current;
  if (raisedAt === undefined || clearedAt === undefined) return undefined;
  return clearedAt - raisedAt;
}

export const isOpen = (condition: ConditionTimeline) => condition.current.clearedAt === undefined;

// ---------------------------------------------------------------------------------------------------------------
// The degradation popup (review of 2026-12-18): one popup for each new problem at warning or critical.
// ---------------------------------------------------------------------------------------------------------------

/** A new problem worth a popup, as `alertOf` found it. */
export interface DetectAlert {
  conditionId: string;
  signalId?: string;
  direction?: DetectDirection;
  severity: DetectSeverity;
  /** The band before a band change of a condition that was already open; undefined for a new problem. */
  previousSeverity?: DetectSeverity;
  /** True when the toast is the Q3 escalation verdict turning yes, not a raise (message b8ead2d9). */
  escalation?: boolean;
  provisional: boolean;
  eventTimestamp: number;
}

/**
 * Whether `payload`, arriving on `timeline` (the timeline before it), is worth a toast. Three cases, widened on
 * 2026-12-18 (message b8ead2d9):
 *
 * - a raise at warning or critical that opens a condition;
 * - a re-raise that moves an open condition to a *different* band, up or down. A downgrade used to change the open
 *   toast's wording in place and nothing more, so a viewer whose toast had run out never heard that the problem had
 *   eased. Both directions now put a toast up.
 * - a Q3 refresh whose escalation verdict turns yes (`routingWorthy`), on an open condition whose last Q3 did not say
 *   yes. Only the turn, never a repeat: the verdict is re-stated at every W3 block, and a toast at each one would be
 *   the sustain spam the panel exists to avoid.
 *
 * A re-raise at the same band, a Q2 sustain, a Q3 that repeats or withdraws its yes, a clear and a config_error are
 * never toasts. A clear is handled by `recoveryOf` instead.
 */
export function alertOf(timeline: DetectTimeline, payload: DetectPayload): DetectAlert | undefined {
  const conditionId = payload.conditionId || `${payload.state}@${payload.eventTimestamp}`;
  const existing = findCondition(timeline, conditionId);
  const open = existing && isOpen(existing.condition) ? existing.condition : undefined;
  const before = open ? open.current.severity : undefined;

  if (payload.state === 'refresh') {
    if (payload.question !== 'Q3' || payload.routingWorthy !== true || !open) return undefined;
    const last = open.current.measurement;
    if (last && last.routingWorthy === true) return undefined;
    const alert: DetectAlert = {
      conditionId,
      severity: payload.routingSeverity || before || 'warning',
      escalation: true,
      provisional: payload.provisional === true,
      eventTimestamp: payload.eventTimestamp,
    };
    if (payload.signalId) alert.signalId = payload.signalId;
    if (payload.direction) alert.direction = payload.direction;
    return alert;
  }

  const severity = payload.severity;
  if (payload.state !== 'raised' || (severity !== 'warning' && severity !== 'critical')) return undefined;
  if (before !== undefined && before === severity) return undefined;
  const alert: DetectAlert = {
    conditionId,
    severity,
    provisional: payload.provisional === true,
    eventTimestamp: payload.eventTimestamp,
  };
  if (payload.signalId) alert.signalId = payload.signalId;
  if (payload.direction) alert.direction = payload.direction;
  if (before !== undefined) alert.previousSeverity = before;
  return alert;
}

/** Who or what the problem affects, as the subject of the popup's sentence. */
const POPUP_SUBJECTS: { [direction in DetectDirection]: string } = {
  inbound: 'Incoming audio',
  outbound: 'Outgoing audio',
  path: 'Your network connection',
  device: 'This device',
  session: 'This call',
};

const percent = (fraction: number) => {
  const value = fraction * 100;
  return `${value < 10 ? Number(value.toFixed(1)) : Math.round(value)}%`;
};

/**
 * How the popup words a signal's measured level (`severityMetrics.pooled` of the newest Q3 payload), so the reader can
 * see how bad it is. Only for signals whose unit the SDK source states and whose number means something to a viewer
 * (review of 2026-12-18): loss is a fraction of packets, round-trip delay is in ms. The eMOS score is left out, because
 * a MOS number tells a viewer nothing (review of 2026-12-18). Any other signal gets no number.
 */
const POPUP_LEVELS: { [signalId: string]: (pooled: number) => string } = {
  'voice.loss.inbound': v => `${percent(v)} of audio packets lost`,
  'voice.loss.outbound': v => `${percent(v)} of audio packets lost`,
  'voice.rtt.high': v => `round-trip delay ${Math.round(v)} ms`,
};

/** The measured detail for the popup, or undefined before the first Q3 payload or for a signal with no wording. */
export function popupLevel(condition: ConditionTimeline | undefined): string | undefined {
  if (!condition || !condition.signalId) return undefined;
  const word = POPUP_LEVELS[condition.signalId];
  const m = condition.current.measurement;
  const pooled = m && m.severityMetrics ? m.severityMetrics.pooled : undefined;
  return word && typeof pooled === 'number' && isFinite(pooled) ? word(pooled) : undefined;
}

/**
 * The popup's band: the condition's current band while it is open, so a later downgrade is reflected; the alert's
 * band otherwise.
 */
export function popupSeverity(alert: DetectAlert, timeline: DetectTimeline): DetectSeverity {
  const found = findCondition(timeline, alert.conditionId);
  return (found && isOpen(found.condition) && found.condition.current.severity) || alert.severity;
}

/**
 * The popup's message under the signal title, as plain sentences (review of 2026-12-18), for example "The audio you
 * hear is badly affected (12% of audio packets lost). Check your network." The measured detail is shown only when
 * known; "has got worse" and "has got better" only while the condition stays at the band it changed to.
 *
 * The escalation toast (message b8ead2d9) says the band as the others do and then adds one sentence of its own, so a
 * viewer who sees it knows the call now needs to move, not just that it is bad.
 */
export function alertMessage(alert: DetectAlert, timeline: DetectTimeline = []): string {
  const found = findCondition(timeline, alert.conditionId);
  const severity = popupSeverity(alert, timeline);
  const subject = alert.direction ? POPUP_SUBJECTS[alert.direction] : 'This call';
  const how = severity === 'critical' ? 'badly affected' : severity === 'warning' ? 'affected' : 'slightly affected';
  const changed = alert.previousSeverity !== undefined && severity === alert.severity;
  const worse = changed && SEVERITY_RANK[severity] > SEVERITY_RANK[alert.previousSeverity as DetectSeverity];
  const better = changed && !worse;
  const level = popupLevel(found && found.condition);
  const provisional = found && isOpen(found.condition) ? found.condition.current.provisional : alert.provisional;
  const moved = worse ? 'has got worse and is now ' : better ? 'has got better and is now ' : 'is ';
  const sentences = [`${subject} ${moved}${how}${level ? ` (${level})` : ''}.`];
  if (alert.escalation) sentences.push('This call now needs escalation.');
  if (provisional) sentences.push('This is not confirmed yet.');
  sentences.push(alert.direction === 'device' ? 'Check your device.' : 'Check your network.');
  return sentences.join(' ');
}

/** True while the condition the popup is about is still open: the popup closes by itself when it clears. */
export function alertStillOpen(timeline: DetectTimeline, alert: DetectAlert): boolean {
  const found = findCondition(timeline, alert.conditionId);
  return !!found && isOpen(found.condition);
}

/** A problem that has ended, as `recoveryOf` found it: the card that says so (message 487b7b29). */
export interface DetectRecovery {
  conditionId: string;
  signalId?: string;
  direction?: DetectDirection;
  eventTimestamp: number;
}

/**
 * Whether `payload` ends a problem the viewer was told about, and so deserves a recovery card (message 487b7b29).
 *
 * `announced` records which conditions got a toast and whether the viewer still wants to hear about them: true once a
 * toast was shown, false once the viewer closed it, absent when the condition was never announced. It cannot be read
 * off the toasts on screen, because every toast now hides after a few seconds (message 0e223938), so a problem still
 * open after that has no toast and would otherwise lose its recovery.
 *
 * Three conditions, and each leaves something out on purpose:
 * - the payload is a clear. A downgrade is not a recovery; the problem is still there.
 * - the condition was announced at warning or critical. A problem that never got a toast was never announced, so
 *   "back to normal" would answer a question the viewer was never asked.
 * - `clearCause` is not `observation_ended`. That clear means the stream went away and did not come back, usually
 *   because the participant left (R-365). Nothing improved, so "back to normal" would be false on screen.
 *
 * Widened on 2026-12-18 (message b8ead2d9): a toast the viewer closed no longer suppresses the recovery. Closing a
 * toast dismisses that one card, and the viewer still wants to know the problem ended.
 */
export function recoveryOf(
  announced: { [conditionId: string]: boolean },
  payload: DetectPayload
): DetectRecovery | undefined {
  if (payload.state !== 'cleared' || payload.clearCause === 'observation_ended') return undefined;
  const conditionId = payload.conditionId || `${payload.state}@${payload.eventTimestamp}`;
  if (announced[conditionId] !== true) return undefined;
  const recovery: DetectRecovery = { conditionId, eventTimestamp: payload.eventTimestamp };
  if (payload.signalId) recovery.signalId = payload.signalId;
  if (payload.direction) recovery.direction = payload.direction;
  return recovery;
}

/** The recovery card's sentence, with the same subject its problem card used. */
export function recoveryMessage(recovery: DetectRecovery): string {
  const subject = recovery.direction ? POPUP_SUBJECTS[recovery.direction] : 'This call';
  return `${subject} is back to normal.`;
}

// ---------------------------------------------------------------------------------------------------------------
// Group summaries (section 5.3): derived from current state only, never from event arrival, so a refresh that
// changes neither the band nor the state changes no header.
// ---------------------------------------------------------------------------------------------------------------

const allConditions = (group: DirectionGroup | SignalGroup): ConditionTimeline[] =>
  'signals' in group
    ? group.signals.reduce<ConditionTimeline[]>((all, s) => all.concat(s.conditions), [])
    : group.conditions;

export interface GroupSummary {
  /** The most severe band among the open conditions; undefined when none is open. */
  worst?: DetectSeverity;
  openCount: number;
  /** The raise time of the oldest open condition. */
  oldestRaisedAt?: number;
  /** The number of raises and re-raises at warning or critical: a new one opens the group (section 5.3). */
  alertingRaises: number;
}

export function summarize(group: DirectionGroup | SignalGroup): GroupSummary {
  const summary: GroupSummary = { openCount: 0, alertingRaises: 0 };
  allConditions(group).forEach(c => {
    c.events.forEach(e => {
      if (e.state === 'raised' && (e.severity === 'warning' || e.severity === 'critical')) summary.alertingRaises += 1;
    });
    if (!isOpen(c)) return;
    summary.openCount += 1;
    const band = c.current.severity;
    if (band !== undefined && (summary.worst === undefined || SEVERITY_RANK[band] > SEVERITY_RANK[summary.worst])) {
      summary.worst = band;
    }
    const raisedAt = c.current.raisedAt;
    if (raisedAt !== undefined && (summary.oldestRaisedAt === undefined || raisedAt < summary.oldestRaisedAt)) {
      summary.oldestRaisedAt = raisedAt;
    }
  });
  return summary;
}

/**
 * Section 5.3, amended 2026-12-18 (message c94d46b4): a group is collapsed only until a raise at warning or critical
 * arrives in it. It then stays open, the clear included, so the cleared condition can be read without a click
 * (decision 9.4). A group that has only ever held informational conditions stays collapsed.
 *
 * The clear is the moment a viewer most wants to read: it carries the duration and the final grade. Collapsing then
 * hides exactly that.
 */
export const collapsedByDefault = (summary: GroupSummary) => summary.alertingRaises === 0;

/**
 * Open conditions first, then cleared ones; within each, oldest raise first. The order never depends on the band, so
 * a re-raise or a downgrade never makes the rows jump, and the reading order agrees with `streamLabels`' numbering.
 */
export function orderedConditions(group: SignalGroup): ConditionTimeline[] {
  return group.conditions.slice().sort((a, b) => {
    if (isOpen(a) !== isOpen(b)) return isOpen(a) ? -1 : 1;
    return (a.current.raisedAt || 0) - (b.current.raisedAt || 0);
  });
}

/**
 * A short label per condition, so conditions of one signal on different series are told apart: "stream 1", "stream 2",
 * numbered by first appearance in the group and kept for the session. Empty when the group holds one series or fewer,
 * where a label would be noise. The raw `streamId` stays in the event row's tooltip.
 */
export function streamLabels(group: SignalGroup): { [conditionId: string]: string } {
  const numbers: { [streamId: string]: number } = {};
  group.conditions.forEach(c => {
    if (c.streamId && numbers[c.streamId] === undefined) numbers[c.streamId] = Object.keys(numbers).length + 1;
  });
  if (Object.keys(numbers).length < 2) return {};
  const labels: { [conditionId: string]: string } = {};
  group.conditions.forEach(c => {
    if (c.streamId) labels[c.conditionId] = `stream ${numbers[c.streamId]}`;
  });
  return labels;
}

/** Signal groups with open conditions first, most severe first; otherwise in the order they first appeared. */
export function orderedSignals(group: DirectionGroup): SignalGroup[] {
  const severity = (s: SignalGroup) => {
    const worst = summarize(s).worst;
    return worst === undefined ? -1 : SEVERITY_RANK[worst];
  };
  return group.signals
    .map((s, i) => ({ s, i }))
    .sort((a, b) => severity(b.s) - severity(a.s) || a.i - b.i)
    .map(x => x.s);
}

export const openConditionCount = (timeline: DetectTimeline) =>
  timeline.reduce((n, d) => n + summarize(d).openCount, 0);

// ---------------------------------------------------------------------------------------------------------------
// Text (sections 5.1, 5.2 and 5.4). Simplified technical English; no signal text; no raw code.
// ---------------------------------------------------------------------------------------------------------------

export const seconds = (ms: number) => `${Math.max(0, Math.round(ms / 1000))} s`;

/** A moment on the panel's own clock, to the second: "02:24". The event rows use tenths; a grade time does not. */
export function clockTime(at: number, origin: number): string {
  const total = Math.max(0, Math.round((at - origin) / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** Section 5.1: "critical | open for 28 s", "cleared | lasted 62 s", "cleared | lasted 62 s | 3 episodes". */
export function headline(condition: ConditionTimeline, now: number): string {
  const { severity, raisedAt, measurement } = condition.current;
  if (!isOpen(condition)) {
    const parts = ['cleared'];
    const lasted = raiseToClearMs(condition);
    if (lasted !== undefined) parts.push(`lasted ${seconds(lasted)}`);
    const episodes = measurement && measurement.episodeCount;
    if (episodes !== undefined && episodes > 1) parts.push(`${episodes} episodes`);
    return parts.join(' | ');
  }
  const parts: string[] = [];
  if (severity) parts.push(severity);
  parts.push(raisedAt !== undefined ? `open for ${seconds(now - raisedAt)}` : 'open');
  if (condition.current.provisional) parts.push('unconfirmed');
  return parts.join(' | ');
}

/**
 * Section 5.2: the measurement block of the newest Q3 payload, or `['measuring']` before the first one (decision
 * 9.12). A value that was not delivered is left out, never shown as zero. The level statistics (`severityMetrics`)
 * are not shown (review of 2026-12-18). Q3's routing verdict is not a line here while the condition is open: see
 * `needsEscalation`.
 *
 * On a cleared condition the block becomes history (review of 2026-12-18, message 9aacf201). No Q3 payload can arrive
 * for a cleared condition (`q3Refresh` serves only a raised or clearing track), so the block is frozen at its last
 * value for the rest of the session. "the last 36 s" is then false, and a bare "need escalation" reads as an
 * instruction that still stands. One past-tense line replaces both, anchored to the time it was graded:
 * "Graded at 02:24 | impaired 86% of 36 s | escalation was needed". A condition that cleared with no Q3 payload at all
 * reads "not graded", never "measuring".
 */
export function measurementLines(condition: ConditionTimeline, origin?: number): string[] {
  const m = condition.current.measurement;
  const open = isOpen(condition);
  if (!m) return [open ? 'measuring' : 'not graded'];
  const share =
    m.impairedShare === undefined
      ? undefined
      : `${Math.round(m.impairedShare * 100)}%${
          m.impairedShareSpanMs === undefined ? '' : ` of ${open ? 'the last ' : ''}${seconds(m.impairedShareSpanMs)}`
        }`;
  const episodes = m.episodeCount !== undefined && m.episodeCount > 1 ? `${m.episodeCount} episodes` : undefined;
  if (open) {
    const lines: string[] = [];
    if (share !== undefined) lines.push(`Impaired ${share}`);
    if (episodes !== undefined) lines.push(episodes);
    return lines;
  }
  const parts = [origin === undefined ? 'Graded' : `Graded at ${clockTime(m.at, origin)}`];
  if (share !== undefined) parts.push(`impaired ${share}`);
  if (episodes !== undefined) parts.push(episodes);
  if (m.routingWorthy !== undefined) parts.push(`escalation was ${m.routingWorthy ? '' : 'not '}needed`);
  return [parts.join(' | ')];
}

/**
 * True when the newest Q3 payload says the open condition should be escalated (`routingWorthy`, R-603). The panel
 * shows this as "need escalation", in red. False before the first Q3 payload, when the field was not delivered, and
 * once the condition has cleared, where the verdict is past tense inside `measurementLines`.
 */
export function needsEscalation(condition: ConditionTimeline): boolean {
  const m = condition.current.measurement;
  return isOpen(condition) && !!m && m.routingWorthy === true;
}

// ---------------------------------------------------------------------------------------------------------------
// The event list (section 5.4)
// ---------------------------------------------------------------------------------------------------------------

export type DecisionKind = 'raised' | 're-raised' | 'sustain' | 'routing' | 'cleared';

/** One decision on a row, already wrapped in its brackets: "[ raised | warning ]". */
export interface Decision {
  kind: DecisionKind;
  text: string;
  /** Set on a routing chip whose verdict is yes (`routingWorthy` true): the panel shows it in red. */
  escalate?: boolean;
}

/** One row: the events of one condition at one `eventTimestamp` (grouping key: conditionId plus eventTimestamp). */
export interface EventRow {
  key: string;
  eventTimestamp: number;
  decisions: Decision[];
  events: TimelineEvent[];
  /** The raw values, for the row's title attribute only: state, window and question, codes, ids. */
  tooltip: string;
}

export const rowKey = (conditionId: string, eventTimestamp: number) => `${conditionId}@${eventTimestamp}`;

const bracket = (parts: string[]) => `[ ${parts.join(' | ')} ]`;

const yesNo = (value: boolean | undefined) => (value === undefined ? 'n/a' : value ? 'yes' : 'no');

/**
 * One event's decision. `earlier` is every event of the same condition that arrived before it: the only input that
 * is not a field of this event, and it decides only `raised` against `re-raised` and the band arrow.
 */
export function decisionOf(event: TimelineEvent, earlier: TimelineEvent[]): Decision {
  const unconfirmed = event.provisional === true ? ['unconfirmed'] : [];
  if (event.state === 'raised') {
    const before = earlier.filter(e => e.severity !== undefined);
    const band = event.severity || 'unknown';
    if (!earlier.length) return { kind: 'raised', text: bracket(['raised', band, ...unconfirmed]) };
    const arrow = before.length ? `${before[before.length - 1].severity} -> ${band}` : band;
    return { kind: 're-raised', text: bracket(['re-raised', arrow, ...unconfirmed]) };
  }
  if (event.state === 'cleared') {
    return {
      kind: 'cleared',
      text: bracket(event.clearCause === 'observation_ended' ? ['cleared', 'observation ended'] : ['cleared']),
    };
  }
  if (event.question === 'Q3') {
    const routing: Decision = {
      kind: 'routing',
      text: bracket([`need escalation -> ${yesNo(event.routingWorthy)}`, event.routingSeverity || 'none']),
    };
    if (event.routingWorthy === true) routing.escalate = true;
    return routing;
  }
  // A refresh at any other question: "the same condition, measured again" (section 4). Q2 in practice; the
  // confirmation of a provisional raise is a Q1 refresh, and reads the same.
  return { kind: 'sustain', text: bracket(['sustain', event.severity || 'unknown', ...unconfirmed]) };
}

const tooltipOf = (event: TimelineEvent) => {
  const parts: string[] = [event.state];
  if (event.window || event.question) parts.push(`${event.window || '?'}/${event.question || '?'}`);
  if (event.reason) parts.push(`reason ${event.reason}`);
  if (event.contributingFactors && event.contributingFactors.length) {
    parts.push(`factors ${event.contributingFactors.join(', ')}`);
  }
  if (event.mainFactor) parts.push(`main factor ${event.mainFactor}`);
  return parts.join(' ');
};

/**
 * The condition's events as rows, in arrival order. Events with the same timestamp share a row, joined by " + ";
 * the Q3 routing chip goes last on its row, after the state decisions, which keep their arrival order (orderAtClose).
 */
export function eventRows(condition: ConditionTimeline): EventRow[] {
  const rows: EventRow[] = [];
  const byKey: { [key: string]: EventRow } = {};
  condition.events.forEach((event, i) => {
    const key = rowKey(condition.conditionId, event.eventTimestamp);
    let row = byKey[key];
    if (!row) {
      row = { key, eventTimestamp: event.eventTimestamp, decisions: [], events: [], tooltip: '' };
      byKey[key] = row;
      rows.push(row);
    }
    row.events.push(event);
    row.decisions.push(decisionOf(event, condition.events.slice(0, i)));
  });
  rows.forEach(row => {
    row.decisions = row.decisions
      .map((d, i) => ({ d, i }))
      .sort((a, b) => Number(a.d.kind === 'routing') - Number(b.d.kind === 'routing') || a.i - b.i)
      .map(x => x.d);
    const first = row.events[0];
    const ids = [
      first.peerConnectionId ? `peer connection ${first.peerConnectionId}` : '',
      first.streamId ? `stream ${first.streamId}` : '',
      `condition ${condition.conditionId}`,
    ].filter(Boolean);
    row.tooltip = [...row.events.map(tooltipOf), ids.join(' ')].join('\n');
  });
  return rows;
}

/** The row's time from the panel's start: "00:22.0". */
export function relativeTime(eventTimestamp: number, origin: number): string {
  const tenths = Math.max(0, Math.round((eventTimestamp - origin) / 100));
  const minutes = Math.floor(tenths / 600);
  const secondsPart = (tenths % 600) / 10;
  return `${String(minutes).padStart(2, '0')}:${secondsPart.toFixed(1).padStart(4, '0')}`;
}

/** The earliest event time in the timeline, or undefined when it holds none. */
export function earliestEvent(timeline: DetectTimeline): number | undefined {
  let earliest: number | undefined;
  timeline.forEach(d =>
    d.signals.forEach(s =>
      s.conditions.forEach(c =>
        c.events.forEach(e => {
          if (earliest === undefined || e.eventTimestamp < earliest) earliest = e.eventTimestamp;
        })
      )
    )
  );
  return earliest;
}
