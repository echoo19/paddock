/** Where the analysis's marks lead, and which teams were revealed while it was open. */
import { createContext } from 'react';
import type { InquiryFocus } from '../route';
import type { AnalysisSection } from './model';

export interface AnalysisLinks {
  team(id: string): string;
  inquiry(id: string, focus?: InquiryFocus): string;
  section(s: AnalysisSection): string;
  drive?(id: string): string;
}

export const Arrived = createContext<ReadonlySet<string>>(new Set());
