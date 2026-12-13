// @vitest-environment jsdom
import assert from 'node:assert/strict';
import type { Context } from '@deepseek-ai/cordis';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import en from '../../locale/en.json';
import { GroupConversationDirectory } from '../../src/client/components/GroupConversationDirectory.js';
import type { GroupRecord } from '../../src/shared/groups.js';
import type { GroupActions } from '../../src/client/groups-state.js';

class NativeList<T> {
  readonly listeners = new Set<() => void>();
  subscriptions = 0;
  constructor(private snapshot: T) {}
  getSnapshot() { return this.snapshot; }
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    this.subscriptions++;
    return () => { this.listeners.delete(listener); };
  }
  publish(snapshot: T) {
    this.snapshot = snapshot;
    for (const notify of this.listeners) notify();
  }
}

it('retains the receiver of both native list subscriptions, updates the group picker and disposes the listeners', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const sessions = new NativeList({ byId: { room: { cwd: '/original', projectionValues: { workingDirectory: '/first' } } } });
  const workspaces = new NativeList({ items: [{ workspaceId: 'first', path: '/first' }] });
  const ctx = { sessions: { list: sessions }, workspaces: { list: workspaces }, uiWorkspace: {} } as unknown as Context;
  const group = { rootSessionId: 'room', cwd: '/original' } as GroupRecord;
  const element = document.createElement('div'); document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<GroupConversationDirectory ctx={ctx} group={group}
      actions={{} as GroupActions} t={key => (en.ui as Record<string, string>)[key] ?? key} />));
    const anchor = element.querySelector('button');
    assert.ok(anchor, 'group directory switcher button is present');
    expect(anchor.textContent).toBe('first');
    expect(anchor.title).toContain('/first');
    expect(sessions.listeners.size).toBe(1);
    expect(workspaces.listeners.size).toBe(1);
    await act(async () => {
      sessions.publish({ byId: { room: { cwd: '/original', projectionValues: { workingDirectory: '/next' } } } });
      workspaces.publish({ items: [{ workspaceId: 'other', path: '/other-workspace' }] });
    });
    expect(anchor.textContent).toBe('next');
    expect(anchor.getAttribute('aria-label')).toContain('/next');
    await act(async () => anchor.click());
    expect(document.querySelector('[role="menu"]')?.textContent).toContain('/other-workspace');
    expect(sessions.subscriptions).toBe(1);
    expect(workspaces.subscriptions).toBe(1);
  } finally {
    await act(async () => root.unmount()); element.remove();
  }
  expect(sessions.listeners.size).toBe(0);
  expect(workspaces.listeners.size).toBe(0);
});
