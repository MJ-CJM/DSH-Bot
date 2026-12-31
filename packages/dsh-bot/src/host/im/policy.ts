import { computerAssignment, computerQuestion } from '../bot-computer/assignment.js';
import { directInstruction } from '../bot-computer/intent.js';
import type { Permission, Policy } from '../../shared/channels.js';
import type { Choice } from './contract.js';
export function control(text: string): Choice | undefined {
  if (/^(?:换个话题|新话题|restart conversation|new topic)[。！!]?$/i.test(text)) return { action: 'reset' };
  const value = text.trim().replace(/[。?!？！]+$/, '');
  const match =
    /^(?:请|帮我)?(?:(停止|停下|取消|停一下|停止执行|stop|cancel)|(?:查一下|查|查看|查询)?(进度呢?|任务进度|状态|做得怎么样了?|到哪了|status|progress))(?:\s*(?:任务)?\s*(T\d+))?$/i.exec(
      value
    );
  if (match) return { action: match[1] ? 'cancel' : 'status', ticket: match[3]?.toUpperCase() };
  // Resuming is a lookup. A follow-up must describe new work to start it.
  const resume = /^(?:请)?(?:继续|接着)(?:刚才|上次)?(?:的)?(?:任务)?\s*(T\d+)?$/i.exec(value);
  if (resume) return { action: 'status', ticket: resume[1]?.toUpperCase() };
  const suffix = /^(T\d+)\s*(?:的)?(进度|状态|做得怎么样了?)$/i.exec(value);
  if (suffix) return { action: 'status', ticket: suffix[1]?.toUpperCase() };
}
export function previewAction(text: string): Permission {
  const c = control(text);
  if (c?.action === 'cancel' || c?.action === 'status') return c.action;
  if (computerQuestion(text)) return 'chat';
  if (computerAssignment(text)) return 'computer';
  if (/新建|创建文件|create file/i.test(text)) return 'create';
  if (/写入|修改|改了|保存到|write to|edit /i.test(text)) return 'write';
  if (/读取|查看文件|read file/i.test(text)) return 'read';
  if (/帮我|做一|整理|生成|验证|起草|prepare|draft|create /i.test(text)) return 'task';
  return 'chat';
}
export function required(action: Choice['action']): Permission[] {
  if (action === 'reset') return ['chat'];
  if (action === 'write') return ['task', 'read', 'write'];
  if (action === 'computer' || action === 'read' || action === 'create') return ['task', action];
  return [action];
}
export function decide(policy: Policy, action: Choice['action']) {
  const needs = required(action);
  if (
    (policy.expires ?? Infinity) <= Date.now() ||
    needs.some((k) => policy.modes[k] === 'deny') ||
    (['read', 'create', 'write'].includes(action) && !policy.project)
  )
    return { mode: 'deny' as const, pending: [] };
  const pending = needs.filter((k) => policy.modes[k] === 'ask');
  return { mode: pending.length ? ('ask' as const) : ('allow' as const), pending };
}
export const taskAction = (action?: string) =>
  ['task', 'computer', 'read', 'create', 'write'].includes(action ?? '');

/** A classifier can suggest an operation, but quoted examples, pasted code
 * and hypothetical instructions cannot select its target. */
export function explicitAction(text: string, choice: Choice) {
  if (choice.action === 'chat') return true;
  if (computerQuestion(text)) return false;
  if (choice.action === 'status' || choice.action === 'reset') return true;
  if (choice.action === 'computer') return computerAssignment(text);
  if (computerAssignment(text)) return false;
  const direct = directInstruction(text);
  if (!direct) return false;
  if (choice.action === 'cancel') return /停|取消|终止|\b(?:stop|cancel|abort)\b/iu.test(direct);
  if ('file' in choice) {
    if (!direct.includes(choice.alias) || !direct.includes(choice.file)) return false;
    if (choice.action === 'create')
      return /新建|创建|新增|生成|另存|\b(?:create|new|save|generate)\b/iu.test(direct);
    if (choice.action === 'write')
      return /改|更新|写入|保存|替换|补充|修复|追加|\b(?:edit|replace|write|modify|update|save|append|fix)\b/iu.test(
        direct
      );
    return /读|看|总结|分析|检查|核对|概括|审阅|\b(?:read|show|summari[sz]e|review|check|analy[sz]e)\b/iu.test(
      direct
    );
  }
  return true;
}
