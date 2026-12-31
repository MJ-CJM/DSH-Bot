import { registerOptional } from './optional.js';
import { onlyProactiveChanged, ProactiveLifecycle } from './proactive/lifecycle.js';
import { registerMainChatTimelineCommand } from './external-dispatch/timeline.js';
import { mountFollowUpEvents } from './proactive/follow-up-events.js';
import { Onboarding } from './onboarding/coordinator.js';
import { Capabilities } from './capabilities/service.js';
import { CapabilitiesRemote, CAPABILITIES_HOST } from './capabilities/remote.js';
import { MessagingRemote, MESSAGING_HOST } from './messaging/remote.js';
import { MessagingSafety } from './messaging/safety.js';
import { Messaging, messagingDomain } from './messaging/service.js';
import { MessageStore } from './messaging/store.js';
import { Groups, groupsDomain } from './groups/service.js';
import { prepareGroupRoot } from './groups/roots.js';
import { builtinTeam } from './registry/builtin-seed.js';
import { ReferenceMemory, referenceMemoryDomain } from './reference-memory/service.js';
import { WorkspaceManagement, workspaceDomain } from './workspace/service.js';
import { WorkspaceRemote, ReferenceMemoryRemote, WORKSPACE_HOST } from './workspace/remote.js';
import { GroupsRemote, GROUPS_HOST } from './groups/remote.js';
import { townDomain } from './town/model.js';
import { TownService } from './town/service.js';
import { TownRemote, TOWN_HOST } from './town/remote.js';
import { Collaboration, collaborationDomain } from './collaboration/service.js';
import { CollaborationRemote, ImRemote, COLLABORATION_HOST } from './collaboration/remote.js';
import { openIntegrationStores } from './common/integration-stores.js';
import { Connectors } from './connectors/service.js';
import { Notifications } from './notifications/service.js';
import { ConnectorRemote, NotificationRemote, INTEGRATIONS_HOST } from './connectors/remote.js';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/cordis-plugin-loader';
import type {} from '@deepseek-ai/dsh-typert-registry';
import { TYPERT } from '../typert.host.js';
import { Config as RegistryConfig, DshBotRegistry } from './registry.js';
import { registerStandardBotManage } from './tools/bot-manage.js';
import { DshBotMemoryRemote } from './memory/remote.js';
import { MemoryForgetting } from './memory/forget-service.js';
import { DshBotActivityRemote } from './activity/remote.js';
import { AUTOMATION_HOST, AutomationStatusRemote } from './automation/remote.js';
import type { AutomationStatus } from '../shared/automation-contract.js';
import { MainSessions } from './main-session.js';
import { startAutomation } from './automation/coordinator.js';
import { startShadow } from './shadow/service.js';
import { Supergroup, supergroupDomain } from './supergroup/service.js';
import { SupergroupRemote, SUPERGROUP_HOST } from './supergroup/remote.js';
import { onlyEngineSwitchChanged } from './external-dispatch/settings.js';
import { onlySupergroupChanged } from './supergroup/config.js';
import { redactedErrorMetadata } from './common/operations.js';
export const Config = RegistryConfig.volatile();
export { DshBotRegistry };
export const name = 'dsh-bot';
export const inject = [
  'storageDomain',
  'agentPresets',
  'typert',
  'loader',
  'tools',
  'agents',
  'sessionController',
  'sessionPersistence',
  'sessions',
  'workspaceRegistry',
  'subagents',
];
export function apply(ctx: Context, config: ReturnType<typeof Config>): void {
  let automation: Awaited<ReturnType<typeof startAutomation>> | undefined;
  let status: AutomationStatus = { state: 'starting' };
  const snapshot = (): RegistryConfig => {
    const validated = config.get();
    if (!validated) throw new Error('DSH-Bot settings are missing');
    return structuredClone(validated) as RegistryConfig;
  };
  let applied = snapshot();
  let engineOwner: Capabilities | undefined;
  let supergroup: Supergroup | undefined;
  const proactive = new ProactiveLifecycle(ctx, () => applied);
  proactive.install();
  ctx.effect(() => ctx.on('loader/volatile-update', () => {
    const next = snapshot();
    const hot = onlyProactiveChanged(applied, next);
    const supergroupHot = onlySupergroupChanged(applied, next);
    const engineHot = onlyEngineSwitchChanged(applied, next);
    applied = next;
    if (engineHot) {
      registry.config.externalDispatch.enabled = next.externalDispatch.enabled;
      engineOwner?.engineChanged();
      ctx.emit('dsh-bot/engines-changed');
      registry.invalidate();
    } else if (supergroupHot) {
      registry.config.supergroup = structuredClone(next.supergroup);
      void supergroup?.configChanged().catch(error => ctx.logger.error('[dsh-bot] Supergroup settings update failed', {
        phase: 'supergroup-config-update', ...redactedErrorMetadata(error),
      }));
      ctx.emit('dsh-bot/supergroup-changed');
    } else if (hot) {
      void proactive.replace().catch(error => ctx.logger.error('[dsh-bot] proactive settings update failed', {
        phase: 'proactive-config-update', ...redactedErrorMetadata(error),
      }));
    } else {
      proactive.stopAdmission();
      void ctx.fiber.restart().catch(error => ctx.logger.error('[dsh-bot] settings restart failed', {
        phase: 'settings-restart', ...redactedErrorMetadata(error),
      }));
    }
  }), 'dsh-bot: native volatile settings');
  ctx.effect(() => ctx.typert.register(AUTOMATION_HOST), 'dsh-bot: native schedule contract');
  new AutomationStatusRemote(ctx, () => structuredClone(status));
  ctx.effect(() => ctx.typert.register(TYPERT), 'dsh-bot: Host Remote contract');
  const registry = new DshBotRegistry(ctx, structuredClone(applied), () => ctx.loader.await());
  const rootPreset = prepareGroupRoot(ctx, registry.config.seedExamples ? builtinTeam().map(bot => bot.name) : []);
  // The registry is reachable before main and group removal journals replay.
  let recoveryFinished!: () => void;
  registry.sessionRecovery = new Promise<void>(resolve => { recoveryFinished = resolve; });
  new DshBotMemoryRemote(ctx);
  new DshBotActivityRemote(ctx);
  if (registry.config.enableBotManageInStandard) registerStandardBotManage(ctx);
  let integrations: { close(): Promise<void> } | undefined;
  let collaboration: Collaboration | undefined;
  let optionalServices: Awaited<ReturnType<typeof registerOptional>> | undefined;
  let groups: Groups | undefined;
  let town: TownService | undefined;
  let referenceMemory: ReferenceMemory | undefined;
  let management: WorkspaceManagement | undefined;
  let messaging: Messaging | undefined;
  const safety = new MessagingSafety();
  safety.active = registry.config.messagingEnabled;
  ctx.effect(() => ctx.provide('dshBotMessagingSafety', safety), 'dsh-bot: safety adapter');
  let stopping = false;
  const ready = registry
    .waitUntilReady()
    .then(async () => {
      if (stopping) return;
      registry.shadow = await startShadow(ctx, registry.config);
      const capabilities = new Capabilities(ctx, registry);
      engineOwner = capabilities;
      registerMainChatTimelineCommand(ctx);
      ctx.effect(() => () => capabilities.close(), 'dsh-bot: capabilities');
      await proactive.start(capabilities);
      const sidecars = await openIntegrationStores(ctx);
      const connectors = new Connectors(ctx, sidecars, registry, registry.config.connectorApplyTimeoutMs, () =>
        registry.invalidate(),
      );
      const notifications = new Notifications(
        ctx,
        sidecars,
        registry,
        {
          sendTimeoutMs: registry.config.notificationSendTimeoutMs,
          dailyLimit: registry.config.notificationDailyLimit,
          cooldownSec: registry.config.notificationCooldownSec,
          retentionDays: registry.config.notificationRetentionDays,
          maxRecords: registry.config.notificationMaxRecords,
        },
        () => registry.invalidate(),
      );
      const releases: Array<() => void> = [];
      let closingIntegrations: Promise<void> | undefined;
      integrations = {
        close() {
          closingIntegrations ??= (async () => {
            const results = await Promise.allSettled([notifications.close(), connectors.close()]);
            for (const release of releases.splice(0)) release();
            await sidecars.close();
            const errors = results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));
            if (errors.length) throw new AggregateError(errors, 'Integration shutdown failed');
          })();
          return closingIntegrations;
        },
      };
      await notifications.recover();
      releases.push(ctx.provide('dshBotConnectors', connectors), ctx.provide('dshBotNotifications', notifications));
      releases.push(ctx.on('credentials/reference-updated', (ref) => connectors.credentialChanged(ref)));
      releases.push(ctx.on('dsh-bot/changed', (change) => connectors.botChanged(change.id)));
      new ConnectorRemote(ctx, connectors, notifications);
      new NotificationRemote(ctx, notifications);
      await ctx.effect(() => ctx.typert.register(INTEGRATIONS_HOST), 'dsh-bot: integration Remote');
      const mainSessions = new MainSessions(ctx, registry);
      await mainSessions.start();
      registry.mainSessions = mainSessions;
      const onboarding = new Onboarding(ctx, registry);
      await onboarding.start();
      registry.onboarding = onboarding;
      if (registry.config.messagingEnabled) {
        try {
          await ctx.effect(async () => {
            const domain = await ctx.storageDomain.open(messagingDomain);
            messaging = new Messaging(ctx, registry, new MessageStore(domain, registry.config), safety, { processing: true, coldWake: true, interrupt: true });
            const release = ctx.provide('dshBotMessaging', messaging);
            try {
              await messaging.start();
            } catch (error) {
              release();
              await messaging.close();
              throw error;
            }
            return async () => { release(); await messaging?.close(); };
          }, 'dsh-bot: messaging');
          ctx.logger.info(
            '[dsh-bot] messaging ready; nested run_code messaging disabled',
          );
        } catch {
          messaging = undefined;
          safety.close();
          ctx.logger.warn('[dsh-bot] messaging store unavailable; existing Bot features remain active');
        }
      }
      new MessagingRemote(ctx, messaging);
      await ctx.effect(() => ctx.typert.register(MESSAGING_HOST), 'dsh-bot: messaging Remote');
      try {
        await ctx.effect(async () => {
          const domain = await ctx.storageDomain.open(referenceMemoryDomain);
          try {
            referenceMemory = new ReferenceMemory(ctx, registry, domain, () => registry.invalidate());
          } catch (error) {
            await domain.close();
            throw error;
          }
          return () => referenceMemory?.close();
        }, 'dsh-bot: reference memory');
      } catch {
        ctx.logger.warn('[dsh-bot] reference memory unavailable; internal memory remains active');
      }
      try {
        await ctx.effect(async () => {
          const domain = await ctx.storageDomain.open(workspaceDomain);
          management = new WorkspaceManagement(ctx, registry, connectors, domain);
          return () => management?.close();
        }, 'dsh-bot: management');
      } catch {
        ctx.logger.warn('[dsh-bot] transfer store unavailable; other management entries remain active');
      }
      if (referenceMemory) {
        ctx.effect(
          () => ctx.provide('dshBotReferenceMemory', referenceMemory as ReferenceMemory),
          'dsh-bot: graph service',
        );
        ctx.effect(
          () => ctx.on('dsh-bot/changed', (change) => referenceMemory?.botChanged(change.id)),
          'dsh-bot: graph identity',
        );
      }
      if (management)
        ctx.effect(
          () => ctx.provide('dshBotWorkspace', management as WorkspaceManagement),
          'dsh-bot: management service',
        );
      new WorkspaceRemote(ctx, management);
      new ReferenceMemoryRemote(ctx, referenceMemory);
      await ctx.effect(() => ctx.typert.register(WORKSPACE_HOST), 'dsh-bot: workspace Remote');
      await ctx.effect(async () => {
        const domain = await ctx.storageDomain.open(collaborationDomain);
        collaboration = new Collaboration(ctx, registry, domain, () => registry.invalidate());
        return () => collaboration?.close();
      }, 'dsh-bot: collaboration');
      if (!collaboration) throw new Error('Collaboration startup failed');
      optionalServices = await registerOptional(ctx, registry);
      new CollaborationRemote(ctx, collaboration);
      new ImRemote(ctx);
      await ctx.effect(() => ctx.typert.register(COLLABORATION_HOST), 'dsh-bot: collaboration Remote');
      await ctx.effect(async () => {
        const domain = await ctx.storageDomain.open(groupsDomain);
        groups = new Groups(ctx, registry, domain, () => registry.invalidate());
        return () => groups?.close();
      }, 'dsh-bot: groups');
      if (!groups) throw new Error('Groups startup failed');
      await groups.start(rootPreset);
      recoveryFinished();
      ctx.effect(() => ctx.provide('dshBotGroups', groups as Groups), 'dsh-bot: groups service');
      await ctx.effect(async () => {
        const domain = await ctx.storageDomain.open(supergroupDomain);
        supergroup = new Supergroup(ctx, registry, groups as Groups, domain);
        registry.supergroup = supergroup;
        try { await supergroup.start(); }
        catch (error) { await supergroup.close(); registry.supergroup = undefined; throw error; }
        ctx.emit('dsh-bot/supergroup-changed');
        return async () => { await supergroup?.close(); registry.supergroup = undefined; ctx.emit('dsh-bot/supergroup-changed'); };
      }, 'dsh-bot: Supergroup');
      new SupergroupRemote(ctx, supergroup as Supergroup);
      await ctx.effect(() => ctx.typert.register(SUPERGROUP_HOST), 'dsh-bot: Supergroup Remote');
      ctx.get('dshBotProactive')?.scheduleGroupFollowUps();
      new GroupsRemote(ctx, groups);
      await ctx.effect(() => ctx.typert.register(GROUPS_HOST), 'dsh-bot: groups Remote');
      await ctx.effect(async () => {
        const domain = await ctx.storageDomain.open(townDomain);
        town = new TownService(ctx, registry, groups as Groups, domain);
        return () => town?.close();
      }, 'dsh-bot: town');
      if (!town) throw new Error('Town startup failed');
      new TownRemote(ctx, town);
      await ctx.effect(() => ctx.typert.register(TOWN_HOST), 'dsh-bot: town Remote');
      ctx.effect(() => ctx.provide('dshBotTown', town as TownService), 'dsh-bot: town service');
      new CapabilitiesRemote(ctx, capabilities);
      await ctx.effect(() => ctx.typert.register(CAPABILITIES_HOST), 'dsh-bot: capabilities Remote');
      automation = await startAutomation(ctx, registry);
      await mountFollowUpEvents(ctx, registry);
      await ctx.effect(async () => {
        const forget = new MemoryForgetting(ctx, registry);
        registry.memoryForget = forget;
        await forget.runner.recover();
        return async () => { await forget.runner.close(); registry.memoryForget = undefined; };
      }, 'dsh-bot: forgetting coordinator');
      status = { state: 'ready' };
      // A restored Client may have subscribed before the group and work
      // Remotes existed, and its bounded startup wait may already have elapsed.
      registry.invalidate();
      ctx.logger.info('[dsh-bot] loaded');
    })
    .catch((error) => {
      status = { state: 'failed', reason: 'startup-failed' };
      ctx.logger.error('[dsh-bot] startup failed', { phase: 'startup', ...redactedErrorMetadata(error) });
    }).finally(recoveryFinished);
  ctx.effect(
    () => async () => {
      stopping = true;
      safety.close();
      status = { state: 'stopping' };
      await ready;
      const errors: unknown[] = [];
      for (const close of [
        () => optionalServices?.close(),
        () => registry.onboarding?.close(),
        () => registry.shadow?.close(),
        () => registry.memoryForget?.runner.close(),
        () => messaging?.close(),
        () => referenceMemory?.close(),
        () => management?.close(),
        () => supergroup?.close(),
        () => town?.close(),
        () => groups?.close(),
        () => collaboration?.close(),
        () => integrations?.close(),
        () => automation?.close(),
        () => automation?.stores.close(),
        () => registry.mainSessions?.close(),
        () => registry.close(),
      ]) {
        try {
          await close();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length) throw new AggregateError(errors, 'Bot runtime shutdown failed');
      ctx.logger.info('[dsh-bot] unloaded');
    },
    'dsh-bot: runtime',
  );
}
