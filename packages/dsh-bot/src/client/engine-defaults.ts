import type { DispatchPage, Executor, RuntimeSource } from '../shared/external-dispatch.js';

// Project choice belongs to the Bot. Engine and model choices never cross products.
export function engineDirectory(page?: DispatchPage, defaultCwd?: string) {
  return page?.preference?.directory || page?.engineDefaults?.directory || page?.chatDirectory || defaultCwd;
}

export function engineSelection(
  page: DispatchPage | undefined,
  engine: Executor | 'dsh',
  picked?: RuntimeSource,
  selection?: string,
) {
  const active = (page?.preference?.engine ?? 'codex') === engine ? page?.preference : undefined;
  const saved = page?.engineDefaults?.choices.find(c => c.engine === engine && !c.connectionId);
  if (engine === 'codex') {
    const source = picked ?? (active ? active.source ?? 'bundled' : saved?.source) ?? page?.runtimes?.[0]?.source;
    const runtime = page?.runtimes?.find(r => r.source === source);
    const missing = !!page?.runtimes?.length && !!source && !runtime;
    const match = !!saved && saved.source === source && !!runtime && !!saved.model && !!saved.option &&
      (!active || active.runtimeFingerprint === saved.option);
    return { source, runtime, saved, match, missing, changed: !!saved && !picked && !match };
  }

  const options = page?.products?.find(p => p.engine === engine)?.options;
  const wanted = selection ?? active?.runtimeFingerprint ?? saved?.option;
  const exact = options?.find(o => o.option === wanted);
  // A CLI update may change the option ID. A matching source AND model can
  // prefill the review, but never substitute another billing source or model.
  const equivalent = !selection && saved?.auth && saved.model
    ? options?.find(o => o.auth === saved.auth && o.model === saved.model) : undefined;
  const option = exact ?? equivalent ?? (!wanted && !saved?.model
    ? options?.find(o => o.preferred) ?? options?.[0] : undefined);
  const missing = !!options?.length && !option;
  const match = !!saved && !!exact && saved.option === exact.option;
  const changed = !!options?.length && !selection && !!wanted && !exact;
  return { source: 'local' as const, option, saved, match, missing, changed };
}

export function acpSelection(page: DispatchPage | undefined, entry: NonNullable<DispatchPage['acp']>[number]) {
  const active = page?.preference?.connectionId === entry.id ? page.preference : undefined;
  const saved = page?.engineDefaults?.choices.find(c => c.engine === 'acp' && c.connectionId === entry.id);
  const models = entry.live?.models;
  const previous = models?.find(m => m.option === active?.runtimeFingerprint) ??
    models?.find(m => m.id === saved?.model);
  return {
    option: previous?.option ?? (models && saved?.model ? '' : entry.option),
    restored: !!previous && !!saved && !active,
  };
}
