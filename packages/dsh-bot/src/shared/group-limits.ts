/** Ordinary groups can use the full roster supported by the group protocol. */
export const GROUP_MEMBER_LIMIT = 16;

export const effectiveGroupMemberLimit = (configured: number): number => Math.min(configured, GROUP_MEMBER_LIMIT);

/** Automatic collaborations retain their own smaller ceiling, including for legacy settings up to 16. */
export const SUPERGROUP_MEMBER_LIMIT = 6;
export const effectiveSupergroupMemberLimit = (configured: number): number => Math.min(configured, SUPERGROUP_MEMBER_LIMIT);
