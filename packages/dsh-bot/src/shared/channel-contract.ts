import {
  syncInput,
  syncView,
  type SyncInput,
  type SyncView,
  transcriptRequest,
  transcriptPage,
  type TranscriptRequest,
  type TranscriptTurn,
} from './channel-chat.js';
import { z } from 'zod';
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info';
import type { RemoteResult, TypertRemoteSpec } from '@deepseek-ai/dsh-typert-protocol';
import { channelRoster, type ChannelRoster, channelInput, channelView, type ChannelInput, type ChannelView } from './channels.js';
import { computerInput, liveComputerView, type ComputerInput, type ComputerView } from './computer.js';

const codec = <S extends z.ZodType>(typeSymbol: string, schema: S) => ({
  mode: 'strict' as const,
  typeSymbol,
  create: () => schema,
  encode: (v: unknown) => schema.parse(v),
  decode: (v: unknown) => schema.parse(v),
});
function method<I extends z.ZodType, O extends z.ZodType>(service: string, input: I, view: O, symbol = service) {
  const payload = codec(`dsh-bot/${symbol}#Request`, input);
  return {
    service,
    invocation: { kind: 'direct' },
    parameters: [{ name: 'input', source: 'json', codec: payload, strictCodec: payload }],
    result: codec(`dsh-bot/${symbol}#View`, view),
  } as const;
}
export const optionalSpec = {
  package: 'dsh-bot/optional-v1',
  methods: {
    'dshBot.computer/request': method('dshBotComputerRemote', computerInput, liveComputerView),
    'dshBot.channels/roster': {
      service: 'dshBotChannelsRemote',
      invocation: { kind: 'direct' },
      parameters: [],
      result: codec('dsh-bot/channelRoster#View', channelRoster),
    },
    'dshBot.channels/sync': method('dshBotChannelsRemote', syncInput, syncView, 'channelSync'),
    'dshBot.channels/transcript': method(
      'dshBotChannelsRemote',
      transcriptRequest,
      transcriptPage,
      'channelTranscript'
    ),
    'dshBot.channels/request': method('dshBotChannelsRemote', channelInput, channelView),
  },
} as const satisfies TypertRemoteSpec;

export interface ComputerMethods {
  request(input: ComputerInput): Promise<RemoteResult<ComputerView>>;
}
export interface ChannelMethods {
  roster(): Promise<RemoteResult<ChannelRoster>>;
  sync(input: SyncInput): Promise<RemoteResult<SyncView>>;
  transcript(input: TranscriptRequest): Promise<RemoteResult<TranscriptTurn[]>>;
  request(input: ChannelInput): Promise<RemoteResult<ChannelView>>;
}
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteMap {
    'dshBot.channels/roster': ChannelMethods['roster'];
    'dshBot.channels/sync': ChannelMethods['sync'];
    'dshBot.channels/transcript': ChannelMethods['transcript'];
    'dshBot.channels/request': ChannelMethods['request'];
    'dshBot.computer/request': ComputerMethods['request'];
  }
  interface TypertRemoteNamespaceMap {
    'dshBot.channels': ChannelMethods;
    'dshBot.computer': ComputerMethods;
  }
}
export const OPTIONAL_REMOTE = createTypertRemoteInfo(optionalSpec, z);
