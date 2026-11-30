/**
 * What the analysis's parts share: where its marks lead (the showcase and the
 * app each write their own addresses), and which teams were revealed while it
 * was open (they arrive once; teams already revealed are simply there).
 */
import { createContext } from 'react';
import type { InquiryFocus } from '../route';
import type { AnalysisSection } from './model';

export interface AnalysisLinks {
  team(id: string): string;
  inquiry(id: string, focus?: InquiryFocus): string;
  section(s: AnalysisSection): string;
  /** A team's drive, where the page has one. */
  drive?(id: string): string;
}

/** The teams revealed since the view opened. */
export const Arrived = createContext<ReadonlySet<string>>(new Set());
