// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { filterGroupDirectory } from '../../src/client/group-management.js';
import { summary } from './group-fixture.js';

vi.mock('@deepseek-ai/dsh-client-ui-primitives', async () => ({
  ...await import('./platform-primitives.js'),
  rankByName: undefined,
}));

it('opens and searches the group directory when the host omits rankByName', () => {
  const current = summary(), archived = summary();
  current.group = { ...current.group, name: 'HMGroup 评审' };
  archived.group = { ...archived.group, id: 'group:old', name: 'HMGroup 已归档', archived: true };
  const rows = [current, archived];
  expect(filterGroupDirectory(rows, '  ', 'all')).toHaveLength(2);
  expect(filterGroupDirectory(rows, '  hGp审  ', 'all')).toEqual([current]);
  expect(filterGroupDirectory(rows, 'hmg', 'archived')).toEqual([archived]);
  expect(filterGroupDirectory(rows, 'gMh', 'all')).toEqual([]);
  expect(filterGroupDirectory(rows, 'HH', 'all')).toEqual([]);
});
