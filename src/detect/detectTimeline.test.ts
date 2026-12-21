import { DetectPayload, SIGNAL_1_ID } from './detectPayload';
import {
  addPayload,
  alertMessage,
  alertOf,
  alertStillOpen,
  collapsedByDefault,
  ConditionTimeline,
  decisionOf,
  DetectTimeline,
  DIRECTION_LABELS,
  earliestEvent,
  eventRows,
  headline,
  measurementLines,
  needsEscalation,
  openConditionCount,
  orderedConditions,
  orderedSignals,
  popupLevel,
  popupSeverity,
  raiseToClearMs,
  recoveryMessage,
  recoveryOf,
  relativeTime,
  rowKey,
  streamLabels,
  summarize,
  TimelineEvent,
} from './detectTimeline';

const T0 = 1000000;

const payload = (overrides: Partial<DetectPayload>): DetectPayload => ({
  schemaVersion: 1,
  signalId: SIGNAL_1_ID,
  state: 'raised',
  severity: 'warning',
  direction: 'inbound',
  peerConnectionId: 'pc-a',
  streamId: 'stream-1',
  window: 'W1',
  question: 'Q1',
  conditionId: 'c-1',
  eventTimestamp: T0,
  ...overrides,
});

const at = (seconds: number) => T0 + seconds * 1000;
const raise = (s: number, severity: DetectPayload['severity'], o: Partial<DetectPayload> = {}) =>
  payload({ state: 'raised', severity, eventTimestamp: at(s), ...o });
const sustain = (s: number, severity: DetectPayload['severity'], o: Partial<DetectPayload> = {}) =>
  payload({ state: 'refresh', severity, window: 'W2', question: 'Q2', eventTimestamp: at(s), ...o });
const graded = (s: number, severity: DetectPayload['severity'], o: Partial<DetectPayload> = {}) =>
  payload({ state: 'refresh', severity, window: 'W3', question: 'Q3', eventTimestamp: at(s), ...o });
const clear = (s: number, o: Partial<DetectPayload> = {}) =>
  payload({ state: 'cleared', severity: 'warning', window: 'W2', question: 'Q2', eventTimestamp: at(s), ...o });

const build = (payloads: DetectPayload[]) => payloads.reduce<DetectTimeline>(addPayload, []);
const conditionOf = (timeline: DetectTimeline, conditionId = 'c-1'): ConditionTimeline => {
  for (const d of timeline)
    for (const s of d.signals) for (const c of s.conditions) if (c.conditionId === conditionId) return c;
  throw new Error(`no condition ${conditionId}`);
};
const rowTexts = (condition: ConditionTimeline) =>
  eventRows(condition).map(
    row => `${relativeTime(row.eventTimestamp, T0)}  ${row.decisions.map(d => d.text).join(' + ')}`
  );
const conditionCount = (timeline: DetectTimeline) =>
  timeline.reduce((n, d) => n + d.signals.reduce((m, s) => m + s.conditions.length, 0), 0);

/** The sequence of UI file section 5.4, as the SDK delivers it (orderAtClose: the Q3 payload before the refresh). */
const SECTION_5_4 = [
  raise(22, 'warning'),
  raise(28, 'critical'),
  sustain(32, 'critical'),
  graded(48, 'critical', { routingWorthy: true, routingSeverity: 'critical', impairedShare: 0.58 }),
  sustain(48, 'critical'),
  raise(64, 'warning', { window: 'W2', question: 'Q2' }),
  clear(84),
];

describe('the Detect timeline model (RTC-5740, UI file section 10.2)', () => {
  it('groups by direction, then signal, then condition, in a fixed direction order', () => {
    const timeline = build([
      payload({ direction: 'outbound', conditionId: 'c-out' }),
      payload({}),
      payload({ signalId: 'voice.rtt.high', direction: 'path', conditionId: 'c-rtt' }),
      payload({ conditionId: 'c-2', streamId: 'stream-2' }),
    ]);
    expect(timeline.map(d => d.direction)).toEqual(['inbound', 'outbound', 'path']);
    expect(timeline[0].signals.map(s => s.signalId)).toEqual([SIGNAL_1_ID]);
    expect(timeline[0].signals[0].conditions.map(c => c.conditionId)).toEqual(['c-1', 'c-2']);
  });

  it('keeps the peer connection and stream ids on each event, for the tooltip only', () => {
    const event = conditionOf(build([payload({})])).events[0];
    expect([event.peerConnectionId, event.streamId]).toEqual(['pc-a', 'stream-1']);
  });

  it('records the raise-to-clear span of one condition across a re-raise and refreshes', () => {
    const condition = conditionOf(
      build([
        raise(1, 'warning'),
        sustain(17, 'warning'),
        raise(20, 'critical'),
        clear(41, { clearCause: 'observation_ended' }),
      ])
    );
    expect(condition.current.raisedAt).toBe(at(1));
    expect(condition.current.clearedAt).toBe(at(41));
    expect(condition.current.clearCause).toBe('observation_ended');
    expect(raiseToClearMs(condition)).toBe(40000);
  });

  it('leaves an open condition without a raise-to-clear span', () => {
    expect(raiseToClearMs(conditionOf(build([payload({})])))).toBeUndefined();
  });

  // Section 11: "A refresh does not add a row; it changes the values of an existing one."
  it('a refresh adds no condition: it changes the measured values of the existing one', () => {
    const before = build([raise(22, 'warning'), graded(48, 'warning', { impairedShare: 0.25 })]);
    const after = addPayload(before, graded(96, 'warning', { impairedShare: 0.5, impairedShareSpanMs: 48000 }));
    expect(conditionCount(after)).toBe(1);
    expect(conditionCount(addPayload(after, sustain(112, 'warning')))).toBe(1);
    expect(conditionOf(after).current.measurement).toEqual({
      at: at(96),
      impairedShare: 0.5,
      impairedShareSpanMs: 48000,
    });
  });

  // Section 11: "A raise, a re-raise and a clear each change the condition's headline."
  it('a raise, a re-raise and a clear each change the headline; a refresh does not', () => {
    const now = at(60);
    const raised = build([raise(22, 'warning')]);
    const reRaised = addPayload(raised, raise(28, 'critical'));
    const refreshed = addPayload(reRaised, sustain(32, 'critical'));
    const cleared = addPayload(refreshed, clear(50));
    const lines = [raised, reRaised, refreshed, cleared].map(t => headline(conditionOf(t), now));
    expect(lines).toEqual([
      'warning | open for 38 s',
      'critical | open for 38 s',
      'critical | open for 38 s',
      'cleared | lasted 28 s',
    ]);
  });

  it('keeps the latest raised band as the condition band, a Q2 downgrade included', () => {
    expect(conditionOf(build(SECTION_5_4.slice(0, 6))).current.severity).toBe('warning');
  });

  // Section 11: "Elapsed time is shown while a condition is open."
  it('shows the elapsed time while open, and the episodes when above 1 after the clear', () => {
    const open = build([raise(22, 'critical')]);
    expect(headline(conditionOf(open), at(50))).toBe('critical | open for 28 s');
    const closed = build([raise(22, 'critical'), graded(48, 'critical', { episodeCount: 3 }), clear(84)]);
    expect(headline(conditionOf(closed), at(200))).toBe('cleared | lasted 62 s | 3 episodes');
    const one = build([raise(22, 'critical'), graded(48, 'critical', { episodeCount: 1 }), clear(84)]);
    expect(headline(conditionOf(one), at(200))).toBe('cleared | lasted 62 s');
  });

  it('marks an open condition unconfirmed while provisional, and drops the mark on the confirming refresh', () => {
    const provisional = build([raise(22, 'warning', { provisional: true })]);
    expect(headline(conditionOf(provisional), at(30))).toBe('warning | open for 8 s | unconfirmed');
    const confirmed = addPayload(provisional, payload({ state: 'refresh', eventTimestamp: at(23) }));
    expect(headline(conditionOf(confirmed), at(30))).toBe('warning | open for 8 s');
  });

  // Section 11: "A config_error payload renders nothing." (R-233, S-119: the guard is unchanged.)
  it('leaves the timeline unchanged (same reference) for a config_error', () => {
    const empty: DetectTimeline = [];
    const configError = payload({
      state: 'config_error',
      peerConnectionId: null,
      streamId: null,
      conditionId: undefined,
      direction: undefined,
    });
    expect(addPayload(empty, configError)).toBe(empty);
    const withCondition = build([payload({})]);
    expect(addPayload(withCondition, configError)).toBe(withCondition);
  });

  it('does not change the timeline it is given', () => {
    const before = build([payload({}), graded(48, 'warning', { impairedShare: 0.5 })]);
    const snapshot = JSON.stringify(before);
    addPayload(before, clear(84));
    addPayload(before, graded(96, 'critical', { impairedShare: 0.9 }));
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  it('keys a payload with no condition id by its state and time, and groups it with no direction', () => {
    const timeline = build([payload({ conditionId: undefined, direction: undefined, signalId: undefined })]);
    expect(timeline[0].direction).toBeUndefined();
    expect(timeline[0].signals[0].conditions[0].conditionId).toBe(`raised@${T0}`);
  });
});

describe('the measurement block (UI file section 5.2)', () => {
  // Section 11: "A condition with no Q3 payload yet shows the single line measuring ..., and that line goes when the
  // first Q3 payload arrives."
  it('is the single line "measuring" before the first Q3 payload, and is replaced by the values when it arrives', () => {
    const open = build([raise(22, 'critical'), sustain(32, 'critical')]);
    expect(measurementLines(conditionOf(open))).toEqual(['measuring']);
    expect(needsEscalation(conditionOf(open))).toBe(false);
    const measured = addPayload(
      open,
      graded(48, 'critical', {
        severityMetrics: { pooled: 0.042, p90: 0.081 },
        impairedShare: 0.58,
        impairedShareSpanMs: 48000,
        episodeCount: 2,
        routingWorthy: true,
      })
    );
    expect(measurementLines(conditionOf(measured))).toEqual(['Impaired 58% of the last 48 s', '2 episodes']);
    expect(needsEscalation(conditionOf(measured))).toBe(true);
    expect(measurementLines(conditionOf(addPayload(measured, sustain(64, 'critical'))))).not.toContain('measuring');
  });

  // Message 9aacf201: a condition that opens and clears with no Q3 payload is never graded, and "measuring" is false
  // once it is over. No Q3 payload can arrive for a cleared condition, so the line is final.
  it('reads "not graded", never "measuring", for a condition that cleared with no Q3 payload', () => {
    const condition = conditionOf(build([raise(22, 'warning'), sustain(32, 'warning'), clear(40)]));
    expect(measurementLines(condition, T0)).toEqual(['not graded']);
    expect(measurementLines(condition, T0).join(' ')).not.toMatch(/[0-9]/);
  });

  // Message 9aacf201: on a clear the block becomes history. "the last 36 s" is then false, and a bare "need
  // escalation" reads as an instruction that still stands.
  it('turns the block into one past-tense line on a clear, anchored to the time it was graded', () => {
    const measured = build([
      raise(22, 'critical'),
      graded(48, 'critical', { impairedShare: 0.86, impairedShareSpanMs: 36000, routingWorthy: true }),
    ]);
    expect(measurementLines(conditionOf(measured), T0)).toEqual(['Impaired 86% of the last 36 s']);
    expect(needsEscalation(conditionOf(measured))).toBe(true);
    const cleared = conditionOf(addPayload(measured, clear(91)));
    expect(measurementLines(cleared, T0)).toEqual(['Graded at 00:48 | impaired 86% of 36 s | escalation was needed']);
    expect(needsEscalation(cleared)).toBe(false);
  });

  it('says escalation was not needed on a clear whose last grade said no', () => {
    const cleared = conditionOf(
      build([
        raise(22, 'warning'),
        graded(48, 'warning', {
          impairedShare: 0.33,
          impairedShareSpanMs: 43000,
          routingWorthy: false,
          episodeCount: 2,
        }),
        clear(60),
      ])
    );
    expect(measurementLines(cleared, T0)).toEqual([
      'Graded at 00:48 | impaired 33% of 43 s | 2 episodes | escalation was not needed',
    ]);
  });

  // Message 9aacf201: the Q3 payload of a coinciding close arrives before the clear, so the final grade is the one
  // shown; a Q3 payload is never dropped because its condition cleared in the same batch.
  it('takes the grade of a Q3 payload that arrives in the same batch as the clear', () => {
    const cleared = conditionOf(
      build([
        raise(22, 'critical'),
        graded(48, 'critical', { impairedShare: 0.9, impairedShareSpanMs: 48000, routingWorthy: true }),
        graded(96, 'warning', { impairedShare: 0.2, impairedShareSpanMs: 48000, routingWorthy: false }),
        clear(96),
      ])
    );
    expect(measurementLines(cleared, T0)).toEqual([
      'Graded at 01:36 | impaired 20% of 48 s | escalation was not needed',
    ]);
  });

  // Section 11: "A payload with no direction, no impairedShare and no severityMetrics still renders, with those parts
  // left out and never shown as zero."
  it('leaves out values the Q3 payload does not carry, and never shows them as zero', () => {
    const bare = conditionOf(build([raise(22, 'warning'), graded(48, 'warning', { episodeCount: 0 })]));
    expect(measurementLines(bare)).toEqual([]);
    const shareOnly = conditionOf(build([raise(22, 'warning'), graded(48, 'warning', { impairedShare: 0.25 })]));
    expect(measurementLines(shareOnly)).toEqual(['Impaired 25%']);
    const notWorthy = conditionOf(
      build([raise(22, 'warning'), graded(48, 'warning', { routingWorthy: false, episodeCount: 1 })])
    );
    expect(measurementLines(notWorthy)).toEqual([]);
    expect(needsEscalation(notWorthy)).toBe(false);
    expect(needsEscalation(shareOnly)).toBe(false);
  });

  // Review of 2026-12-18: routingWorthy reads "need escalation", shown apart from the measurement lines.
  it('reports need escalation from the newest Q3 payload only, and never as a measurement line', () => {
    const worthyOnly = conditionOf(build([raise(22, 'critical'), graded(48, 'critical', { routingWorthy: true })]));
    expect(measurementLines(worthyOnly)).toEqual([]);
    expect(needsEscalation(worthyOnly)).toBe(true);
    const thenNot = conditionOf(
      build([
        raise(22, 'critical'),
        graded(48, 'critical', { routingWorthy: true }),
        graded(96, 'critical', { routingWorthy: false }),
      ])
    );
    expect(needsEscalation(thenNot)).toBe(false);
  });

  it('takes the newest Q3 payload, not an older one', () => {
    const condition = conditionOf(
      build([
        raise(22, 'warning'),
        graded(48, 'warning', { impairedShare: 0.9 }),
        graded(96, 'warning', { impairedShare: 0.1 }),
      ])
    );
    expect(measurementLines(condition)).toEqual(['Impaired 10%']);
  });

  // Review of 2026-12-18: the level statistics are not shown in the panel; they are kept for the popup's detail.
  it('does not show the level statistics (severityMetrics), but keeps them for the popup', () => {
    const condition = conditionOf(
      build([raise(22, 'warning'), graded(48, 'warning', { severityMetrics: { pooled: 2.77, p90: 3.1 } })])
    );
    expect(measurementLines(condition)).toEqual([]);
    expect(condition.current.measurement!.severityMetrics).toEqual({ pooled: 2.77, p90: 3.1 });
  });
});

describe('the event list (UI file section 5.4)', () => {
  it('renders the section 5.4 example row for row', () => {
    expect(rowTexts(conditionOf(build(SECTION_5_4)))).toEqual([
      '00:22.0  [ raised | warning ]',
      '00:28.0  [ re-raised | warning -> critical ]',
      '00:32.0  [ sustain | critical ]',
      '00:48.0  [ sustain | critical ] + [ need escalation -> yes | critical ]',
      '01:04.0  [ re-raised | critical -> warning ]',
      '01:24.0  [ cleared ]',
    ]);
  });

  // Section 11: "Two events with the same condition id and timestamp render as one row in the event list, with one
  // badge per closed window." The grouping key is conditionId plus eventTimestamp.
  it('puts the events of one condition at one timestamp on one row, one decision per event', () => {
    const rows = eventRows(conditionOf(build(SECTION_5_4)));
    const row = rows.find(r => r.eventTimestamp === at(48));
    expect(row && row.key).toBe(rowKey('c-1', at(48)));
    expect(row && row.events.length).toBe(2);
    expect(row && row.decisions.length).toBe(2);
    expect(rows).toHaveLength(6);
  });

  it('keeps two conditions at one timestamp on separate rows of their own lists', () => {
    const timeline = build([raise(22, 'warning'), raise(22, 'warning', { conditionId: 'c-2' })]);
    expect(eventRows(conditionOf(timeline, 'c-1'))).toHaveLength(1);
    expect(eventRows(conditionOf(timeline, 'c-2'))).toHaveLength(1);
  });

  // Case 7 (added by the build prompt): Q1 runs before Q2 on a closing sample, so a Q1 escalation and a Q2 downgrade
  // give two raised events at one timestamp; they share one row, in arrival order (orderAtClose).
  it('case 7: a Q1 escalation and a Q2 downgrade at one timestamp share one row, in arrival order', () => {
    const condition = conditionOf(
      build([raise(22, 'warning'), raise(48, 'critical'), raise(48, 'warning', { window: 'W2', question: 'Q2' })])
    );
    expect(rowTexts(condition)[1]).toBe(
      '00:48.0  [ re-raised | warning -> critical ] + [ re-raised | critical -> warning ]'
    );
  });

  // Section 11: "A state refresh with question Q2 renders sustain; with question Q3 it renders the routing chip and no
  // state word."
  it('renders a Q2 refresh as sustain, and a Q3 refresh as the routing chip with no state word', () => {
    const q2 = decisionOf({ state: 'refresh', question: 'Q2', severity: 'critical', eventTimestamp: 1 }, []);
    const q3 = decisionOf(
      {
        state: 'refresh',
        question: 'Q3',
        severity: 'critical',
        routingWorthy: false,
        routingSeverity: 'warning',
        eventTimestamp: 1,
      },
      []
    );
    expect([q2.kind, q2.text]).toEqual(['sustain', '[ sustain | critical ]']);
    expect([q3.kind, q3.text]).toEqual(['routing', '[ need escalation -> no | warning ]']);
    expect(q3.text).not.toMatch(/sustain|refresh|raised|cleared/);
  });

  // Review of 2026-12-18: the chip reads "need escalation", and only a yes is marked for the red style.
  it('marks only a yes routing chip for escalation', () => {
    const chip = (routingWorthy?: boolean) =>
      decisionOf(
        { state: 'refresh', question: 'Q3', routingWorthy, routingSeverity: 'critical', eventTimestamp: 1 },
        []
      );
    expect([chip(true).text, chip(true).escalate]).toEqual(['[ need escalation -> yes | critical ]', true]);
    expect([chip(false).text, chip(false).escalate]).toEqual(['[ need escalation -> no | critical ]', undefined]);
    expect([chip(undefined).text, chip(undefined).escalate]).toEqual([
      '[ need escalation -> n/a | critical ]',
      undefined,
    ]);
    expect(decisionOf({ state: 'raised', severity: 'critical', eventTimestamp: 1 }, []).escalate).toBeUndefined();
  });

  it('renders the Q1 refresh that confirms a provisional raise as sustain, with no unconfirmed mark', () => {
    const condition = conditionOf(
      build([raise(22, 'warning', { provisional: true }), payload({ state: 'refresh', eventTimestamp: at(23) })])
    );
    expect(rowTexts(condition)).toEqual([
      '00:22.0  [ raised | warning | unconfirmed ]',
      '00:23.0  [ sustain | warning ]',
    ]);
  });

  // Section 11: "A condition opened by Q2 renders raised, like one opened by Q1."
  it('renders a condition opened by Q2 as raised, like one opened by Q1', () => {
    const byQ2 = conditionOf(build([raise(32, 'warning', { window: 'W2', question: 'Q2' })]));
    const byQ1 = conditionOf(build([raise(32, 'warning')]));
    expect(rowTexts(byQ2)).toEqual(rowTexts(byQ1));
    expect(rowTexts(byQ2)).toEqual(['00:32.0  [ raised | warning ]']);
  });

  // Section 11: "A band change renders re-raised with previous -> current."
  it('renders a band change as re-raised with the earlier band, an arrow, and this band', () => {
    const condition = conditionOf(
      build([raise(22, 'critical'), raise(64, 'warning', { window: 'W2', question: 'Q2' })])
    );
    expect(rowTexts(condition)[1]).toBe('01:04.0  [ re-raised | critical -> warning ]');
  });

  // Section 11: "A raised event with no earlier event for its condition id renders raised with the band alone and no
  // arrow." (The panel mounted mid-call: the fallback is explicit, never an invented arrow.)
  it('renders a raised event with no earlier event for its condition as raised, the band alone, no arrow', () => {
    const condition = conditionOf(build([raise(28, 'critical')]));
    expect(rowTexts(condition)).toEqual(['00:28.0  [ raised | critical ]']);
    expect(rowTexts(condition)[0]).not.toContain('->');
  });

  // Section 11: "A sustain row never carries a band arrow and is never re-raised."
  it('never gives a sustain row a band arrow, or the word re-raised', () => {
    const rows = eventRows(conditionOf(build(SECTION_5_4)));
    const sustains = rows.reduce<string[]>(
      (all, r) => all.concat(r.decisions.filter(d => d.kind === 'sustain').map(d => d.text)),
      []
    );
    expect(sustains).toEqual(['[ sustain | critical ]', '[ sustain | critical ]']);
    sustains.forEach(text => expect(text).not.toMatch(/->|re-raised/));
  });

  // Section 11: "A raised or refresh row carries exactly one unlabelled band, from severity."
  it('gives a raised or sustain decision exactly one band, from severity', () => {
    const bands = /\b(informational|warning|critical)\b/g;
    const raised = decisionOf({ state: 'raised', severity: 'warning', eventTimestamp: 1 }, []);
    const sustained = decisionOf(
      { state: 'refresh', question: 'Q2', severity: 'informational', eventTimestamp: 1 },
      []
    );
    expect((raised.text.match(bands) || []).length).toBe(1);
    expect((sustained.text.match(bands) || []).length).toBe(1);
    expect(sustained.text).toContain('informational');
  });

  // Section 11: "Every decision on a row is wrapped in square brackets, including a row with only one." and "| separates
  // the parts of one decision inside its brackets; + separates two decisions on one row, between their brackets."
  it('wraps every decision in brackets, joins its parts with | and two decisions with +', () => {
    const rows = eventRows(conditionOf(build(SECTION_5_4)));
    rows.forEach(row =>
      row.decisions.forEach(d => {
        expect(d.text).toMatch(/^\[ .+ \]$/);
        expect(d.text).not.toContain('+');
      })
    );
    const joined = rows.map(r => r.decisions.map(d => d.text).join(' + '));
    expect(joined[3]).toBe('[ sustain | critical ] + [ need escalation -> yes | critical ]');
    expect(joined[0]).toBe('[ raised | warning ]');
  });

  // Section 11: "A Q3 close appends [ need routing -> yes|no | <severity> ], in that order, ... joined to the rest of
  // the row with +." The chip goes last, after the state decisions, whatever the arrival order.
  it('puts the routing chip last on its row, its band from routingSeverity, not from severity', () => {
    const condition = conditionOf(
      build([
        raise(22, 'critical'),
        graded(48, 'critical', { routingWorthy: true, routingSeverity: 'warning' }),
        sustain(48, 'critical'),
      ])
    );
    expect(rowTexts(condition)[1]).toBe('00:48.0  [ sustain | critical ] + [ need escalation -> yes | warning ]');
  });

  // Case 6: a raise or a clear can coincide with a Q3 close.
  it('case 6: a raise and a clear each share a row with a Q3 close', () => {
    const raisedRow = conditionOf(
      build([raise(48, 'warning'), graded(48, 'warning', { routingWorthy: false, routingSeverity: 'warning' })])
    );
    expect(rowTexts(raisedRow)).toEqual(['00:48.0  [ raised | warning ] + [ need escalation -> no | warning ]']);
    const clearedRow = conditionOf(
      build([
        raise(22, 'warning'),
        graded(96, 'warning', { routingWorthy: false, routingSeverity: 'warning' }),
        clear(96),
      ])
    );
    expect(rowTexts(clearedRow)[1]).toBe('01:36.0  [ cleared ] + [ need escalation -> no | warning ]');
  });

  // Section 11: "The Q3 segment renders alone when the Q2 step emitted nothing at that close." (Case 5.)
  it('case 5: renders the Q3 chip alone, with no +, when nothing else happened at that close', () => {
    const condition = conditionOf(
      build([raise(22, 'critical'), graded(48, 'critical', { routingWorthy: true, routingSeverity: 'critical' })])
    );
    expect(rowTexts(condition)[1]).toBe('00:48.0  [ need escalation -> yes | critical ]');
  });

  // Section 11: "need routing n/a is rendered when routingWorthy is absent, and the routing band is still shown, so the
  // segment's shape never varies."
  it('renders need escalation -> n/a when routingWorthy is absent, and keeps the routing band', () => {
    const condition = conditionOf(
      build([raise(22, 'critical'), graded(48, 'critical', { routingSeverity: 'warning' })])
    );
    expect(rowTexts(condition)[1]).toBe('00:48.0  [ need escalation -> n/a | warning ]');
    const noBand = conditionOf(build([raise(22, 'critical'), graded(48, 'critical', {})]));
    expect(rowTexts(noBand)[1]).toBe('00:48.0  [ need escalation -> n/a | none ]');
  });

  // Section 11: "A cleared row carries no band, except cleared | observation ended when clearCause is
  // observation_ended." (Case 4; decision 9.6.)
  it('gives a cleared row no band, and names observation ended from clearCause', () => {
    const plain = decisionOf({ state: 'cleared', severity: 'critical', eventTimestamp: 1 }, []);
    const ended = decisionOf(
      { state: 'cleared', severity: 'critical', clearCause: 'observation_ended', eventTimestamp: 1 },
      []
    );
    expect(plain.text).toBe('[ cleared ]');
    expect(ended.text).toBe('[ cleared | observation ended ]');
  });

  // Section 11: "Every word on a row comes from a field of that event. No value is derived by comparing one event with
  // another." The one named exception is raised against re-raised and the band arrow.
  it('takes every word from the event itself, except raised against re-raised and the band arrow', () => {
    const histories: TimelineEvent[][] = [
      [],
      [{ state: 'raised', severity: 'critical', eventTimestamp: 1 }],
      [
        { state: 'raised', severity: 'informational', eventTimestamp: 1 },
        { state: 'refresh', severity: 'warning', question: 'Q2', eventTimestamp: 2 },
      ],
    ];
    const others: TimelineEvent[] = [
      { state: 'refresh', question: 'Q2', severity: 'critical', eventTimestamp: 3 },
      {
        state: 'refresh',
        question: 'Q3',
        severity: 'critical',
        routingWorthy: true,
        routingSeverity: 'warning',
        eventTimestamp: 3,
      },
      { state: 'cleared', severity: 'critical', clearCause: 'observation_ended', eventTimestamp: 3 },
    ];
    others.forEach(event => {
      const texts = histories.map(h => decisionOf(event, h).text);
      expect(texts).toEqual(texts.map(() => texts[0]));
    });
    const raised: TimelineEvent = { state: 'raised', severity: 'warning', eventTimestamp: 3 };
    expect(histories.map(h => decisionOf(raised, h).text)).toEqual([
      '[ raised | warning ]',
      '[ re-raised | critical -> warning ]',
      '[ re-raised | warning -> warning ]',
    ]);
  });

  // Section 11: "The event list shows raised, re-raised, sustain and cleared, never refresh, W1, W2, W3, Q1, Q2 or Q3,
  // outside a tooltip." The tooltip keeps the raw state, window, question, codes and ids.
  it('shows no payload word refresh and no window or question code, and keeps them in the tooltip', () => {
    const condition = conditionOf(
      build([
        raise(22, 'warning', { reason: 'test_reason', contributingFactors: ['test_factor'] }),
        ...SECTION_5_4.slice(1, 4),
        graded(96, 'critical', { mainFactor: 'test_main_factor' }),
      ])
    );
    const rows = eventRows(condition);
    const visible = rows.map(r => r.decisions.map(d => d.text).join(' + ')).join('\n');
    expect(visible).not.toMatch(
      /refresh|\bW[1-4]\b|\bQ[1-4]\b|test_reason|test_factor|test_main_factor|pc-a|stream-1|c-1/
    );
    expect(rows[0].tooltip).toContain('raised W1/Q1');
    expect(rows[0].tooltip).toContain('reason test_reason');
    expect(rows[0].tooltip).toContain('factors test_factor');
    expect(rows[0].tooltip).toContain('peer connection pc-a stream stream-1 condition c-1');
    expect(rows[2].tooltip).toContain('refresh W2/Q2');
    expect(rows[rows.length - 1].tooltip).toContain('main factor test_main_factor');
  });

  it('formats times from the origin as minutes, seconds and tenths, and never below zero', () => {
    expect(relativeTime(at(84), T0)).toBe('01:24.0');
    expect(relativeTime(at(5.55), T0)).toBe('00:05.6');
    expect(relativeTime(T0 - 5000, T0)).toBe('00:00.0');
    expect(earliestEvent(build(SECTION_5_4))).toBe(at(22));
    expect(earliestEvent([])).toBeUndefined();
  });
});

describe('group summaries and order (UI file section 5.3)', () => {
  it('summarizes the worst open band, the open count and the oldest open time, from current state', () => {
    const timeline = build([
      raise(22, 'warning'),
      raise(30, 'critical', { conditionId: 'c-2', streamId: 'stream-2' }),
      raise(10, 'informational', { conditionId: 'c-3', streamId: 'stream-3' }),
      clear(40, { conditionId: 'c-3', streamId: 'stream-3' }),
    ]);
    const summary = summarize(timeline[0]);
    expect([summary.worst, summary.openCount, summary.oldestRaisedAt]).toEqual(['critical', 2, at(22)]);
    expect(openConditionCount(timeline)).toBe(2);
  });

  // Section 11: "The group header ... does not change on a refresh that changes neither."
  it('does not change a summary on a refresh that changes neither the band nor the state', () => {
    const before = build([raise(22, 'critical')]);
    const after = addPayload(
      addPayload(before, sustain(32, 'critical')),
      graded(48, 'critical', { impairedShare: 0.9 })
    );
    expect(summarize(after[0])).toEqual(summarize(before[0]));
  });

  // Message c94d46b4: a group opens on a raise at warning or critical and stays open through the clear, so the
  // cleared condition can be read without a click. Only an informational-only group stays collapsed.
  it('is collapsed only until a raise at warning or critical arrives, and stays open through the clear', () => {
    const nothing = build([]);
    const informational = build([raise(22, 'informational')]);
    const warning = build([raise(22, 'warning')]);
    const cleared = build([raise(22, 'critical'), clear(40)]);
    expect([informational, warning, cleared].map(t => collapsedByDefault(summarize(t[0])))).toEqual([
      true,
      false,
      false,
    ]);
    expect(nothing).toEqual([]);
  });

  it('counts each raise or re-raise at warning or critical, which opens the group', () => {
    const timeline = build([
      raise(10, 'informational'),
      raise(22, 'warning'),
      raise(28, 'critical'),
      sustain(32, 'critical'),
    ]);
    expect(summarize(timeline[0]).alertingRaises).toBe(2);
  });

  // Message 9aacf201: the order never depends on the band, so a re-raise or a downgrade never makes the rows jump,
  // and the reading order agrees with the stream numbering.
  it('orders open conditions oldest first and cleared ones last; signal groups by worst band', () => {
    const timeline = build([
      raise(10, 'warning', { conditionId: 'a' }),
      raise(12, 'critical', { conditionId: 'b' }),
      raise(14, 'critical', { conditionId: 'c' }),
      raise(5, 'critical', { conditionId: 'd' }),
      clear(20, { conditionId: 'd' }),
      raise(16, 'critical', { signalId: 'voice.jitter.high', conditionId: 'e' }),
    ]);
    expect(orderedConditions(timeline[0].signals[0]).map(c => c.conditionId)).toEqual(['a', 'b', 'c', 'd']);
    const downgraded = addPayload(timeline, raise(30, 'warning', { conditionId: 'b' }));
    expect(orderedConditions(downgraded[0].signals[0]).map(c => c.conditionId)).toEqual(['a', 'b', 'c', 'd']);
    const signals = build([
      raise(10, 'warning'),
      raise(12, 'critical', { signalId: 'voice.jitter.high', conditionId: 'j' }),
    ]);
    expect(orderedSignals(signals[0]).map(s => s.signalId)).toEqual(['voice.jitter.high', SIGNAL_1_ID]);
  });

  // Message 9aacf201: one signal on several inbound streams stacks several conditions under one title, and their
  // lifetimes can overlap. A number per stream tells them apart; one stream needs none.
  it('numbers the streams of a signal group by first appearance, and labels nothing when there is one stream', () => {
    const oneStream = build([raise(10, 'warning'), raise(20, 'critical', { conditionId: 'c-2' })]);
    expect(streamLabels(oneStream[0].signals[0])).toEqual({});
    const three = build([
      raise(10, 'critical', { conditionId: 'a', streamId: 'stream-a' }),
      raise(12, 'critical', { conditionId: 'b', streamId: 'stream-b' }),
      raise(14, 'critical', { conditionId: 'c', streamId: 'stream-c' }),
      clear(30, { conditionId: 'a', streamId: 'stream-a' }),
      raise(40, 'warning', { conditionId: 'a2', streamId: 'stream-a' }),
    ]);
    expect(streamLabels(three[0].signals[0])).toEqual({
      a: 'stream 1',
      b: 'stream 2',
      c: 'stream 3',
      a2: 'stream 1',
    });
  });

  // Section 11: "A group label is Incoming, Outgoing, Network path, This device or This session, and nothing longer."
  it('labels the five directions with the direction word alone', () => {
    expect(DIRECTION_LABELS).toEqual({
      inbound: 'Incoming',
      outbound: 'Outgoing',
      path: 'Network path',
      device: 'This device',
      session: 'This session',
    });
  });
});

// Review of 2026-12-18: a popup for each new problem at warning or critical.
describe('the degradation popup rule (alertOf)', () => {
  it('fires for a raise at warning or critical that opens a condition, never for informational', () => {
    expect(alertOf([], raise(22, 'warning'))).toEqual({
      conditionId: 'c-1',
      signalId: SIGNAL_1_ID,
      direction: 'inbound',
      severity: 'warning',
      provisional: false,
      eventTimestamp: at(22),
    });
    expect(alertOf([], raise(22, 'critical'))!.severity).toBe('critical');
    expect(alertOf([], raise(22, 'informational'))).toBeUndefined();
    expect(alertOf([], raise(22, undefined))).toBeUndefined();
  });

  it('fires for a band change of an open condition either way, and not for the same band (message b8ead2d9)', () => {
    const warning = build([raise(22, 'warning')]);
    expect(alertOf(warning, raise(28, 'critical'))).toMatchObject({
      severity: 'critical',
      previousSeverity: 'warning',
    });
    expect(alertOf(warning, raise(28, 'warning'))).toBeUndefined();
    expect(alertOf(build([raise(22, 'critical')]), raise(64, 'warning'))).toMatchObject({
      severity: 'warning',
      previousSeverity: 'critical',
    });
    const informational = build([raise(22, 'informational')]);
    expect(alertOf(informational, raise(28, 'warning'))).toMatchObject({ previousSeverity: 'informational' });
  });

  it('fires once when the Q3 escalation verdict turns yes, and never again (message b8ead2d9)', () => {
    const open = build([raise(22, 'warning')]);
    const turn = alertOf(open, graded(48, 'warning', { routingWorthy: true, routingSeverity: 'critical' }));
    expect(turn).toMatchObject({ severity: 'critical', escalation: true, eventTimestamp: at(48) });
    expect(turn).not.toHaveProperty('previousSeverity');
    // The same yes at the next W3 block says nothing new.
    const already = build([raise(22, 'warning'), graded(48, 'warning', { routingWorthy: true })]);
    expect(alertOf(already, graded(96, 'warning', { routingWorthy: true }))).toBeUndefined();
    // A no, and a yes on a condition that has already cleared, are not toasts either.
    expect(alertOf(open, graded(48, 'warning', { routingWorthy: false }))).toBeUndefined();
    const cleared = build([raise(22, 'warning'), clear(60)]);
    expect(alertOf(cleared, graded(96, 'warning', { routingWorthy: true }))).toBeUndefined();
  });

  it('never fires for a sustain, a plain Q3 refresh, a clear or a config_error', () => {
    const open = build([raise(22, 'warning')]);
    expect(alertOf(open, sustain(32, 'critical'))).toBeUndefined();
    expect(alertOf(open, graded(48, 'critical'))).toBeUndefined();
    expect(alertOf(open, clear(60))).toBeUndefined();
    expect(alertOf(open, payload({ state: 'config_error', severity: 'critical' }))).toBeUndefined();
  });

  it('treats a raise after the clear as a new problem, with no arrow', () => {
    const cleared = build([raise(22, 'critical'), clear(60)]);
    const alert = alertOf(cleared, raise(90, 'warning'));
    expect(alert).toMatchObject({ severity: 'warning', eventTimestamp: at(90) });
    expect(alert).not.toHaveProperty('previousSeverity');
  });

  it('keeps provisional, and works for a payload with no condition id, signal or direction', () => {
    expect(alertOf([], raise(22, 'warning', { provisional: true }))!.provisional).toBe(true);
    const bare = alertOf(
      [],
      raise(22, 'critical', { conditionId: undefined, signalId: undefined, direction: undefined })
    );
    expect(bare).toEqual({
      conditionId: `raised@${at(22)}`,
      severity: 'critical',
      provisional: false,
      eventTimestamp: at(22),
    });
  });

  // Review of 2026-12-18: the popup reads as a plain message, not keywords.
  describe('the popup message', () => {
    /** The message for `last` arriving on `before`, read against the timeline after it, as the panel does. */
    const messageFor = (before: DetectPayload[], last: DetectPayload, after: DetectPayload[] = []) => {
      const start = build(before);
      const alert = alertOf(start, last)!;
      return alertMessage(alert, [last, ...after].reduce<DetectTimeline>(addPayload, start));
    };

    it('says who is affected, how badly, and what to check', () => {
      expect(messageFor([], raise(22, 'warning'))).toBe('Incoming audio is affected. Check your network.');
      expect(messageFor([], raise(22, 'critical', { direction: 'outbound' }))).toBe(
        'Outgoing audio is badly affected. Check your network.'
      );
      expect(messageFor([], raise(22, 'warning', { direction: 'path' }))).toBe(
        'Your network connection is affected. Check your network.'
      );
      expect(messageFor([], raise(22, 'warning', { direction: 'session' }))).toBe(
        'This call is affected. Check your network.'
      );
      expect(messageFor([], raise(22, 'warning', { direction: 'device' }))).toBe(
        'This device is affected. Check your device.'
      );
      expect(messageFor([], raise(22, 'critical', { direction: undefined }))).toBe(
        'This call is badly affected. Check your network.'
      );
    });

    it('says it has got worse on an escalation, until the band changes again', () => {
      expect(messageFor([raise(22, 'warning')], raise(28, 'critical'))).toBe(
        'Incoming audio has got worse and is now badly affected. Check your network.'
      );
      expect(messageFor([raise(22, 'warning')], raise(28, 'critical'), [raise(64, 'warning')])).toBe(
        'Incoming audio is affected. Check your network.'
      );
      expect(messageFor([raise(22, 'informational')], raise(28, 'warning'), [raise(64, 'informational')])).toBe(
        'Incoming audio is slightly affected. Check your network.'
      );
    });

    it('says when the problem is not confirmed yet, and drops it once confirmed', () => {
      const provisional = raise(22, 'warning', { provisional: true });
      expect(messageFor([], provisional)).toBe(
        'Incoming audio is affected. This is not confirmed yet. Check your network.'
      );
      expect(messageFor([], provisional, [sustain(32, 'warning')])).toBe(
        'Incoming audio is affected. Check your network.'
      );
      const alert = alertOf([], provisional)!;
      expect(alertMessage(alert)).toBe('Incoming audio is affected. This is not confirmed yet. Check your network.');
    });

    it('adds the measured level once a Q3 payload carries it, worded per signal', () => {
      const loss = { signalId: 'voice.loss.outbound', direction: 'outbound' as const };
      expect(
        messageFor([], raise(22, 'warning', loss), [
          graded(48, 'warning', { ...loss, severityMetrics: { pooled: 0.042 } }),
        ])
      ).toBe('Outgoing audio is affected (4.2% of audio packets lost). Check your network.');
      expect(
        messageFor([], raise(22, 'critical', loss), [
          graded(48, 'critical', { ...loss, severityMetrics: { pooled: 0.256 } }),
        ])
      ).toBe('Outgoing audio is badly affected (26% of audio packets lost). Check your network.');
      const inLoss = { signalId: 'voice.loss.inbound' };
      expect(
        messageFor([], raise(22, 'warning', inLoss), [
          graded(48, 'warning', { ...inLoss, severityMetrics: { pooled: 0.05 } }),
        ])
      ).toBe('Incoming audio is affected (5% of audio packets lost). Check your network.');
      const rtt = { signalId: 'voice.rtt.high', direction: 'path' as const };
      expect(
        messageFor([], raise(22, 'warning', rtt), [
          graded(48, 'warning', { ...rtt, severityMetrics: { pooled: 412.6 } }),
        ])
      ).toBe('Your network connection is affected (round-trip delay 413 ms). Check your network.');
    });

    it('leaves the level out before the first Q3, for eMOS, for a signal with no wording, and for a missing value', () => {
      const emos = { signalId: 'voice.quality.emos' };
      expect(messageFor([], raise(22, 'critical', emos), [sustain(32, 'critical', emos)])).toBe(
        'Incoming audio is badly affected. Check your network.'
      );
      // The eMOS score carries no wording, so a graded eMOS payload still shows no number (review of 2026-12-18).
      expect(
        messageFor([], raise(22, 'critical', emos), [
          graded(48, 'critical', { ...emos, severityMetrics: { pooled: 2.43 } }),
        ])
      ).toBe('Incoming audio is badly affected. Check your network.');
      const jitter = { signalId: 'voice.jitter.high' };
      expect(
        messageFor([], raise(22, 'warning', jitter), [
          graded(48, 'warning', { ...jitter, severityMetrics: { pooled: 45 } }),
        ])
      ).toBe('Incoming audio is affected. Check your network.');
      expect(
        messageFor([], raise(22, 'warning', emos), [graded(48, 'warning', { ...emos, severityMetrics: { p90: 3 } })])
      ).toBe('Incoming audio is affected. Check your network.');
      expect(popupLevel(undefined)).toBeUndefined();
      expect(popupLevel(conditionOf(build([raise(22, 'warning', { conditionId: 'c-1', signalId: undefined })])))).toBe(
        undefined
      );
    });

    it('takes the band for the colour from the open condition, else from the alert', () => {
      const alert = alertOf(build([raise(22, 'warning')]), raise(28, 'critical'))!;
      expect(popupSeverity(alert, [])).toBe('critical');
      expect(popupSeverity(alert, build([raise(22, 'warning'), raise(28, 'critical'), raise(64, 'warning')]))).toBe(
        'warning'
      );
      expect(popupSeverity(alert, build([raise(22, 'warning'), raise(28, 'critical'), clear(70)]))).toBe('critical');
    });
  });

  it('reports the popup open while its condition is open, and closed once it clears', () => {
    const alert = alertOf([], raise(22, 'warning'))!;
    const open = build([raise(22, 'warning')]);
    expect(alertStillOpen(open, alert)).toBe(true);
    expect(alertStillOpen(addPayload(open, clear(60)), alert)).toBe(false);
    expect(alertStillOpen([], alert)).toBe(false);
  });

  // Message 487b7b29: a clear that ends a problem the viewer was told about earns a recovery card. Message 0e223938:
  // "announced" is a record, not the toasts on screen, because a toast hides itself after a few seconds.
  describe('the recovery card (message 487b7b29)', () => {
    const announced = { 'c-1': true };

    it("is found for a clear that ends an announced problem, and carries the payload's signal and direction", () => {
      expect(recoveryOf(announced, clear(60))).toEqual({
        conditionId: 'c-1',
        signalId: SIGNAL_1_ID,
        direction: 'inbound',
        eventTimestamp: at(60),
      });
    });

    it('is found even when the problem outlived its toast, which is why the record exists', () => {
      expect(recoveryOf(announced, clear(600))).toBeDefined();
    });

    it('is not found for a clear whose stream went away: nothing improved', () => {
      expect(recoveryOf(announced, clear(60, { clearCause: 'observation_ended' }))).toBeUndefined();
    });

    it('is not found for a problem that was never announced or whose toast the viewer closed', () => {
      expect(recoveryOf({}, clear(60))).toBeUndefined();
      expect(recoveryOf({ 'c-1': false }, clear(60))).toBeUndefined();
      expect(recoveryOf(announced, clear(60, { conditionId: 'c-other' }))).toBeUndefined();
    });

    it('is not found for anything but a clear: a downgrade is not a recovery', () => {
      expect(recoveryOf(announced, raise(64, 'warning'))).toBeUndefined();
      expect(recoveryOf(announced, sustain(64, 'critical'))).toBeUndefined();
      expect(recoveryOf(announced, graded(96, 'critical'))).toBeUndefined();
    });

    it('words the sentence with the same subject its problem card used', () => {
      expect(recoveryMessage(recoveryOf(announced, clear(60))!)).toBe('Incoming audio is back to normal.');
      expect(recoveryMessage(recoveryOf({ 'c-p': true }, clear(60, { direction: 'path', conditionId: 'c-p' }))!)).toBe(
        'Your network connection is back to normal.'
      );
      expect(
        recoveryMessage(recoveryOf({ 'c-n': true }, clear(60, { direction: undefined, conditionId: 'c-n' }))!)
      ).toBe('This call is back to normal.');
    });
  });
});
