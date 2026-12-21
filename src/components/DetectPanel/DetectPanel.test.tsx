import React from 'react';
import { act } from 'react-dom/test-utils';
import { mount, ReactWrapper } from 'enzyme';
import watchRTC from '@testrtc/watchrtc-sdk';

import DetectPanel, { DetectAlertPopup, DetectPanelView, DetectToast, TOAST_MS } from './DetectPanel';
import { addPayload, DetectTimeline } from '../../detect/detectTimeline';
import { DetectPayload } from '../../detect/detectPayload';
import demoProfile from '../../detect/cyara.demo@1.json';

jest.mock('@testrtc/watchrtc-sdk', () => ({
  __esModule: true,
  default: {
    subscribe: jest.fn(),
    unsubscribe: jest.fn(),
    detect: { describe: jest.fn() },
  },
}));

const T0 = 1000000;
const at = (seconds: number) => T0 + seconds * 1000;

const event = (overrides: Partial<DetectPayload>): DetectPayload => ({
  schemaVersion: 1,
  signalId: 'voice.loss.inbound',
  state: 'raised',
  severity: 'warning',
  direction: 'inbound',
  window: 'W1',
  question: 'Q1',
  peerConnectionId: 'pc-a',
  streamId: 'stream-1',
  conditionId: 'c-1',
  eventTimestamp: at(22),
  ...overrides,
});
const sustain = (s: number, o: Partial<DetectPayload> = {}) =>
  event({ state: 'refresh', severity: 'critical', window: 'W2', question: 'Q2', eventTimestamp: at(s), ...o });
const graded = (s: number, o: Partial<DetectPayload> = {}) =>
  event({ state: 'refresh', severity: 'critical', window: 'W3', question: 'Q3', eventTimestamp: at(s), ...o });

const build = (payloads: DetectPayload[]) => payloads.reduce<DetectTimeline>(addPayload, []);

const describeText = (id: string) =>
  id === 'voice.loss.inbound'
    ? { title: 'test loss title', description: 'test loss description' }
    : id === 'voice.rtt.high'
    ? { title: 'test rtt title', description: 'test rtt description' }
    : undefined;

/** The section 5.4 sequence: a raise, a re-raise, a sustain, a sustain with a Q3 close, a downgrade, a clear. */
const SECTION_5_4 = [
  event({
    severity: 'warning',
    eventTimestamp: at(22),
    reason: 'test_reason_code',
    contributingFactors: ['test_factor_code'],
  }),
  event({ severity: 'critical', eventTimestamp: at(28) }),
  sustain(32),
  graded(48, {
    routingWorthy: true,
    routingSeverity: 'critical',
    mainFactor: 'test_main_factor_code',
    impairedShare: 0.58,
    impairedShareSpanMs: 48000,
    severityMetrics: { pooled: 0.042, p90: 0.081 },
  }),
  sustain(48),
  event({ severity: 'warning', window: 'W2', question: 'Q2', eventTimestamp: at(64) }),
  event({ state: 'cleared', severity: 'warning', window: 'W2', question: 'Q2', eventTimestamp: at(84) }),
];

const view = (timeline: DetectTimeline, now = at(50)) =>
  mount(<DetectPanelView timeline={timeline} describe={describeText} now={now} startedAt={T0} />);

const byTestId = (wrapper: ReactWrapper, id: string) => wrapper.find(`[data-testid="${id}"]`).hostNodes();
const toggle = (header: ReactWrapper) => header.find('button').first();
const expandedOf = (header: ReactWrapper) => toggle(header).prop('aria-expanded');

/** Opens every collapsed group and event list, so the whole tree is in the text. */
function openAll(wrapper: ReactWrapper) {
  for (let pass = 0; pass < 4; pass++) {
    wrapper
      .find('button[aria-expanded=false]')
      .hostNodes()
      .forEach(b => {
        if (!b.prop('disabled')) b.simulate('click');
      });
    wrapper.update();
  }
}

describe('the Detect panel (RTC-5740, UI file sections 5 and 6)', () => {
  it('shows the open count, the direction label and its worst band, the title, the headline and the description', () => {
    const wrapper = view(build(SECTION_5_4.slice(0, 5)));
    expect(byTestId(wrapper, 'detect-open-count').text()).toBe('1 open');
    const direction = byTestId(wrapper, 'detect-direction-header');
    expect(direction.text()).toContain('Incoming');
    expect(direction.text()).toContain('critical');
    expect(byTestId(wrapper, 'detect-signal-header').text()).toContain('test loss title');
    expect(byTestId(wrapper, 'detect-headline').text()).toBe('critical | open for 28 s');
    expect(wrapper.text()).toContain('test loss description');
  });

  // Message 026e0f42: the signal group is a heading. It carries the title and the description and nothing else, and a
  // thin rule separates it from the conditions below.
  it('gives the signal group its title and description only, with a rule under them', () => {
    const wrapper = view(build(SECTION_5_4.slice(0, 5)));
    expect(byTestId(wrapper, 'detect-signal-header').text()).toBe('▾ test loss title');
    expect(byTestId(wrapper, 'detect-signal-description').text()).toBe('test loss description');
    expect(byTestId(wrapper, 'detect-signal-rule')).toHaveLength(1);
    expect(byTestId(wrapper, 'detect-headline')).toHaveLength(1);
  });

  // Section 11: "Elapsed time is shown while a condition is open."
  it('shows the elapsed time while open, and the span after the clear', () => {
    expect(byTestId(view(build([event({})]), at(50)), 'detect-headline').text()).toBe('warning | open for 28 s');
    const cleared = view(build(SECTION_5_4), at(200));
    openAll(cleared);
    expect(byTestId(cleared, 'detect-headline').text()).toBe('cleared | lasted 62 s');
  });

  // Section 5.0, after the clear: the condition stays for the session (decision 9.4). Review of 2026-12-18: the
  // direction header no longer reads "clear"; it shows its label alone. Message 8f8a071f: the count reads "all clear"
  // when nothing is open. Message c94d46b4: nothing collapses on the clear, at either level, so the duration and the
  // final grade are readable without a click.
  it('after the clear, keeps both groups open and the cleared condition readable', () => {
    const wrapper = view(build(SECTION_5_4), at(200));
    const direction = byTestId(wrapper, 'detect-direction-header');
    expect(expandedOf(direction)).toBe(true);
    expect(direction.text()).toBe('▾ Incoming');
    expect(expandedOf(byTestId(wrapper, 'detect-signal-header'))).toBe(true);
    expect(byTestId(wrapper, 'detect-open-count').text()).toBe('all clear');
    expect(byTestId(wrapper, 'detect-condition')).toHaveLength(1);
    expect(byTestId(wrapper, 'detect-headline').text()).toBe('cleared | lasted 62 s');
    expect(byTestId(wrapper, 'detect-measurement').text()).toBe(
      'Graded at 00:48 | impaired 58% of 48 s | escalation was needed'
    );
  });

  // Message 8f8a071f: three states, never merged. Nothing ever seen, something open, everything cleared.
  it('reads "No Detect events yet." before the first raise, "<n> open" while open, and "all clear" after', () => {
    expect(view([]).text()).toContain('No Detect events yet.');
    expect(byTestId(view([]), 'detect-open-count')).toHaveLength(0);
    expect(byTestId(view(build(SECTION_5_4.slice(0, 5))), 'detect-open-count').text()).toBe('1 open');
    expect(byTestId(view(build(SECTION_5_4), at(200)), 'detect-open-count').text()).toBe('all clear');
  });

  // Section 11: "A group label is Incoming, Outgoing, Network path, This device or This session, and nothing longer."
  it('labels each direction group with the direction word alone', () => {
    const directions: Array<DetectPayload['direction']> = ['inbound', 'outbound', 'path', 'device', 'session'];
    const wrapper = view(build(directions.map((direction, i) => event({ direction, conditionId: `c-${i}` }))));
    const labels = byTestId(wrapper, 'detect-direction-header').map(h =>
      h
        .find('strong')
        .first()
        .text()
    );
    expect(labels).toEqual(['Incoming', 'Outgoing', 'Network path', 'This device', 'This session']);
  });

  // Acceptance: "The number of user-facing rows equals the number of open conditions, not the number of window closes."
  // Section 11: "A refresh does not add a row; it changes the values of an existing one."
  it('shows one condition per open condition, however many refreshes arrive', () => {
    const refreshes = [16, 32, 48, 64, 80, 96].map(s => sustain(s));
    const wrapper = view(build([event({ severity: 'critical' }), ...refreshes, graded(48), graded(96)]), at(100));
    expect(byTestId(wrapper, 'detect-condition')).toHaveLength(1);
    expect(byTestId(wrapper, 'detect-measurement')).toHaveLength(1);

    const two = view(
      build([event({}), event({ conditionId: 'c-2', streamId: 'stream-2', severity: 'critical' }), sustain(32)])
    );
    expect(byTestId(two, 'detect-condition')).toHaveLength(2);
    expect(byTestId(two, 'detect-headline')).toHaveLength(2);
    expect(byTestId(two, 'detect-open-count').text()).toBe('2 open');
  });

  // Section 11: "A condition with no Q3 payload yet shows the single line measuring in place of the measurement block,
  // and that line goes when the first Q3 payload arrives."
  it('shows "measuring" until the first Q3 payload, then the measured values in its place', () => {
    const before = build(SECTION_5_4.slice(0, 3));
    const wrapper = view(before);
    expect(byTestId(wrapper, 'detect-measurement').text()).toBe('measuring');
    wrapper.setProps({ timeline: build(SECTION_5_4.slice(0, 5)) });
    wrapper.update();
    const block = byTestId(wrapper, 'detect-measurement').text();
    expect(block).not.toContain('measuring');
    expect(block).toContain('Impaired 58% of the last 48 s');
    // Review of 2026-12-18: no level line; routingWorthy reads "need escalation", in red.
    expect(block).not.toMatch(/Level|pooled|0\.042|0\.081/);
    expect(block).not.toContain('routing-worthy');
    const escalation = byTestId(wrapper, 'detect-escalation');
    expect(escalation.text()).toBe('need escalation');
    expect(escalation.prop('className')).toMatch(/escalation/);
  });

  it('shows no "need escalation" before the first Q3 payload, or when the Q3 verdict is no', () => {
    expect(byTestId(view(build(SECTION_5_4.slice(0, 3))), 'detect-escalation')).toHaveLength(0);
    const notWorthy = view(build([event({}), graded(48, { routingWorthy: false, routingSeverity: 'warning' })]));
    openAll(notWorthy);
    expect(byTestId(notWorthy, 'detect-escalation')).toHaveLength(0);
    expect(byTestId(notWorthy, 'detect-routing-chip').prop('className')).toMatch(/routingChip/);
  });

  // Message 9aacf201: "measuring" is false once the condition is over, and no Q3 payload can arrive for a cleared
  // condition, so the line is final.
  it('reads "not graded" for a condition that opens and clears with no Q3 payload', () => {
    const wrapper = view(build([event({}), event({ state: 'cleared', eventTimestamp: at(40) })]), at(60));
    openAll(wrapper);
    expect(byTestId(wrapper, 'detect-measurement').text()).toBe('not graded');
  });

  // Message 9aacf201: on a clear the block becomes one past-tense line, anchored to the time it was graded, and the
  // red "need escalation" box goes with it.
  it('turns the measurement block past tense on a clear, and drops the need-escalation box', () => {
    const open = view(build(SECTION_5_4.slice(0, 5)));
    expect(byTestId(open, 'detect-measurement').text()).toContain('Impaired 58% of the last 48 s');
    expect(byTestId(open, 'detect-escalation')).toHaveLength(1);
    const cleared = view(build(SECTION_5_4), at(200));
    openAll(cleared);
    expect(byTestId(cleared, 'detect-measurement').text()).toBe(
      'Graded at 00:48 | impaired 58% of 48 s | escalation was needed'
    );
    expect(byTestId(cleared, 'detect-escalation')).toHaveLength(0);
  });

  // Message 9aacf201: one signal on several streams stacks several conditions under one title; a stream number tells
  // them apart, and a rule separates them.
  it('labels each condition with its stream when a signal group holds more than one', () => {
    const wrapper = view(
      build([
        event({ conditionId: 'c-1', streamId: 'stream-1', severity: 'critical' }),
        event({ conditionId: 'c-2', streamId: 'stream-2', severity: 'critical', eventTimestamp: at(24) }),
      ])
    );
    openAll(wrapper);
    expect(byTestId(wrapper, 'detect-headline').map(h => h.text())).toEqual([
      'stream 1 | critical | open for 28 s',
      'stream 2 | critical | open for 26 s',
    ]);
    expect(byTestId(wrapper, 'detect-condition-rule')).toHaveLength(1);
    expect(byTestId(view(build([event({ severity: 'critical' })])), 'detect-headline').text()).toBe(
      'critical | open for 28 s'
    );
  });

  // Section 11: "A payload with no direction, no impairedShare and no severityMetrics still renders, with those parts
  // left out and never shown as zero."
  it('renders a payload with no direction and no measured values, leaving those parts out', () => {
    const wrapper = view(
      build([event({ direction: undefined }), graded(48, { direction: undefined, episodeCount: 0 })])
    );
    expect(byTestId(wrapper, 'detect-direction-header')).toHaveLength(0);
    expect(byTestId(wrapper, 'detect-signal')).toHaveLength(1);
    openAll(wrapper);
    expect(byTestId(wrapper, 'detect-measurement').text()).toBe('');
    expect(wrapper.text()).not.toMatch(/\b0%|\b0 episodes|Level/);
  });

  describe('the event list (section 5.4)', () => {
    it('is collapsed by default and labelled with its row count, then shows one row per close', () => {
      const wrapper = view(build(SECTION_5_4), at(200));
      openAll(wrapper);
      const rows = byTestId(wrapper, 'detect-event-row');
      expect(
        byTestId(wrapper, 'detect-events')
          .find('button')
          .text()
      ).toContain('Events (6)');
      expect(rows.map(r => r.text())).toEqual([
        '00:22.0[ raised | warning ]',
        '00:28.0[ re-raised | warning -> critical ]',
        '00:32.0[ sustain | critical ]',
        '00:48.0[ sustain | critical ] +[ need escalation -> yes | critical ]',
        '01:04.0[ re-raised | critical -> warning ]',
        '01:24.0[ cleared ]',
      ]);
    });

    it('starts collapsed', () => {
      const wrapper = view(build(SECTION_5_4.slice(0, 2)));
      expect(
        byTestId(wrapper, 'detect-events')
          .find('button')
          .prop('aria-expanded')
      ).toBe(false);
      expect(byTestId(wrapper, 'detect-event-row')).toHaveLength(0);
    });

    // Section 11: "A Q3 close appends [ need routing -> yes|no | <severity> ] ... as a visually distinct chip".
    it('renders the Q3 segment as a chip styled apart from the condition band', () => {
      const wrapper = view(build(SECTION_5_4.slice(0, 5)));
      openAll(wrapper);
      const chip = byTestId(wrapper, 'detect-routing-chip');
      const plain = byTestId(wrapper, 'detect-decision');
      expect(chip).toHaveLength(1);
      expect(chip.text()).toBe('[ need escalation -> yes | critical ]');
      expect(chip.prop('className')).toBeTruthy();
      // Review of 2026-12-18: a yes chip takes the red escalation style.
      expect(chip.prop('className')).toMatch(/escalationChip/);
      plain.forEach(d => expect(d.prop('className')).not.toBe(chip.prop('className')));
    });

    // Section 11: "The event list shows raised, re-raised, sustain and cleared, never refresh, W1, W2, W3, Q1, Q2 or Q3,
    // outside a tooltip." and "No raw code is rendered outside a tooltip: not reason, not contributingFactors, not
    // mainFactor." Acceptance: no raw peer connection id, stream id or condition id outside the event list.
    it('shows no payload word refresh, no window or question code, no raw code and no raw id outside a tooltip', () => {
      const wrapper = view(build(SECTION_5_4), at(200));
      openAll(wrapper);
      const text = wrapper.text();
      expect(text).not.toMatch(/refresh|\bW[1-4]\b|\bQ[1-4]\b/);
      expect(text).not.toMatch(/test_reason_code|test_factor_code|test_main_factor_code/);
      expect(text).not.toMatch(/pc-a|stream-1|c-1\b|voice\.loss\.inbound/);
      expect(text).toMatch(/raised/);
      const tooltips = byTestId(wrapper, 'detect-event-row').map(r => String(r.prop('title')));
      expect(tooltips[0]).toContain('raised W1/Q1');
      expect(tooltips[0]).toContain('reason test_reason_code');
      expect(tooltips[0]).toContain('factors test_factor_code');
      expect(tooltips[0]).toContain('peer connection pc-a stream stream-1 condition c-1');
      expect(tooltips[3]).toContain('refresh W3/Q3');
      expect(tooltips[3]).toContain('main factor test_main_factor_code');
    });
  });

  describe('collapsible groups (section 5.3)', () => {
    // Message c94d46b4: an informational-only group is the one that collapses. A cleared group stays open.
    it('collapses an informational group, and keeps a cleared one open', () => {
      const cleared = view(build([event({}), event({ state: 'cleared', eventTimestamp: at(40) })]), at(60));
      expect(expandedOf(byTestId(cleared, 'detect-signal-header'))).toBe(true);
      expect(byTestId(cleared, 'detect-direction-header').text()).not.toMatch(/clear/);
      const informational = view(build([event({ severity: 'informational' })]));
      expect(expandedOf(byTestId(informational, 'detect-direction-header'))).toBe(false);
      openAll(informational);
      const fresh = view(build([event({ severity: 'informational' })]));
      toggle(byTestId(fresh, 'detect-direction-header')).simulate('click');
      fresh.update();
      expect(expandedOf(byTestId(fresh, 'detect-signal-header'))).toBe(false);
      const warning = view(build([event({})]));
      expect(expandedOf(byTestId(warning, 'detect-direction-header'))).toBe(true);
      expect(expandedOf(byTestId(warning, 'detect-signal-header'))).toBe(true);
    });

    it('keeps a collapsed signal group to its title alone', () => {
      const wrapper = view(build([event({ severity: 'informational' })]));
      openAll(wrapper);
      const signal = byTestId(wrapper, 'detect-signal-header');
      toggle(signal).simulate('click');
      wrapper.update();
      expect(expandedOf(byTestId(wrapper, 'detect-signal-header'))).toBe(false);
      expect(byTestId(wrapper, 'detect-signal-header').text()).toBe('▸ test loss title');
      expect(byTestId(wrapper, 'detect-condition')).toHaveLength(0);
      expect(byTestId(wrapper, 'detect-signal-description')).toHaveLength(0);
      expect(wrapper.text()).not.toContain('test loss description');
    });

    // Section 11: "A raise at warning or critical expands its group, unless the group is pinned closed." Decision 9.3.
    // Review of 2026-12-18: there is no pin, so such a raise always expands its group.
    it('opens a group on a raise at warning or critical, even one the viewer collapsed', () => {
      const first = build([event({ severity: 'informational' })]);
      const wrapper = view(first);
      expect(expandedOf(byTestId(wrapper, 'detect-direction-header'))).toBe(false);
      wrapper.setProps({ timeline: addPayload(first, event({ severity: 'warning', eventTimestamp: at(30) })) });
      wrapper.update();
      expect(expandedOf(byTestId(wrapper, 'detect-direction-header'))).toBe(true);

      toggle(byTestId(wrapper, 'detect-direction-header')).simulate('click');
      wrapper.update();
      expect(expandedOf(byTestId(wrapper, 'detect-direction-header'))).toBe(false);
      const timeline = wrapper.prop('timeline') as DetectTimeline;
      wrapper.setProps({ timeline: addPayload(timeline, sustain(32, { severity: 'warning' })) });
      wrapper.update();
      expect(expandedOf(byTestId(wrapper, 'detect-direction-header'))).toBe(false); // a refresh does not open it
      wrapper.setProps({
        timeline: addPayload(
          wrapper.prop('timeline') as DetectTimeline,
          event({ severity: 'critical', eventTimestamp: at(40) })
        ),
      });
      wrapper.update();
      expect(expandedOf(byTestId(wrapper, 'detect-direction-header'))).toBe(true);
    });

    // Review of 2026-12-18: no pin button on any header, open or collapsed; each header has its toggle only.
    it('shows no pin button on a collapsed or an open group', () => {
      const first = build([event({})]);
      const wrapper = view(first);
      toggle(byTestId(wrapper, 'detect-direction-header')).simulate('click');
      wrapper.update();
      expect(expandedOf(byTestId(wrapper, 'detect-direction-header'))).toBe(false);
      expect(byTestId(wrapper, 'detect-direction-header').find('button')).toHaveLength(1);
      expect(byTestId(wrapper, 'detect-direction-header').text()).toBe('▸ Incomingwarning');
      openAll(wrapper);
      const headers = [
        ...byTestId(wrapper, 'detect-direction-header').map(h => h),
        ...byTestId(wrapper, 'detect-signal-header').map(h => h),
      ];
      headers.forEach(h => expect(h.find('button')).toHaveLength(1));
      expect(wrapper.text()).not.toMatch(/\bpin\b|unpin/);
    });

    // Section 11: "The group header shows the worst severity and the count of open conditions, and does not change on a
    // refresh that changes neither."
    it('does not change the group headers on a refresh that changes neither the band nor the state', () => {
      const before = build([event({ severity: 'critical' }), event({ conditionId: 'c-2', streamId: 'stream-2' })]);
      const wrapper = view(before);
      const headers = () =>
        [
          byTestId(wrapper, 'detect-open-count').text(),
          ...byTestId(wrapper, 'detect-direction-header').map(h => h.text()),
          ...byTestId(wrapper, 'detect-signal-header').map(h => h.text()),
        ].join('\n');
      const snapshot = headers();
      expect(snapshot).toContain('2 open');
      expect(snapshot).toContain('critical');
      wrapper.setProps({ timeline: addPayload(addPayload(before, sustain(32)), graded(48, { impairedShare: 0.5 })) });
      wrapper.update();
      expect(headers()).toBe(snapshot);
    });
  });

  // 2026-11-25, plan Step 16 part 2 (brief: the panel can use describe() for #1's title and description; R-426).
  it("titles a signal with the SDK's describe() text, and falls back to the signal id without it", () => {
    const timeline = build([event({})]);
    const described = mount(<DetectPanelView timeline={timeline} describe={describeText} now={at(30)} />).text();
    expect(described).toContain('test loss title');
    expect(described).toContain('test loss description');
    expect(described).not.toContain('voice.loss.inbound');

    const plain = mount(<DetectPanelView timeline={timeline} describe={() => undefined} now={at(30)} />).text();
    expect(plain).toContain('voice.loss.inbound');
  });

  it('shows an empty panel with no threshold and nothing simulated', () => {
    const text = mount(<DetectPanelView timeline={[]} />).text();
    expect(text).toContain('No Detect events yet.');
    expect(text.toLowerCase()).not.toContain('threshold');
    expect(text.toLowerCase()).not.toContain('simulated');
  });

  // New 2026-11-25, S-118 point 7 (FR8.4, no threshold value anywhere in the UI): the panel shows no value of the
  // demo profile's engine fields or signal bands. Checked: every fractional value, and every integer of 100 or more
  // as a whole number. Integers below 100 (window counts, multipliers, k) are not checked: they collide with the
  // panel's clock times and durations. RTC-5740: measured values are now shown (decision 9.1, the fork is private);
  // the measured values below are chosen apart from the profile's values, so a match would be a threshold shown.
  it("shows no value of the demo profile's engine fields or bands", () => {
    const values: number[] = [];
    const collect = (node: unknown) => {
      if (typeof node === 'number') values.push(node);
      else if (node && typeof node === 'object') Object.values(node as object).forEach(collect);
    };
    collect(demoProfile.engine);
    collect(demoProfile.signals);
    const checked = values.filter(v => !Number.isInteger(v) || v >= 100);
    expect(checked.length).toBeGreaterThan(10);

    const wrapper = view(build(SECTION_5_4), at(200));
    openAll(wrapper);
    const text = wrapper.text();
    checked.forEach(value => {
      const pattern = new RegExp(`(^|[^0-9.])${String(value).replace('.', '\\.')}($|[^0-9])`);
      expect(`value ${value} shown`).toMatch(pattern); // the pattern does find the value when it is there
      expect(text).not.toMatch(pattern);
    });
  });

  // New 2026-11-25, S-119 point 7 (APPLIES R-233; FD 11.6.1): a config_error delivered through onDetect is never
  // shown in the host UI. Section 11: "A config_error payload renders nothing."
  it('shows nothing for a config_error delivered through onDetect', () => {
    const sdk = (watchRTC as unknown) as { subscribe: jest.Mock };
    sdk.subscribe.mockReset();
    const wrapper = mount(<DetectPanel />);
    expect(sdk.subscribe).toHaveBeenCalledTimes(1);
    const configError: DetectPayload = {
      schemaVersion: 1,
      state: 'config_error',
      sessionId: 'test-session',
      eventTimestamp: 5000,
      configErrors: [{ code: 'test_code', path: '/test/path' }],
    };
    act(() => {
      sdk.subscribe.mock.calls[0][1](configError);
    });
    wrapper.update();
    expect(wrapper.text()).toContain('No Detect events yet.');
    expect(wrapper.text()).not.toContain('config_error');
    wrapper.unmount();
  });

  // Section 11: "Collapsing a group does not change the number of events received." Section 5.1: the elapsed time
  // ticks.
  it('receives every event while a group is collapsed, and ticks the elapsed time', () => {
    jest.useFakeTimers();
    let clock = at(22);
    const now = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const sdk = (watchRTC as unknown) as { subscribe: jest.Mock };
      sdk.subscribe.mockReset();
      const wrapper = mount(<DetectPanel />);
      const deliver = (p: DetectPayload) =>
        act(() => {
          sdk.subscribe.mock.calls[0][1](p);
        });
      deliver(event({ severity: 'critical' }));
      wrapper.update();
      expect(byTestId(wrapper, 'detect-headline').text()).toBe('critical | open for 0 s');

      toggle(byTestId(wrapper, 'detect-direction-header')).simulate('click');
      wrapper.update();
      expect(expandedOf(byTestId(wrapper, 'detect-direction-header'))).toBe(false);
      deliver(sustain(32));
      deliver(graded(48));
      act(() => {
        clock = at(50);
        jest.advanceTimersByTime(1000);
      });
      wrapper.update();
      openAll(wrapper);
      expect(
        byTestId(wrapper, 'detect-events')
          .find('button')
          .text()
      ).toContain('Events (3)');
      expect(byTestId(wrapper, 'detect-event-row')).toHaveLength(3);
      expect(byTestId(wrapper, 'detect-headline').text()).toBe('critical | open for 28 s');
      wrapper.unmount();
    } finally {
      now.mockRestore();
      jest.useRealTimers();
    }
  });
});

// Review of 2026-12-18: a popup (the app's Snackbar) for each new problem at warning or critical.
describe('the degradation popup', () => {
  const sdk = (watchRTC as unknown) as { subscribe: jest.Mock; detect: { describe: jest.Mock } };
  const popupOf = (wrapper: ReactWrapper) => wrapper.find(DetectToast);
  const start = () => {
    sdk.subscribe.mockReset();
    sdk.detect.describe.mockImplementation(describeText);
    const wrapper = mount(<DetectPanel />);
    const deliver = (p: DetectPayload) => {
      act(() => {
        sdk.subscribe.mock.calls[0][1](p);
      });
      wrapper.update();
    };
    return { wrapper, deliver };
  };
  afterEach(() => sdk.detect.describe.mockReset());

  it('shows nothing before a problem, then the signal title and a plain message for a new warning', () => {
    const { wrapper, deliver } = start();
    expect(popupOf(wrapper)).toHaveLength(0);
    deliver(event({ direction: 'path' }));
    const popup = popupOf(wrapper);
    expect(popup.props()).toMatchObject({
      headline: 'test loss title:',
      message: 'Your network connection is affected. Check your network.',
      variant: 'warning',
    });
    wrapper.unmount();
  });

  it('turns red and says it got worse on an escalation, and is not reopened by a sustain', () => {
    const { wrapper, deliver } = start();
    deliver(event({}));
    deliver(event({ severity: 'critical', eventTimestamp: at(28) }));
    expect(popupOf(wrapper).props()).toMatchObject({
      message: 'Incoming audio has got worse and is now badly affected. Check your network.',
      variant: 'error',
    });
    deliver(sustain(32));
    expect(popupOf(wrapper).props()).toMatchObject({
      message: 'Incoming audio has got worse and is now badly affected. Check your network.',
    });
    wrapper.unmount();
  });

  // Message b8ead2d9: a downgrade and the Q3 escalation verdict each put a card up of their own.
  it('puts a fresh card up when the band falls back, saying it got better', () => {
    const { wrapper, deliver } = start();
    deliver(event({ severity: 'critical' }));
    deliver(event({ severity: 'warning', eventTimestamp: at(64) }));
    expect(popupOf(wrapper).props()).toMatchObject({
      message: 'Incoming audio has got better and is now affected. Check your network.',
      variant: 'warning',
    });
    expect(popupOf(wrapper)).toHaveLength(1);
    wrapper.unmount();
  });

  it('puts a card up when the Q3 escalation verdict turns yes, once only', () => {
    const { wrapper, deliver } = start();
    deliver(event({ severity: 'critical' }));
    deliver(graded(48, { routingWorthy: true, routingSeverity: 'critical' }));
    expect(popupOf(wrapper).props()).toMatchObject({
      message: 'Incoming audio is badly affected. This call now needs escalation. Check your network.',
      variant: 'error',
    });
    deliver(graded(96, { routingWorthy: true, eventTimestamp: at(96) }));
    expect(popupOf(wrapper)).toHaveLength(1);
    wrapper.unmount();
  });

  it('closes on its close button and stays closed until the next new problem', () => {
    const { wrapper, deliver } = start();
    deliver(event({}));
    act(() => {
      wrapper
        .find('button[aria-label="close"]')
        .hostNodes()
        .simulate('click');
    });
    wrapper.update();
    expect(popupOf(wrapper)).toHaveLength(0);
    deliver(sustain(32, { severity: 'warning' }));
    expect(popupOf(wrapper)).toHaveLength(0);
    deliver(event({ conditionId: 'c-2', streamId: 'stream-2', severity: 'critical', eventTimestamp: at(40) }));
    expect(popupOf(wrapper).props()).toMatchObject({
      variant: 'error',
      message: 'Incoming audio is badly affected. Check your network.',
    });
    wrapper.unmount();
  });

  it('adds the measured level when the Q3 payload arrives, and follows a downgrade while open', () => {
    const { wrapper, deliver } = start();
    deliver(event({ severity: 'critical' }));
    expect(popupOf(wrapper).prop('message')).toBe('Incoming audio is badly affected. Check your network.');
    deliver(graded(48, { severityMetrics: { pooled: 0.12, p90: 0.2 } }));
    expect(popupOf(wrapper).props()).toMatchObject({
      message: 'Incoming audio is badly affected (12% of audio packets lost). Check your network.',
      variant: 'error',
    });
    deliver(event({ severity: 'warning', window: 'W2', question: 'Q2', eventTimestamp: at(64) }));
    expect(popupOf(wrapper).props()).toMatchObject({
      message: 'Incoming audio has got better and is now affected (12% of audio packets lost). Check your network.',
      variant: 'warning',
    });
    wrapper.unmount();
  });

  it('closes by itself when its condition clears, leaving the recovery card in its place', () => {
    const { wrapper, deliver } = start();
    deliver(event({ severity: 'critical' }));
    expect(popupOf(wrapper)).toHaveLength(1);
    deliver(event({ state: 'cleared', eventTimestamp: at(60) }));
    expect(popupOf(wrapper).map(p => p.prop('message'))).toEqual(['Incoming audio is back to normal.']);
    expect(wrapper.find(DetectAlertPopup)).toHaveLength(0);
    wrapper.unmount();
  });

  // Message 0e223938: one timer rule for every toast, a lapse bar, and cards that cannot cover one another.
  describe('the toast itself', () => {
    it('hides a problem toast after the timer, even while its condition is still open', () => {
      jest.useFakeTimers();
      try {
        const { wrapper, deliver } = start();
        deliver(event({ severity: 'critical' }));
        expect(popupOf(wrapper)).toHaveLength(1);
        act(() => {
          jest.advanceTimersByTime(TOAST_MS);
        });
        wrapper.update();
        expect(byTestId(wrapper, 'detect-popups')).toHaveLength(0);
        // The condition is untouched: the toast went, the panel keeps it.
        expect(byTestId(wrapper, 'detect-condition').length).toBeGreaterThan(0);
        wrapper.unmount();
      } finally {
        jest.useRealTimers();
      }
    });

    it('still shows the recovery for a problem that outlived its toast', () => {
      jest.useFakeTimers();
      try {
        const { wrapper, deliver } = start();
        deliver(event({ severity: 'critical' }));
        act(() => {
          jest.advanceTimersByTime(TOAST_MS);
        });
        wrapper.update();
        expect(byTestId(wrapper, 'detect-popups')).toHaveLength(0);
        deliver(event({ state: 'cleared', eventTimestamp: at(60) }));
        expect(popupOf(wrapper).map(p => [p.prop('variant'), p.prop('message')])).toEqual([
          ['success', 'Incoming audio is back to normal.'],
        ]);
        wrapper.unmount();
      } finally {
        jest.useRealTimers();
      }
    });

    it('gives each toast its own card and its own lapse bar, so none can cover another', () => {
      const { wrapper, deliver } = start();
      deliver(event({ severity: 'critical' }));
      deliver(event({ signalId: 'voice.rtt.high', direction: 'path', conditionId: 'c-rtt', streamId: undefined }));
      expect(byTestId(wrapper, 'detect-toast')).toHaveLength(2);
      expect(byTestId(wrapper, 'detect-toast-bar')).toHaveLength(2);
      expect(byTestId(wrapper, 'detect-toast').map(t => t.prop('data-variant'))).toEqual(['warning', 'error']);
      wrapper.unmount();
    });
  });

  // Message 487b7b29: a clear that ends a problem the viewer was told about says so, then goes by itself.
  describe('the recovery card', () => {
    it('appears on the clear as a green card, and hides itself after the timer', () => {
      jest.useFakeTimers();
      try {
        const { wrapper, deliver } = start();
        deliver(event({ severity: 'critical' }));
        deliver(event({ state: 'cleared', eventTimestamp: at(60) }));
        expect(popupOf(wrapper).props()).toMatchObject({
          headline: 'test loss title:',
          message: 'Incoming audio is back to normal.',
        });
        expect(popupOf(wrapper).prop('variant')).toBe('success');
        act(() => {
          jest.advanceTimersByTime(TOAST_MS);
        });
        wrapper.update();
        expect(byTestId(wrapper, 'detect-popups')).toHaveLength(0);
        wrapper.unmount();
      } finally {
        jest.useRealTimers();
      }
    });

    it('does not restart its timer when a later payload re-renders the stack', () => {
      jest.useFakeTimers();
      try {
        const { wrapper, deliver } = start();
        deliver(event({ severity: 'critical' }));
        deliver(event({ state: 'cleared', eventTimestamp: at(60) }));
        act(() => {
          jest.advanceTimersByTime(TOAST_MS - 1000);
        });
        deliver(event({ conditionId: 'c-other', streamId: 's-other', eventTimestamp: at(61) }));
        act(() => {
          jest.advanceTimersByTime(1000);
        });
        wrapper.update();
        expect(popupOf(wrapper).map(p => p.prop('message'))).toEqual([
          'Incoming audio is affected. Check your network.',
        ]);
        wrapper.unmount();
      } finally {
        jest.useRealTimers();
      }
    });

    it('shows no card when the stream went away, and none for a problem never announced', () => {
      const ended = start();
      ended.deliver(event({ severity: 'critical' }));
      ended.deliver(event({ state: 'cleared', eventTimestamp: at(60), clearCause: 'observation_ended' }));
      expect(byTestId(ended.wrapper, 'detect-popups')).toHaveLength(0);
      ended.wrapper.unmount();
      const quiet = start();
      quiet.deliver(event({ severity: 'informational' }));
      quiet.deliver(event({ state: 'cleared', severity: 'informational', eventTimestamp: at(60) }));
      expect(byTestId(quiet.wrapper, 'detect-popups')).toHaveLength(0);
      quiet.wrapper.unmount();
    });

    // Message b8ead2d9: closing a card dismisses that card, not the news that the problem ended.
    it('still shows the card for a problem whose popup the viewer closed', () => {
      const { wrapper, deliver } = start();
      deliver(event({ severity: 'critical' }));
      act(() => {
        wrapper
          .find('button[aria-label="close"]')
          .hostNodes()
          .first()
          .simulate('click');
      });
      wrapper.update();
      deliver(event({ state: 'cleared', eventTimestamp: at(60) }));
      expect(popupOf(wrapper).map(p => [p.prop('variant'), p.prop('message')])).toEqual([
        ['success', 'Incoming audio is back to normal.'],
      ]);
      wrapper.unmount();
    });
  });

  // Review of 2026-12-18: popups stack, one per open problem, newest on top.
  describe('stacking', () => {
    const rtt = (o: Partial<DetectPayload> = {}) =>
      event({ signalId: 'voice.rtt.high', direction: 'path', conditionId: 'c-rtt', streamId: undefined, ...o });
    const messages = (wrapper: ReactWrapper) => popupOf(wrapper).map(p => p.prop('message'));

    it('shows one popup per problem when two signals raise at the same time, newest on top', () => {
      const { wrapper, deliver } = start();
      deliver(event({ severity: 'critical' }));
      deliver(rtt());
      expect(byTestId(wrapper, 'detect-popups')).toHaveLength(1);
      expect(popupOf(wrapper).map(p => [p.prop('headline'), p.prop('variant')])).toEqual([
        ['test rtt title:', 'warning'],
        ['test loss title:', 'error'],
      ]);
      wrapper.unmount();
    });

    it('closes only the popup whose close button was pressed', () => {
      const { wrapper, deliver } = start();
      deliver(event({ severity: 'critical' }));
      deliver(rtt());
      act(() => {
        wrapper
          .find('button[aria-label="close"]')
          .hostNodes()
          .at(0)
          .simulate('click');
      });
      wrapper.update();
      expect(popupOf(wrapper).map(p => p.prop('headline'))).toEqual(['test loss title:']);
      wrapper.unmount();
    });

    // Message 487b7b29: the cleared problem's card goes and its recovery card takes the top of the stack; the other
    // problem's card is untouched.
    it('closes only the popup whose problem cleared, and puts its recovery card above the rest', () => {
      const { wrapper, deliver } = start();
      deliver(event({ severity: 'critical' }));
      deliver(rtt());
      deliver(event({ state: 'cleared', eventTimestamp: at(60) }));
      expect(wrapper.find(DetectAlertPopup).map(p => p.prop('alert')!.conditionId)).toEqual(['c-rtt']);
      expect(popupOf(wrapper).map(p => [p.prop('headline'), p.prop('message')])).toEqual([
        ['test loss title:', 'Incoming audio is back to normal.'],
        ['test rtt title:', 'Your network connection is affected. Check your network.'],
      ]);
      wrapper.unmount();
    });

    it('moves an escalated problem to the top and updates it, with no second popup for it', () => {
      const { wrapper, deliver } = start();
      deliver(event({}));
      deliver(rtt());
      deliver(event({ severity: 'critical', eventTimestamp: at(28) }));
      expect(messages(wrapper)).toEqual([
        'Incoming audio has got worse and is now badly affected. Check your network.',
        'Your network connection is affected. Check your network.',
      ]);
      wrapper.unmount();
    });

    // Message c94d46b4: every open problem has a card, newest on top, and a card goes only on its clear or its close.
    // The earlier cap of four could leave an open problem with no card at all.
    it('shows one card per open problem, newest first, and drops a card only when its problem clears', () => {
      const { wrapper, deliver } = start();
      const ids = ['c-1', 'c-2', 'c-3', 'c-4', 'c-5'];
      ids.forEach((conditionId, i) => deliver(event({ conditionId, streamId: `s-${i}`, eventTimestamp: at(20 + i) })));
      const shownKeys = () => wrapper.find(DetectAlertPopup).map(p => p.prop('alert')!.conditionId);
      expect(shownKeys()).toEqual(['c-5', 'c-4', 'c-3', 'c-2', 'c-1']);
      deliver(event({ state: 'cleared', conditionId: 'c-5', streamId: 's-4', eventTimestamp: at(60) }));
      expect(shownKeys()).toEqual(['c-4', 'c-3', 'c-2', 'c-1']);
      wrapper.unmount();
    });
  });

  it('falls back to the signal id, or "unknown signal", when describe() has no title', () => {
    const alert = { conditionId: 'c-9', severity: 'warning' as const, provisional: false, eventTimestamp: at(1) };
    const close = jest.fn();
    const named = mount(
      <DetectAlertPopup alert={{ ...alert, signalId: 'test.sig' }} describe={() => undefined} onClose={close} />
    );
    expect(named.find(DetectToast).prop('headline')).toBe('test.sig:');
    const bare = mount(<DetectAlertPopup alert={alert} onClose={close} />);
    expect(bare.find(DetectToast).prop('headline')).toBe('unknown signal:');
    expect(mount(<DetectAlertPopup onClose={close} />).find(DetectToast)).toHaveLength(0);
  });
});
