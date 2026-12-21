import { findBuiltInTownGroup } from './town-catalog.js';
import type { TownGroupCard } from './town.js';

// Only the bundled templates with a designated coordinator opt into supervision.
// A custom or imported copy can carry the same labels, source and role IDs.
const leaderSlots = new Map([
  ['T02', 'role-1'], // Publishing lead
  ['T05', 'role-1'], // Chief
  ['T06', 'role-1'], // Research lead
  ['T09', 'role-3'], // Referee
  ['T10', 'role-2'], // Dispatch coordinator
]);

export function townLeaderRole(card: TownGroupCard): string | undefined {
  if (card.mode !== 'natural' || findBuiltInTownGroup(card.id) !== card) return;
  return leaderSlots.get(card.id);
}
