import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync, lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import type { EngineDirectory } from '../../shared/acp.js';

type Problem = NonNullable<EngineDirectory['problem']>;
export class ProfileError extends Error {
  constructor(readonly problem: Problem) {
    super(problem);
  }
}
export type LiveProfile = {
  product: 'goose' | 'qwen';
  provider: string;
  endpoint: string;
  variable: string;
  models: string[];
  identity: string;
  valid(): boolean;
  authorize(): string;
};

// Only grant a credential to its own provider. No URL, variable, headers or secrets from Remote.
const routes = new Map<string, readonly string[]>([
  ['https://api.openai.com/v1', ['OPENAI_API_KEY']],
  ['https://dashscope.aliyuncs.com/compatible-mode/v1', ['DASHSCOPE_API_KEY']],
  ['https://dashscope-intl.aliyuncs.com/compatible-mode/v1', ['DASHSCOPE_API_KEY']],
  ['https://api.deepseek.com/v1', ['DEEPSEEK_API_KEY']],
  ['https://api.deepseek.com', ['DEEPSEEK_API_KEY']],
  ['https://api.moonshot.cn/v1', ['MOONSHOT_API_KEY']],
  ['https://api.z.ai/api/paas/v4', ['ZAI_API_KEY']],
  ['https://open.bigmodel.cn/api/paas/v4', ['ZHIPUAI_API_KEY']],
]);
const modelId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,105}$/);
const configSchema = z.object({
  security: z.object({ auth: z.object({ selectedType: z.literal('openai') }) }),
  model: z.object({
    name: modelId,
    baseUrl: z.string().optional(),
    providerProtocol: z.literal('openai').optional(),
  }),
  modelProviders: z.object({
    openai: z
      .array(
        z.object({
          id: modelId,
          envKey: z.string().optional(),
          baseUrl: z.string().optional(),
          apiKey: z.never().optional(),
          providerProtocol: z.literal('openai').optional(),
        }),
      )
      .min(1)
      .max(200),
  }),
});
const processSalt = randomBytes(32);
function gooseSource() {
  const { GOOSE_PROVIDER, GOOSE_MODEL, OPENAI_HOST } = process.env;
  const selected = modelId.safeParse(GOOSE_MODEL);
  if (GOOSE_PROVIDER !== 'openai' || !selected.success) throw new ProfileError('config');
  const host = (OPENAI_HOST ?? 'https://api.openai.com').replace(/\/$/, '');
  const local = /^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(host);
  if (!local && host !== 'https://api.openai.com') throw new ProfileError('endpoint');
  return source('goose:env', host + '/v1', local ? 'LOCAL_MODEL_API_KEY' : 'OPENAI_API_KEY', [selected.data]);
}
function source(file: string, endpoint: string, variable: string, models: string[]) {
  const key = process.env[variable];
  if (!key || !/^[\x21-\x7e]{1,4096}$/.test(key)) throw new ProfileError('variable');
  const identity = createHmac('sha256', processSalt)
    .update(JSON.stringify([file, endpoint, variable, models, key]))
    .digest('hex');
  return { identity, models, endpoint, variable, key };
}
function qwenSource() {
  const dir = process.env.QWEN_HOME || join(homedir(), '.qwen');
  if (!isAbsolute(dir)) throw new ProfileError('config');
  const file = join(dir, 'settings.json');
  const st = lstatSync(file);
  if (
    !st.isFile() ||
    st.uid !== process.getuid?.() ||
    st.mode & 0o022 ||
    st.size > 1024 * 1024 ||
    realpathSync(file) !== file
  )
    throw new ProfileError('config');
  const data = configSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
  if (!data.success) throw new ProfileError('config');
  const { model, modelProviders } = data.data;
  const base = (url?: string) => url?.replace(/\/$/, '');
  const selected = modelProviders.openai.filter(
    (m) => m.id === model.name && (!model.baseUrl || base(m.baseUrl) === base(model.baseUrl)),
  );
  if (selected.length !== 1) throw new ProfileError('ambiguous');
  const endpoint = base(selected[0]?.baseUrl);
  const variable = selected[0]?.envKey;
  const local = endpoint && /^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/v1$/.test(endpoint);
  if (
    !endpoint ||
    !variable ||
    !(local ? variable === 'LOCAL_MODEL_API_KEY' : routes.get(endpoint)?.includes(variable))
  )
    throw new ProfileError('endpoint');
  const ids = modelProviders.openai
    .filter((m) => base(m.baseUrl) === endpoint && m.envKey === variable)
    .map((m) => m.id);
  if (ids.length > 64 || ids.length !== new Set(ids).size) throw new ProfileError('ambiguous');
  const models = [model.name, ...ids.filter((id) => id !== model.name)];
  return source(file, endpoint, variable, models);
}
export function cliProfile(product: LiveProfile['product']): LiveProfile {
  const readSource = product === 'qwen' ? qwenSource : gooseSource;
  try {
    const { identity, models, endpoint, variable } = readSource();
    function authorize() {
      try {
        const current = readSource();
        if (identity === current.identity) return current.key;
      } catch {
        /* A disappeared login also revokes the grant. */
      }
      throw new ProfileError('changed');
    }
    return {
      product,
      provider: product === 'qwen' ? 'Qwen Code · OpenAI compatible' : 'Goose · OpenAI',
      identity,
      models,
      endpoint,
      variable,
      authorize,
      valid() {
        try {
          authorize();
          return true;
        } catch {
          return false;
        }
      },
    };
  } catch (e) {
    if (e instanceof ProfileError) throw e;
    throw new ProfileError('config');
  }
}
