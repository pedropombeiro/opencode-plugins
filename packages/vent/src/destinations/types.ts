export const VENT_CATEGORIES = [
  'tooling',
  'documentation',
  'skill',
  'permissions',
  'environment',
  'workflow',
  'instruction',
  'other',
] as const;

export type VentCategory = (typeof VENT_CATEGORIES)[number];

export interface VentInput {
  title: string;
  friction: string;
  context: string;
  evidence?: string;
  suggestion?: string;
  category?: VentCategory;
  labels?: string[];
  destination?: string;
  unrelatedReason?: string;
  onClosedMatch?: 'reopen' | 'create';
  closedMatchUrl?: string;
}

export interface VentMetadata {
  date: string;
  timestamp: string;
  /** Resolved opencode-vent package version, such as `opencode-vent@0.7.0`. */
  pluginVersion?: string;
  /** Running OpenCode version, from the plugin context's app info. */
  appVersion?: string;
  /** Hostname plus platform release, such as `nas (linux 6.12.1)`. */
  host?: string;
  /** Why the checkout rows are absent: the caller passed `unrelatedReason`. */
  unrelatedReason?: string;
  directory?: string;
  remote?: string;
  branch?: string;
  sessionID?: string;
  category?: VentCategory;
}

export interface VentResult {
  action: 'created' | 'commented' | 'reopened' | 'closed-match';
  destination: string;
  destinationType: 'gitlab' | 'github' | 'file';
  url?: string;
  path?: string;
  title: string;
  matchedTitle?: string;
  matchScore?: number;
  closedLabels?: string[];
  note?: string;
}
