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
  relativeTime,
  SignalGroup,
  signalSummaryLine,
  summarize,
} from '../../detect/detectTimeline';

/**
 * The Detect panel (FR8.5; RTC-5740, UI file `detect-sample-app-ui-rework.md` sections 5 and 6). One fixed panel on
 * the left, rendered only when the demo Detect switch (`?detect=1`) is on. Fed only by the SDK's `onDetect` (S-120,
 * R-222); a `config_error` is never shown here (S-119, R-233).
 *
 * A tree of collapsible groups: who it affects (`direction`), then signal, then condition. Each condition shows a
 * headline (band, open or cleared, elapsed time), the signal's description from `describe()`, the measurement block
 * of its newest Q3 payload ("measuring" before the first one), and a collapsed event list. A refresh updates values in
 * place and never adds a row to the user-facing part. Raw codes and ids appear only in the event list's tooltips. No
 * threshold value appears anywhere (FR8.4); measured values are shown (decision 9.1: the fork is private).
 *
 * Collapsing is a view choice only: it changes neither detection, nor delivery, nor the upload (section 5.3).
 */

const SEVERITY_COLOURS: { [severity in DetectSeverity]: string } = {
  informational: '#455a64',
  warning: '#e65100',
  critical: '#b71c1c',
};

const useStyles = makeStyles({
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
  toggle: {
    border: 'none',
    background: 'none',
    padding: 0,
    cursor: 'pointer',
    font: 'inherit',
    textAlign: 'left',
  },
  pin: {
    border: '1px solid #bbb',
    borderRadius: '3px',
    background: 'none',
    padding: '0 0.3em',
    cursor: 'pointer',
    font: 'inherit',
    fontSize: '0.7rem',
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
  pinned: { [groupKey: string]: boolean };
  eventsOpen: { [conditionId: string]: boolean };
}

/**
 * Section 5.3 and decision 9.3: a group pinned closed stays closed. Otherwise the viewer's choice holds until a new
 * raise at warning or critical arrives in the group, which opens it. With no choice, the default applies:
 * - a signal group is collapsed when nothing in it is open, or its worst open band is informational (section 5.3);
 * - a direction group is open once a raise at warning or critical has arrived in it, and stays open after the clear,
 *   so the cleared condition can be reviewed (the after-clear layout of section 5.0, decision 9.4).
 */
const defaultOpen = (level: 'direction' | 'signal', summary: GroupSummary) =>
  level === 'direction' ? summary.alertingRaises > 0 : !collapsedByDefault(summary);

function expanded(view: ViewState, key: string, summary: GroupSummary, level: 'direction' | 'signal'): boolean {
  if (view.pinned[key]) return false;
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
  onPin: (key: string, pinned: boolean) => void;
  trailing?: React.ReactNode;
  testId: string;
}

function GroupHeader({ groupKey, level, label, summary, view, onToggle, onPin, trailing, testId }: GroupControlsProps) {
  const classes = useStyles();
  const open = expanded(view, groupKey, summary, level);
  const pinned = !!view.pinned[groupKey];
  return (
    <div className={classes.groupHeader} data-testid={testId}>
      <button
        type="button"
        className={`${classes.toggle} ${classes.grow}`}
        aria-expanded={open}
        disabled={pinned}
        onClick={() => onToggle(groupKey, summary, !open)}
      >
        {open ? '▾' : '▸'} {label}
      </button>
      {trailing}
      {!open && (
        <button
          type="button"
          className={classes.pin}
          aria-pressed={pinned}
          title={pinned ? 'Let new problems open this group' : 'Keep this group closed, even for a new problem'}
          onClick={() => onPin(groupKey, !pinned)}
        >
          {pinned ? 'unpin' : 'pin'}
        </button>
      )}
    </div>
  );
}

function SeverityWord({ severity }: { severity?: DetectSeverity }) {
  if (!severity) return <span>clear</span>;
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
  showHeadline,
  now,
  origin,
  eventsOpen,
  onToggleEvents,
}: {
  condition: ConditionTimeline;
  showHeadline: boolean;
  now: number;
  origin: number;
  eventsOpen: boolean;
  onToggleEvents: () => void;
}) {
  const classes = useStyles();
  const lines = measurementLines(condition);
  const measuring = !condition.current.measurement;
  return (
    <div className={classes.condition} data-testid="detect-condition">
      {showHeadline && <div data-testid="detect-headline">{headline(condition, now)}</div>}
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
  const [view, setView] = useState<ViewState>({ choices: {}, pinned: {}, eventsOpen: {} });

  const onToggle = (key: string, summary: GroupSummary, open: boolean) =>
    setView(v => ({ ...v, choices: { ...v.choices, [key]: { open, alertingRaises: summary.alertingRaises } } }));
  const onPin = (key: string, pinned: boolean) => setView(v => ({ ...v, pinned: { ...v.pinned, [key]: pinned } }));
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
    return (
      <div key={key} className={classes.signal} data-testid="detect-signal">
        <GroupHeader
          groupKey={key}
          level="signal"
          label={<strong>{text ? text.title : signal.signalId || 'unknown signal'}</strong>}
          summary={summary}
          view={view}
          onToggle={onToggle}
          onPin={onPin}
          testId="detect-signal-header"
        />
        <div className={classes.body}>
          <div data-testid="detect-signal-summary">{signalSummaryLine(signal, now)}</div>
          {open && (
            <>
              {text && <div>{text.description}</div>}
              {conditions.map(condition => (
                <Condition
                  key={condition.conditionId}
                  condition={condition}
                  showHeadline={conditions.length > 1}
                  now={now}
                  origin={origin}
                  eventsOpen={!!view.eventsOpen[condition.conditionId]}
                  onToggleEvents={() => onToggleEvents(condition.conditionId)}
                />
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
          <span data-testid="detect-open-count">{openCount ? `${openCount} open` : 'none open'}</span>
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
              onPin={onPin}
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
 * critical (`alertOf`). The title comes from `describe()`, like the panel's; the line under it is the band (with its
 * arrow on an escalation) and the direction label. Red for critical, orange for warning.
 */
export function DetectAlertPopup({
  alert,
  open,
  describe,
  onClose,
}: {
  alert?: DetectAlert;
  open: boolean;
  describe?: DescribeSignal;
  onClose: () => void;
}) {
  if (!alert) return null;
  const text = alert.signalId && describe ? describe(alert.signalId) : undefined;
  return (
    <Snackbar
      headline={`${text ? text.title : alert.signalId || 'unknown signal'}:`}
      message={alertMessage(alert)}
      variant={alert.severity === 'critical' ? 'error' : 'warning'}
      open={open}
      handleClose={onClose}
    />
  );
}

interface PanelState {
  timeline: DetectTimeline;
  /** The newest popup; a newer problem replaces it. */
  alert?: DetectAlert;
  /** True once the viewer closed the current popup. */
  dismissed: boolean;
}

type PanelAction = { type: 'payload'; payload: DetectPayload } | { type: 'dismiss' };

/** Adds a payload to the timeline and, for a new problem, makes it the popup; or closes the popup. Pure. */
export function panelReducer(state: PanelState, action: PanelAction): PanelState {
  if (action.type === 'dismiss') return { ...state, dismissed: true };
  const alert = alertOf(state.timeline, action.payload);
  const timeline = addPayload(state.timeline, action.payload);
  return alert ? { timeline, alert, dismissed: false } : { ...state, timeline };
}

export default function DetectPanel() {
  const [{ timeline, alert, dismissed }, dispatch] = useReducer(panelReducer, { timeline: [], dismissed: false });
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
      <DetectAlertPopup
        alert={alert}
        open={!!alert && !dismissed && alertStillOpen(timeline, alert)}
        describe={describeDetectSignal}
        onClose={() => dispatch({ type: 'dismiss' })}
      />
    </>
  );
}
