import { z } from 'zod';

/** Bounds of a group's simultaneous-member limit; plugin config `groupConcurrentMembers` is the default. */
export const GROUP_CONCURRENT_MEMBERS = Object.freeze({ min: 1, max: 16, default: 4 });

export const concurrentMembersSchema = z.number().int().min(GROUP_CONCURRENT_MEMBERS.min).max(GROUP_CONCURRENT_MEMBERS.max);
/**
 * Set one group's own limit, or `null` to use the plugin default again. The Host refuses the write when the
 * group's stored value is no longer `expectedConcurrentMembers` (`null` = no value of its own).
 */
export const groupSetConcurrencySchema = z.strictObject({
  concurrentMembers: concurrentMembersSchema.nullable(),
  expectedConcurrentMembers: concurrentMembersSchema.nullable(),
});
export type GroupSetConcurrency = z.input<typeof groupSetConcurrencySchema>;

/** A group's own value wins; records saved before this field existed use the plugin default. */
export function effectiveConcurrentMembers(group: { concurrentMembers?: number }, fallback: number): number {
  return group.concurrentMembers ?? fallback;
}

/** Parse user text; only a whole number inside the allowed range is accepted. */
export function parseConcurrentMembers(text: string): number | undefined {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return concurrentMembersSchema.safeParse(value).success ? value : undefined;
}
