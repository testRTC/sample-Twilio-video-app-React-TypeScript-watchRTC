import React, { useEffect, useReducer, useState } from 'react';
import { makeStyles, Typography } from '@material-ui/core';

import Snackbar from '../Snackbar/Snackbar';
import { describeDetectSignal, subscribeToDetect } from '../../detect/detectIntegration';
import { DetectPayload, DetectSeverity } from '../../detect/detectPayload';
import {
  addPayload,
  alertMessage,
  alertOf,
  alertStillOpen,
  collapsedByDefault,
  DetectAlert,
  ConditionTimeline,
  DetectTimeline,
  DIRECTION_LABELS,
  DirectionGroup,
  earliestEvent,
  eventRows,
  GroupSummary,
  headline,
  measurementLines,
  needsEscalation,
  openConditionCount,
  orderedConditions,
  orderedSignals,
  popupSeverity,
  relativeTime,
  SignalGroup,
  streamLabels,
  summarize,
} from '../../detect/detectTimeline';

/**
 * The Detect panel (FR8.5; RTC-5740, UI file `detect-sample-app-ui-rework.md` sections 5 and 6). One fixed panel on
 * the left, rendered only when the demo Detect switch (`?detect=1`) is on. Fed only by the SDK's `onDetect` (S-120,
 * R-222); a `config_error` is never shown here (S-119, R-233).
 *
 * A tree of collapsible groups: who it affects (`direction`), then signal, then condition.
 *
 * A signal group shows its title and its `describe()` description, and nothing else (message 026e0f42): it is a
 * heading, not a condition, so it carries no state, no duration and no count. A thin rule separates it from the
 * conditions below, and from each other where a signal holds several.
 *
 * Each condition shows its own headline (its stream label where the signal holds more than one series, then the band,
 * open or cleared, and the elapsed time), the measurement block of its newest Q3 payload ("measuring" before the
 * first one, past tense once cleared), and a collapsed event list. A refresh updates values in place and never adds a
 * row to the user-facing part. Raw codes and ids appear only in the event list's tooltips. No threshold value appears
 * anywhere (FR8.4); measured values are shown (decision 9.1: the fork is private).
 *
 * Collapsing is a view choice only: it changes neither detection, nor delivery, nor the upload (section 5.3).
 */

const SEVERITY_COLOURS: { [severity in DetectSeverity]: string } = {
  informational: '#455a64',
  warning: '#e65100',
  critical: '#b71c1c',
};

const useStyles = makeStyles({
  // The popup stack, top-right (where the app's other popups show). Each card is the app's Snackbar; inside the stack
  // it flows in the column instead of being fixed at the same spot, so cards sit one under another.
  popupStack: {
    position: 'fixed',
    top: '24px',
    right: '24px',
    zIndex: 1400,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-end',
    '& > *': {
      marginBottom: '8px',
    },
    '& .MuiSnackbar-root': {
      position: 'static',
    },
  },
  panel: {
    position: 'fixed',
    top: '1em',
    left: '1em',
    zIndex: 20,
    width: '360px',
    maxHeight: '60vh',
    overflowY: 'auto',
    padding: '0.75em',
    background: 'rgba(255, 255, 255, 0.92)',
    borderRadius: '4px',
    fontSize: '0.8rem',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    borderBottom: '1px solid #ccc',
    paddingBottom: '0.25em',
  },
  groupHeader: {
    display: 'flex',
    alignItems: 'baseline',
    gap: '0.4em',
  },
  grow: {
    flexGrow: 1,
  },
  direction: {
    marginTop: '0.5em',
  },
  signal: {
    marginLeft: '0.9em',
    marginTop: '0.35em',
  },
  body: {
    marginLeft: '1.4em',
  },
  condition: {
    marginTop: '0.25em',
  },
  // A thin rule under the signal's title and description, and between stacked conditions, so the groups are legible.
  rule: {
    border: 'none',
    borderTop: '1px solid #ddd',
    margin: '0.4em 0',
  },
  toggle: {
    border: 'none',
    background: 'none',
    padding: 0,
    cursor: 'pointer',
    font: 'inherit',
    textAlign: 'left',
  },
  measuring: {
    fontStyle: 'italic',
    color: '#666',
  },
  list: {
    margin: 0,
    paddingLeft: '0.6em',
    listStyle: 'none',
    fontFamily: 'monospace',
    fontSize: '0.72rem',
  },
  rowTime: {
    marginRight: '0.6em',
  },
  decision: {
    display: 'inline-block',
    marginRight: '0.3em',
  },
  // Section 5.4: the Q3 chip has its own background and border, so its band is never read as the condition's band.
  routingChip: {
    background: '#e3f2fd',
    border: '1px solid #64b5f6',
    borderRadius: '3px',
    padding: '0 0.2em',
  },
  // A routing chip whose verdict is yes, and the "need escalation" line: red, so the need to escalate stands out.
  escalationChip: {
    background: '#ffebee',
    border: `1px solid ${SEVERITY_COLOURS.critical}`,
    borderRadius: '3px',
    padding: '0 0.2em',
    color: SEVERITY_COLOURS.critical,
    fontWeight: 'bold',
  },
  escalation: {
    display: 'inline-block',
    marginTop: '0.2em',
    background: '#ffebee',
    border: `1px solid ${SEVERITY_COLOURS.critical}`,
    borderRadius: '3px',
    padding: '0 0.3em',
    color: SEVERITY_COLOURS.critical,
    fontWeight: 'bold',
  },
});

/** A signal's title and description, from the SDK's `detect.describe()` (R-426); the panel writes no signal text. */
export type DescribeSignal = (signalId: string) => { title: string; description: string } | undefined;

/** The viewer's choice for one group, remembered for the session (section 5.3). */
interface GroupChoice {
  open: boolean;
  /** The group's count of raises at warning or critical when the choice was made; a later one opens the group. */
  alertingRaises: number;
}

interface ViewState {
  choices: { [groupKey: string]: GroupChoice };
  eventsOpen: { [conditionId: string]: boolean };
}

/**
 * Section 5.3: the viewer's choice holds until a new raise at warning or critical arrives in the group, which opens
 * it. There is no pin (review of 2026-12-18): such a raise always opens the group. With no choice, the default applies:
 * - a signal group is collapsed when nothing in it is open, or its worst open band is informational (section 5.3);
 * - a direction group is open once a raise at warning or critical has arrived in it, and stays open after the clear,
 *   so the cleared condition can be reviewed (the after-clear layout of section 5.0, decision 9.4).
 */
const defaultOpen = (level: 'direction' | 'signal', summary: GroupSummary) =>
  level === 'direction' ? summary.alertingRaises > 0 : !collapsedByDefault(summary);

function expanded(view: ViewState, key: string, summary: GroupSummary, level: 'direction' | 'signal'): boolean {
  const choice = view.choices[key];
  if (choice) return summary.alertingRaises > choice.alertingRaises ? true : choice.open;
  return defaultOpen(level, summary);
}

interface GroupControlsProps {
  groupKey: string;
  level: 'direction' | 'signal';
  label: React.ReactNode;
  summary: GroupSummary;
  view: ViewState;
  onToggle: (key: string, summary: GroupSummary, open: boolean) => void;
  trailing?: React.ReactNode;
  testId: string;
}

function GroupHeader({ groupKey, level, label, summary, view, onToggle, trailing, testId }: GroupControlsProps) {
  const classes = useStyles();
  const open = expanded(view, groupKey, summary, level);
  return (
    <div className={classes.groupHeader} data-testid={testId}>
      <button
        type="button"
        className={`${classes.toggle} ${classes.grow}`}
        aria-expanded={open}
        onClick={() => onToggle(groupKey, summary, !open)}
      >
        {open ? '▾' : '▸'} {label}
      </button>
      {trailing}
    </div>
  );
}

/** The worst open band, in its colour; nothing when no condition is open (review of 2026-12-18: no "clear" word). */
function SeverityWord({ severity }: { severity?: DetectSeverity }) {
  if (!severity) return null;
  return <strong style={{ color: SEVERITY_COLOURS[severity] }}>{severity}</strong>;
}

function EventList({
  condition,
  origin,
  open,
  onToggle,
}: {
  condition: ConditionTimeline;
  origin: number;
  open: boolean;
  onToggle: () => void;
}) {
  const classes = useStyles();
  const rows = eventRows(condition);
  return (
    <div data-testid="detect-events">
      <button type="button" className={classes.toggle} aria-expanded={open} onClick={onToggle}>
        {open ? '▾' : '▸'} Events ({rows.length})
      </button>
      {open && (
        <ol className={classes.list}>
          {rows.map(row => (
            <li key={row.key} title={row.tooltip} data-testid="detect-event-row">
              <span className={classes.rowTime}>{relativeTime(row.eventTimestamp, origin)}</span>
              {row.decisions.map((decision, i) => (
                <span key={i} className={classes.decision}>
                  <span
                    className={
                      decision.kind !== 'routing'
                        ? undefined
                        : decision.escalate
                        ? classes.escalationChip
                        : classes.routingChip
                    }
                    data-testid={decision.kind === 'routing' ? 'detect-routing-chip' : 'detect-decision'}
                  >
                    {decision.text}
                  </span>
                  {i < row.decisions.length - 1 ? ' +' : ''}
                </span>
              ))}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function Condition({
  condition,
  label,
  now,
  origin,
  eventsOpen,
  onToggleEvents,
}: {
  condition: ConditionTimeline;
  /** "stream 2", when the signal group holds more than one series; empty otherwise (`streamLabels`). */
  label?: string;
  now: number;
  origin: number;
  eventsOpen: boolean;
  onToggleEvents: () => void;
}) {
  const classes = useStyles();
  const lines = measurementLines(condition, origin);
  const measuring = !condition.current.measurement;
  return (
    <div className={classes.condition} data-testid="detect-condition">
      <div data-testid="detect-headline">
        {label ? `${label} | ${headline(condition, now)}` : headline(condition, now)}
      </div>
      <div data-testid="detect-measurement">
        {lines.map((line, i) => (
          <div key={i} className={measuring ? classes.measuring : undefined}>
            {line}
          </div>
        ))}
        {needsEscalation(condition) && (
          <div className={classes.escalation} data-testid="detect-escalation">
            need escalation
          </div>
        )}
      </div>
      <EventList condition={condition} origin={origin} open={eventsOpen} onToggle={onToggleEvents} />
    </div>
  );
}

export function DetectPanelView({
  timeline,
  describe,
  now = Date.now(),
  startedAt,
}: {
  timeline: DetectTimeline;
  describe?: DescribeSignal;
  /** The clock for elapsed times; the panel ticks it every second. */
  now?: number;
  /** When the panel started: the event list's times count from here (or from the first event, if earlier). */
  startedAt?: number;
}) {
  const classes = useStyles();
  const [view, setView] = useState<ViewState>({ choices: {}, eventsOpen: {} });

  const onToggle = (key: string, summary: GroupSummary, open: boolean) =>
    setView(v => ({ ...v, choices: { ...v.choices, [key]: { open, alertingRaises: summary.alertingRaises } } }));
  const onToggleEvents = (conditionId: string) =>
    setView(v => ({ ...v, eventsOpen: { ...v.eventsOpen, [conditionId]: !v.eventsOpen[conditionId] } }));

  const earliest = earliestEvent(timeline);
  const origin = Math.min(startedAt === undefined ? Infinity : startedAt, earliest === undefined ? Infinity : earliest);
  const openCount = openConditionCount(timeline);

  const renderSignal = (direction: DirectionGroup, signal: SignalGroup) => {
    const key = `signal:${direction.direction || ''}:${signal.signalId || ''}`;
    const summary = summarize(signal);
    const text = signal.signalId && describe ? describe(signal.signalId) : undefined;
    const open = expanded(view, key, summary, 'signal');
    const conditions = orderedConditions(signal);
    const labels = streamLabels(signal);
    return (
      <div key={key} className={classes.signal} data-testid="detect-signal">
        <GroupHeader
          groupKey={key}
          level="signal"
          label={<strong>{text ? text.title : signal.signalId || 'unknown signal'}</strong>}
          summary={summary}
          view={view}
          onToggle={onToggle}
          testId="detect-signal-header"
        />
        <div className={classes.body}>
          {open && (
            <>
              {text && <div data-testid="detect-signal-description">{text.description}</div>}
              <hr className={classes.rule} data-testid="detect-signal-rule" />
              {conditions.map((condition, i) => (
                <div key={condition.conditionId}>
                  {i > 0 && <hr className={classes.rule} data-testid="detect-condition-rule" />}
                  <Condition
                    condition={condition}
                    label={labels[condition.conditionId]}
                    now={now}
                    origin={origin}
                    eventsOpen={!!view.eventsOpen[condition.conditionId]}
                    onToggleEvents={() => onToggleEvents(condition.conditionId)}
                  />
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className={classes.panel} data-testid="detect-panel">
      <div className={classes.header}>
        <Typography variant="subtitle2" component="div">
          Detect
        </Typography>
        {timeline.length > 0 && (
          <span data-testid="detect-open-count">{openCount ? `${openCount} open` : 'all clear'}</span>
        )}
      </div>
      {timeline.length === 0 && <div>No Detect events yet.</div>}
      {timeline.map(direction => {
        const signals = orderedSignals(direction);
        if (!direction.direction) {
          // A payload with no direction: its signals are shown with no direction label (section 11).
          return (
            <div key="no-direction" className={classes.direction} data-testid="detect-direction">
              {signals.map(signal => renderSignal(direction, signal))}
            </div>
          );
        }
        const key = `direction:${direction.direction}`;
        const summary = summarize(direction);
        return (
          <div key={key} className={classes.direction} data-testid="detect-direction">
            <GroupHeader
              groupKey={key}
              level="direction"
              label={<strong>{DIRECTION_LABELS[direction.direction]}</strong>}
              summary={summary}
              view={view}
              onToggle={onToggle}
              trailing={<SeverityWord severity={summary.worst} />}
              testId="detect-direction-header"
            />
            {expanded(view, key, summary, 'direction') && signals.map(signal => renderSignal(direction, signal))}
          </div>
        );
      })}
    </div>
  );
}

/**
 * The degradation popup (review of 2026-12-18): the app's own top-right Snackbar, for a new problem at warning or
 * critical (`alertOf`). The title comes from `describe()`, like the panel's; the message under it is plain sentences
 * (`alertMessage`): who is affected, how badly, the measured level when known, and what to check. It follows the
 * condition while open, so a Q3 measurement or a downgrade updates it. Red for critical, orange otherwise.
 */
export function DetectAlertPopup({
  alert,
  open,
  describe,
  onClose,
  timeline = [],
}: {
  alert?: DetectAlert;
  open: boolean;
  describe?: DescribeSignal;
  onClose: () => void;
  timeline?: DetectTimeline;
}) {
  if (!alert) return null;
  const text = alert.signalId && describe ? describe(alert.signalId) : undefined;
  return (
    <Snackbar
      headline={`${text ? text.title : alert.signalId || 'unknown signal'}:`}
      message={alertMessage(alert, timeline)}
      variant={popupSeverity(alert, timeline) === 'critical' ? 'error' : 'warning'}
      open={open}
      handleClose={onClose}
    />
  );
}

/** The most popups shown at once; older ones show again as newer ones close. Every problem stays in the panel. */
export const MAX_POPUPS = 4;

/**
 * The stacked popups (review of 2026-12-18): one card per open problem, newest on top, top-right. Each card has its
 * own close button and closes by itself when its problem clears.
 */
export function DetectAlertStack({
  alerts,
  timeline,
  describe,
  onClose,
}: {
  alerts: DetectAlert[];
  timeline: DetectTimeline;
  describe?: DescribeSignal;
  onClose: (conditionId: string) => void;
}) {
  const classes = useStyles();
  if (!alerts.length) return null;
  return (
    <div className={classes.popupStack} data-testid="detect-popups">
      {alerts.slice(0, MAX_POPUPS).map(alert => (
        <DetectAlertPopup
          key={alert.conditionId}
          alert={alert}
          open
          timeline={timeline}
          describe={describe}
          onClose={() => onClose(alert.conditionId)}
        />
      ))}
    </div>
  );
}

interface PanelState {
  timeline: DetectTimeline;
  /** One popup per open problem the viewer has not closed, newest first. */
  alerts: DetectAlert[];
}

type PanelAction = { type: 'payload'; payload: DetectPayload } | { type: 'dismiss'; conditionId: string };

/**
 * Adds a payload to the timeline. A new problem puts its popup on top (an escalation of a condition that already has
 * one replaces it); a popup goes when its condition clears or the viewer closes it. Pure.
 */
export function panelReducer(state: PanelState, action: PanelAction): PanelState {
  if (action.type === 'dismiss') {
    return { ...state, alerts: state.alerts.filter(a => a.conditionId !== action.conditionId) };
  }
  const alert = alertOf(state.timeline, action.payload);
  const timeline = addPayload(state.timeline, action.payload);
  const kept = state.alerts.filter(a => (!alert || a.conditionId !== alert.conditionId) && alertStillOpen(timeline, a));
  return { timeline, alerts: alert ? [alert, ...kept] : kept };
}

export default function DetectPanel() {
  const [{ timeline, alerts }, dispatch] = useReducer(panelReducer, { timeline: [], alerts: [] });
  const [startedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const unsubscribe = subscribeToDetect(payload => dispatch({ type: 'payload', payload }));
    return unsubscribe;
  }, []);

  // Section 5.1: the elapsed time of an open condition ticks.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <>
      <DetectPanelView timeline={timeline} describe={describeDetectSignal} now={now} startedAt={startedAt} />
      <DetectAlertStack
        alerts={alerts}
        timeline={timeline}
        describe={describeDetectSignal}
        onClose={conditionId => dispatch({ type: 'dismiss', conditionId })}
      />
    </>
  );
}
