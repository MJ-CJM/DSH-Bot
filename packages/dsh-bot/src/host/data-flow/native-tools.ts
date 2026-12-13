/** Native workspace operations share one scope for roots, children and cleanup admission.
 * Presence in the host preset and ownership of the active definition are still required. */
export const WORKSPACE_TOOL_NAMES = [
  'read', 'write', 'edit', 'apply_patch', 'read_image', 'glob', 'grep', 'bash', 'pwsh',
  'job_output', 'job_list', 'job_kill',
] as const;
export const WORKSPACE_CHILD_FIELDS = ['prompt', 'name', 'description'] as const;

/** Closed native tool catalog. Names alone never grant execution authority. */
export const NATIVE_TOOL_NAMES = [
  ...WORKSPACE_TOOL_NAMES,
  'web_search', 'web_fetch', 'skill', 'present',
  'schedule_create', 'schedule_list', 'schedule_update', 'schedule_delete',
  'list_agents', 'send_message', 'interrupt_agent', 'ask_user_question', 'todo_write',
  'get_goal', 'create_goal', 'update_goal', 'bot_manage',
] as const;
