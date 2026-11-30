/**
 * The dashboard primitives (DESIGN.md section 19): every view of the showcase and the lab is built
 * from these, on the tokens of src/styles/tokens.css and the styles of src/styles/dash.css.
 */
export { ActivityList, type ActivityItem } from './ActivityList';
export { Bars, BarsPlot, type BarItem } from './Bars';
export { Board, type BoardColumn, type BoardRowData } from './Board';
export { DashCell, DashGrid, DashShell } from './DashShell';
export { Donut, DonutPlot, type Slice } from './Donut';
export {
  ChartFrame,
  ChartTip,
  Legend,
  useSize,
  type LegendItem,
  type TableView,
  type TipRow,
} from './frame';
export { KeepTail, splitRun } from './KeepTail';
export { Kpi, KpiRow, Sparkline, type KpiProps } from './Kpi';
export { LineChart, LinePlot, type EventMark, type LineSeries } from './LineChart';
export {
  PopupPlayer,
  Scrubber,
  usePlayerClock,
  type PlayerClock,
  type PlayerPanel,
  type TimelineMark,
} from './PopupPlayer';
export { SmallMultiples, type Multiple } from './SmallMultiples';
export { Strip, StripPlot, type StripDot, type StripRow } from './Strip';
export { Label, Term } from './Term';
export * as scale from './scale';
