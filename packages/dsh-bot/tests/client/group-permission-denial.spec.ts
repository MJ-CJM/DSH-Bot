import type { SessionEventLikeEntry } from '@deepseek-ai/dsh-api-session-controller/client';
import { describe, expect, it } from 'vitest';
import type { ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client';
import { hasPermissionDenial, hasPermissionEvent } from '../../src/client/group-permission-denial.js';

type Block = { kind?: 'tool-result'; phase?: 'start'; isError?: boolean; error?: { name: string; code: string }; subCalls: Block[] };
const result = (code?: string, subCalls: Block[] = []): Block => ({ kind: 'tool-result', isError: code !== undefined,
  ...(code ? { error: { name: 'FsError', code } } : {}), subCalls });
const running = (subCalls: Block[] = []): Block => ({ phase: 'start', subCalls });
const snapshot = (...roots: Block[]) => ({ nodes: { values: () => [
  { kind: 'assistant-step', data: { blocks: [] } },
  ...roots.map(root => ({ kind: 'tool-call', data: { root } })),
] } }) as unknown as ChatSnapshot;

describe('group permission denial', () => {
  it('detects native sandbox and Auto review denials, including PTC subcalls', () => {
    expect(hasPermissionDenial(snapshot(result('FS_SANDBOX_DENIED')))).toBe(true);
    expect(hasPermissionDenial(snapshot(result('AUTO_REVIEW_DENIED')))).toBe(true);
    expect(hasPermissionDenial(snapshot(result(undefined, [result(undefined), result('FS_SANDBOX_DENIED')])))).toBe(true);
    expect(hasPermissionDenial(snapshot(running([result('FS_SANDBOX_DENIED')])))).toBe(true);
  });
  it('detects structured approval rejection without treating unstructured user wording as proof', () => {
    expect(hasPermissionDenial(snapshot(result('APPROVAL_REJECTED')))).toBe(true);
    expect(hasPermissionDenial(snapshot(running([result('APPROVAL_REJECTED')])))).toBe(true);
    expect(hasPermissionDenial(snapshot(result('the user rejected tool')))).toBe(false);
  });
  it('ignores other failures, OS permission errors, running calls and missing projections', () => {
    expect(hasPermissionDenial(undefined)).toBe(false);
    expect(hasPermissionDenial(snapshot())).toBe(false);
    expect(hasPermissionDenial(snapshot(result(undefined), result('CODE_RUN_FAILED'), result('FS_PERMISSION_DENIED'), running()))).toBe(false);
  });
});

describe('native permission receipts without a mounted Chat projection', () => {
  const entry = (type: string, data: unknown) => ({type:'event',event:{type,data}} as SessionEventLikeEntry);
  const receipt = (code:string, isError=true) => entry('tool/result',{message:{isError},error:{code}});
  const input = entry('user/message',{id:'current'});
  it('recognizes only a structured failure in the current delivery', () => {
    for (const code of ['FS_SANDBOX_DENIED','AUTO_REVIEW_DENIED','APPROVAL_REJECTED']) {
      expect(hasPermissionEvent([input,receipt(code)], 'current')).toBe(true);
      expect(hasPermissionEvent([receipt(code),input], 'current')).toBe(false);
      expect(hasPermissionEvent([input,receipt(code)], 'other')).toBe(false);
      expect(hasPermissionEvent([input,receipt(code,false)], 'current')).toBe(false);
    }
    expect(hasPermissionEvent([receipt('FS_PERMISSION_DENIED')])).toBe(false);
    expect(hasPermissionEvent([entry('user/message',{text:'FS_SANDBOX_DENIED'})])).toBe(false);
  });
});
