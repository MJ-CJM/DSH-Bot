import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computerDefaults, type ComputerView } from '../lib/shared/computer.js';
import { Computers } from '../lib/host/bot-computer/service.js';
import { connect, load } from '../lib/host/bot-computer/io.js';
import { hash, protocol } from '../lib/host/bot-computer/protocol.js';

vi.mock('../lib/host/bot-computer/io.js', () => ({ connect: vi.fn(), load: vi.fn() }));
vi.mock('../lib/host/bot-computer/docker.js', () => ({ assertPrivateDir: vi.fn() }));

const bot = { botId: 'alpha', botCreatedAt: 1 };
const key = hash(JSON.stringify([bot.botId, bot.botCreatedAt]));
const instance = 'a'.repeat(32);
const settings = { ...computerDefaults, model: 'fixture' };
const view = (state: ComputerView['state']): ComputerView => ({ state, revision: 0, jobs: [], tools: [] });

function fixture() {
  const row = { bot, instance, revision: 1, linked: true, settings: { ...settings } };
  const table = new Map([[key, row]]);
  const service = new Computers(
    {
      config: { dataDir: 'synthetic' },
      get: async () => ({ name: 'Alpha', description: 'Test', createdAt: bot.botCreatedAt }),
    } as unknown as ConstructorParameters<typeof Computers>[0],
    { table: () => table } as unknown as ConstructorParameters<typeof Computers>[1]
  );
  return { service, row, table };
}

describe('Bot Computer declarations before the native tool catalog is captured', () => {
  beforeEach(() => {
    vi.mocked(connect).mockReset();
    vi.mocked(load).mockReset().mockImplementation(async (path) => path.endsWith('state.json')
      ? { briefStatus: true, instance }
      : {
          bot, instance, protocol, settings, token: 'b'.repeat(64), docker: 'docker', cli: [],
          pythonIndex: 'https://example.invalid', npmIndex: 'https://example.invalid', leaseMs: 10000,
        });
  });

  it('restores only a verified online manager and clears its hint on a failed read', async () => {
    const { service } = fixture();
    expect(service.canOfferChat(bot)).toBe(false);
    vi.mocked(connect).mockResolvedValueOnce(view('online'));
    await service.restoreChatOffers();
    expect(vi.mocked(connect).mock.calls[0]?.[3]).toEqual({ kind: 'status', brief: true });
    expect(service.canOfferChat(bot)).toBe(true);
    expect(service.canOfferChat({ ...bot, botCreatedAt: 2 })).toBe(false);
    vi.mocked(connect).mockRejectedValueOnce(new Error('timeout'));
    const observation = await service.observeOwner(bot);
    expect(observation?.state).toBe('linked');
    expect(observation?.deliver).toBeUndefined();
    expect(service.canOfferChat(bot)).toBe(false);
  });

  it('never restores an older online reply over a newer pause', async () => {
    const { service, row, table } = fixture();
    let release!: (value: ComputerView) => void;
    const delayed = new Promise<ComputerView>((resolve) => { release = resolve; });
    vi.mocked(connect).mockReturnValueOnce(delayed).mockResolvedValueOnce(view('paused'));
    const pending = service.observeOwner(bot);
    await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());
    table.set(key, { ...row, revision: row.revision + 1 });
    expect((await service.observeOwner(bot))?.state).toBe('paused');
    release(view('online'));
    const stale = await pending;
    expect(stale?.current()).toBe(false);
    expect(stale?.deliver).toBeUndefined();
    expect(service.canOfferChat(bot)).toBe(false);
  });

  it('does not contact an unlinked or unconfigured manager on startup', async () => {
    const { service, row } = fixture();
    row.linked = false;
    await service.restoreChatOffers();
    row.linked = true;
    row.settings.model = '';
    await service.restoreChatOffers();
    expect(service.canOfferChat(bot)).toBe(false);
    expect(load).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it.each([
    ['请用你的电脑跑测试。无需安装工具、读写文件或联网。', true, true, false, false],
    ['请用你的电脑计算。不安装工具，不读写文件，不访问网络。', true, true, false, false],
    ['Run tests on your computer without installing any new tools.', true, true, false, false],
    ['请用你的电脑验证 CSV。', false, true, false, false],
    ['请用你的电脑验证 CSV。', true, false, true, false],
    ['请用你的电脑验证 CSV。', true, true, true, true],
  ] as const)('applies the most restrictive install permission to each submission %s (%s/%s)', async (
    prompt, enabled, channel, expectedOwner, expectedExternal
  ) => {
    const { service, row } = fixture();
    row.settings.install = enabled;
    const job = { id: 'e'.repeat(32), prompt, files: [] };
    vi.mocked(connect).mockResolvedValue(view('online'));
    await service.request({ bot, revision: 1, action: { kind: 'submit', job } }, () => {});
    await service.external(bot, instance, 1, hash('subject'), {
      kind: 'submit', job, install: channel, expires: Date.now() + 10000,
    });
    const submitted = vi.mocked(connect).mock.calls.map(([, , , action]) => action);
    expect(submitted).toMatchObject([
      { kind: 'submit', input: { job, install: expectedOwner } },
      { kind: 'submit', input: { job, install: expectedExternal } },
    ]);
    expect(row.settings.install).toBe(enabled);
  });
});
