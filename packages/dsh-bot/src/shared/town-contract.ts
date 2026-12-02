import { z } from 'zod';
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info';
import type { RemoteResult, TypertRemoteSpec } from '@deepseek-ai/dsh-typert-protocol';
import { botSchema } from './schema.js';
import {
  townAssembleGroupInputSchema,
  townAssembleGroupResultSchema,
  townBotCardSchema,
  townBundleSchema,
  townCaptureBotInputSchema,
  townCaptureGroupInputSchema,
  townCardIdSchema,
  townCustomCatalogSchema,
  townGroupCardSchema,
  townGroupPreviewInputSchema,
  townGroupPreviewSchema,
  townInstallBotInputSchema,
} from './town.js';

const codec = <S extends z.ZodType>(name: string, schema: S) => ({
  mode: 'strict' as const,
  typeSymbol: `dsh-bot/town#${name}`,
  create: () => schema,
  encode: (value: unknown) => schema.parse(value),
  decode: (value: unknown) => schema.parse(value),
});
const param = <S extends z.ZodType>(name: string, schema: S) => ({
  name,
  source: 'json' as const,
  codec: codec(name, schema),
  strictCodec: codec(name, schema),
});
const base = { service: 'dshBotTownRemote', invocation: { kind: 'direct' as const } };

export const townSpec = {
  package: 'dsh-bot/town',
  methods: {
    'dshBot.town/customCatalog': {
      ...base,
      parameters: [],
      result: codec('CustomCatalog', townCustomCatalogSchema),
    },
    'dshBot.town/installBot': {
      ...base,
      parameters: [param('input', townInstallBotInputSchema)],
      result: codec('InstalledBot', botSchema),
    },
    'dshBot.town/previewGroup': {
      ...base,
      parameters: [param('input', townGroupPreviewInputSchema)],
      result: codec('GroupPreview', townGroupPreviewSchema),
    },
    'dshBot.town/assembleGroup': {
      ...base,
      parameters: [param('input', townAssembleGroupInputSchema)],
      result: codec('AssembledGroup', townAssembleGroupResultSchema),
    },
    'dshBot.town/captureBot': {
      ...base,
      parameters: [param('input', townCaptureBotInputSchema)],
      result: codec('CapturedBotCard', townBotCardSchema),
    },
    'dshBot.town/captureGroup': {
      ...base,
      parameters: [param('input', townCaptureGroupInputSchema)],
      result: codec('CapturedGroupCard', townGroupCardSchema),
    },
    'dshBot.town/saveCustomBot': {
      ...base,
      parameters: [param('card', townBotCardSchema)],
      result: codec('SavedBotCard', townBotCardSchema),
    },
    'dshBot.town/saveCustomGroup': {
      ...base,
      parameters: [param('card', townGroupCardSchema)],
      result: codec('SavedGroupCard', townGroupCardSchema),
    },
    'dshBot.town/removeCustom': {
      ...base,
      parameters: [param('id', townCardIdSchema)],
      result: codec('RemovedCustom', z.boolean()),
    },
    'dshBot.town/importBundle': {
      ...base,
      parameters: [param('bundle', townBundleSchema)],
      result: codec('ImportedCatalog', townCustomCatalogSchema),
    },
    'dshBot.town/exportBundle': {
      ...base,
      parameters: [param('input', z.strictObject({ ids: z.array(townCardIdSchema).max(300).optional() }))],
      result: codec('ExportedBundle', townBundleSchema),
    },
  },
} as const satisfies TypertRemoteSpec;

type Methods = typeof townSpec.methods;
type Args<P extends readonly unknown[]> = {
  -readonly [K in keyof P]: P[K] extends { codec: { create: () => infer S extends z.ZodType } } ? z.input<S> : never;
};
type Result<K extends keyof Methods> = z.output<ReturnType<Methods[K]['result']['create']>>;

export type TownMethods = {
  [K in keyof Methods as K extends `dshBot.town/${infer M}` ? M : never]: (
    ...args: Args<Methods[K]['parameters']>
  ) => Promise<Result<K>>;
};

export type TownRemoteMethods = {
  [K in keyof Methods as K extends `dshBot.town/${infer M}` ? M : never]: (
    ...args: Args<Methods[K]['parameters']>
  ) => Promise<RemoteResult<Result<K>>>;
};

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    'dshBot.town': TownRemoteMethods;
  }
  interface TypertRemoteMap {
    'dshBot.town/customCatalog': TownRemoteMethods['customCatalog'];
    'dshBot.town/installBot': TownRemoteMethods['installBot'];
    'dshBot.town/previewGroup': TownRemoteMethods['previewGroup'];
    'dshBot.town/assembleGroup': TownRemoteMethods['assembleGroup'];
    'dshBot.town/captureBot': TownRemoteMethods['captureBot'];
    'dshBot.town/captureGroup': TownRemoteMethods['captureGroup'];
    'dshBot.town/saveCustomBot': TownRemoteMethods['saveCustomBot'];
    'dshBot.town/saveCustomGroup': TownRemoteMethods['saveCustomGroup'];
    'dshBot.town/removeCustom': TownRemoteMethods['removeCustom'];
    'dshBot.town/importBundle': TownRemoteMethods['importBundle'];
    'dshBot.town/exportBundle': TownRemoteMethods['exportBundle'];
  }
}

export const TOWN_REMOTE = createTypertRemoteInfo(townSpec, z);
