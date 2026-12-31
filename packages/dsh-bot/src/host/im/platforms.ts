import type { Context } from '@deepseek-ai/cordis';
import { platformInfo, type PlatformInfo, type ChannelLabel } from '../../shared/channels.js';
import { sameBot } from '../../shared/identity.js';
import { hasCredential } from '../../shared/secrets.js';
import type { Binding, ImService } from './contract.js';

// Only adapters registered by the Host can provide transport. A platform
// name from an IM catalog or client input cannot activate an adapter.
export interface MessageAdapter {
  info: PlatformInfo;
  transport(ctx: Context): ImService | undefined;
  installed(ctx: Context): boolean;
  // The common admission checks still run after provider normalization.
  normalize?(raw: unknown): unknown;
}

export class ChannelPlatforms {
  private readonly adapters = new Map<string, MessageAdapter>();
  constructor(items: readonly MessageAdapter[]) {
    for (const item of items) {
      const info = platformInfo.parse(item.info);
      if (this.adapters.has(info.id)) throw new Error('duplicate channel adapter');
      this.adapters.set(info.id, item);
    }
  }
  list() {
    return Array.from(this.adapters.values(), (item) => item.info);
  }
  get(id?: string) {
    if (id !== undefined) return this.adapters.get(id);
    return this.adapters.size === 1 ? this.adapters.values().next().value : undefined;
  }
  label(app: Binding, bindings: readonly Binding[]): ChannelLabel {
    // One stable, unambiguous label in settings, the picker and the transcript.
    // Only siblings of this Bot can influence the displayed suffix length.
    const siblings = bindings.filter((b) => b.active && sameBot(b.bot, app.bot) && b.generation !== app.generation);
    let width = 6;
    while (width < app.generation.length && siblings.some((b) => b.generation.endsWith(app.generation.slice(-width))))
      width++;
    const raw = app.account.name?.trim();
    const name = raw && !hasCredential(raw) ? raw : undefined;
    return {
      id: app.generation,
      ...(app.alias ? { alias: app.alias } : {}),
      ...(siblings.length ? { shortId: app.generation.slice(-width) } : {}),
      platform: app.platform,
      name: this.get(app.platform)?.info.name ?? { zh: app.platform, en: app.platform },
      account: name || app.account.botId,
    };
  }
}
