import type { ViewLevelKey } from '@contracts/admin';

export const VIEW_LEVELS: { key: ViewLevelKey; label: string; note: string }[] = [
  { key: 'organisation', label: 'Organisation', note: 'Everyone’s records.' },
  { key: 'team', label: 'Team', note: 'Records of everyone in their team, and all parties.' },
  { key: 'user', label: 'User', note: 'Only what they entered or is assigned to them, parties included.' },
];
export const VIEW_LEVEL_LABEL = Object.fromEntries(VIEW_LEVELS.map((v) => [v.key, v.label])) as Record<ViewLevelKey, string>;
