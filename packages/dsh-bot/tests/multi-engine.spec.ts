import { Config } from '../src/host/registry-config.js';
import { linkSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { directedTask } from '../src/shared/codex-chat-task.js';
import { ProductDirectory } from '../src/host/external-dispatch/products.js';
import { ProjectSnapshot } from '../src/host/external-dispatch/project-snapshot.js';
import { isolatedEnv } from '../src/host/external-dispatch/local-agent.js';
import { assertBoundSpawn } from '../src/host/external-dispatch/bound-activation.js';

const task = (text: string, kind = 'user') => directedTask({ source: { kind }, content: [{ type: 'text', text }] });

describe('explicit delegation and discovery', () => {
  it.each([
    ['Claude Code', 'claude-code'],
    ['OpenCode', 'opencode'],
    ['Qwen Code', 'qwen-code'],
    ['DevEco Code', 'deveco'],
  ])('routes only a named %s request', (name, id) => {
    expect(task('请让 ' + name + ' 核对')).toEqual({ executor: id, text: '核对' });
    expect(task('Ask ' + name + ' to review')).toEqual({ executor: id, text: 'review' });
    expect(task('让 ' + name + ' 核对', 'agent')).toBeUndefined();
    expect(task('不要让 ' + name + ' 核对')).toBeUndefined();
    expect(task('用 ' + name + 'CLI 核对')).toBeUndefined();
  });
  it.each(['0.3.0-rc.2','0.3.0-rc.3','0.3.0-rc.4'])('keeps an unavailable product distinct from Codex and denies a spawn without the original activation on %s', async (version) => {
    const directory = new ProductDirectory();
    const ctx = {
      get: () => ({
        resolution: {
          entries: [{ scope: 'installation', name: '@deepseek-ai/dsh-subagent', version }],
        },
      }),
    };
    await directory.scan(ctx as never, { agents: [{ enabled: true, id: 'qwen-code' }] } as never);
    expect(directory.view().products?.[0]).toMatchObject({ engine: 'qwen-code', status: 'unverified', write: false });
    expect(directory.get('qwen-code')).toBeUndefined();
    expect(() => assertBoundSpawn('opencode', '/tmp')).toThrow();
  });
  it('scrubs ambient credentials and unrelated settings', () => {
    vi.stubEnv('DSH_BOT_CLAUDE_API_KEY', 'secret');
    try {
      const env = isolatedEnv({ HOME: 'scratch', ANTHROPIC_API_KEY: 'own' });
      expect(env.DSH_BOT_CLAUDE_API_KEY).toBeUndefined();
      expect(env.ANTHROPIC_API_KEY).toBe('own');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe.skipIf(process.platform === 'win32')('approved source snapshot', () => {
  let directory = '';
  const path = (file = 'pages.py') => join(directory, file);
  function project(write = true) {
    directory = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-approved-')));
    writeFileSync(path(), 'return n // size');
    writeFileSync(path('test.py'), 'original test');
    writeFileSync(path('private.py'), 'not selected');
    return new ProjectSnapshot({ directory, files: ['pages.py', 'test.py'], editable: 'pages.py' }, write);
  }
  const change = (file = 'pages.py') =>
    JSON.stringify({ file, original: 'n // size', replacement: '(n+size-1) // size', summary: 'done' });
  afterEach(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
    directory = '';
  });
  it('only includes named files, verifies a unique replacement and shows the change', () => {
    const p = project();
    expect(p.prompt('fix')).not.toContain('not selected');
    expect(p.finish(change(), () => {})).toContain('+ (n+size-1) // size');
    expect(readFileSync(path(), 'utf8')).toBe('return (n+size-1) // size');
    expect(readFileSync(path('test.py'), 'utf8')).toBe('original test');
    expect(() => p.finish(change('test.py'), () => {})).toThrow();
  });
  it('does not interpret JSON as edits in a read-only chat', () => {
    const p = project(false);
    expect(p.finish(change(), () => {})).toEqual(change());
    expect(readFileSync(path(), 'utf8')).toBe('return n // size');
  });
  it('blocks concurrent changes and revoked writes before publication', () => {
    const p = project();
    let calls = 0;
    expect(() =>
      p.finish(change(), () => {
        if (++calls === 2) throw Error('revoked');
      }),
    ).toThrow('revoked');
    expect(readFileSync(path(), 'utf8')).toBe('return n // size');
    writeFileSync(path(), 'concurrent');
    expect(() => p.finish(change(), () => {})).toThrow();
    expect(readFileSync(path(), 'utf8')).toBe('concurrent');
  });
  it('rejects hardlinks, traversal and private or secret-bearing files', () => {
    project();
    const open = (name: string) => new ProjectSnapshot({ directory, files: [name] }, false);
    linkSync(path(), path('alias.py'));
    for (const file of ['alias.py', '../other.py', '.env', 'secrets.py']) expect(() => open(file)).toThrow();
    writeFileSync(path('content.py'), 'sk-' + 'a'.repeat(26));
    expect(() => open('content.py')).toThrow();
    if (process.platform !== 'win32') {
      symlinkSync(path('private.py'), path('link.py'));
      expect(() => open('link.py')).toThrow();
    }
  });
});

import { engineStatusQuery } from '../src/host/external-dispatch/status-query.js';
import { explicitEngineTask } from '../src/shared/group-engine.js';

it('distinguishes status questions, group member selection and named tasks', () => {
  const status = (text: string) => engineStatusQuery({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
  expect(status('OpenCode 派工完成了吗？')).toMatchObject({ engine: 'opencode', scope: 'delegated' });
  expect(status('What is the status of Claude Code?')).toMatchObject({ engine: 'claude-code', scope: 'any' });
  expect(status('OpenCode 派工完成了吗？再跑一次')).toBeUndefined();
  expect(explicitEngineTask('@研究员 让 OpenCode 修复分页')).toEqual({ executor: 'opencode', text: '修复分页' });
});

it('allows an agent with no project at all and rejects an incomplete project',()=>{
  const agent={id:'opencode' as const,path:'/opt/opencode',model:'anthropic/claude-haiku-4-5-20251001',enabled:true};
  const base={enabled:true,maxTaskChars:1024,resultPreviewChars:512};
  expect(Config({externalDispatch:{...base,agents:[agent]}}).externalDispatch.agents?.[0]?.project).toBeUndefined();
  expect(()=>Config({externalDispatch:{...base,agents:[{...agent,project:{directory:'/tmp',files:[]}}]}})).toThrow();
});

import { cliProfile, matchesClaude, validModel } from '../src/host/external-dispatch/cli-profile.js';
import { mkdirSync } from 'node:fs';

describe.skipIf(process.platform==='win32')('local CLI routing',()=>{
  const setup=()=>{
    const root=realpathSync(mkdtempSync(join(tmpdir(),'account-')));
    mkdirSync(join(root,'opencode'));
    for(const key of ['CLAUDE_CONFIG_DIR','XDG_DATA_HOME','XDG_STATE_HOME','XDG_CONFIG_HOME'])vi.stubEnv(key,root);
    for(const key of ['OPENCODE_CONFIG','OPENCODE_CONFIG_DIR','OPENCODE_DB','OPENCODE_AUTH_CONTENT','OPENCODE_CONFIG_CONTENT','ANTHROPIC_BASE_URL','ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','ANTHROPIC_MODEL'])vi.stubEnv(key,undefined);
    return root;
  };
  afterEach(()=>vi.unstubAllEnvs());
  it('binds the TUI model and refuses a replaced account or model selection',()=>{
    const root=setup();
    try{
      const path=join(root,'opencode/model.json');
      const auth=join(root,'opencode/auth.json');
      writeFileSync(auth,'{}');
      writeFileSync(path,JSON.stringify({recent:[{providerID:'zhipuai-coding-plan',modelID:'glm-5.4'}]}));
      const cli=cliProfile('opencode');
      expect(cli.model).toBe('zhipuai-coding-plan/glm-5.4');
      expect(cli.valid()).toBe(true);
      writeFileSync(auth,'{"other":{}}');
      expect(cli.valid()).toBe(false);
      const next=cliProfile('opencode');
      writeFileSync(path,'{}');
      expect(next.valid()).toBe(false);
      writeFileSync(join(root,'opencode/opencode.json'),JSON.stringify({provider:{x:{options:{}}}}));
      expect(()=>cliProfile('opencode')).toThrow();
    }finally{rmSync(root,{recursive:true,force:true});}
  });
  it('uses only the approved API input and model, refuses an endpoint change',()=>{
    const root=setup();
    try{
      writeFileSync(join(root,'settings.json'),JSON.stringify({model:'opus[1m]',env:{ANTHROPIC_API_KEY:'secret-test'},hooks:{}}));
      const cli=cliProfile('claude-code');
      expect(cli.model).toBe('opus[1m]');
      expect(cli.key?.()).toBe('secret-test');
      expect(JSON.stringify(cli)).not.toContain('secret-test');
      vi.stubEnv('ANTHROPIC_BASE_URL','https://example.invalid');
      expect(cli.valid()).toBe(false);
      expect(cli.key?.()).toBeUndefined();
      expect(()=>cliProfile('claude-code')).toThrow();
    }finally{rmSync(root,{recursive:true,force:true});}
  });
  it('checks aliases and qualified model ids',()=>{
    expect(matchesClaude('opus[1m]','claude-opus-4-6')).toBe(true);
    expect(matchesClaude('opus','claude-sonnet-4-6')).toBe(false);
    expect(validModel('opencode','deepseek/deepseek-v4-pro')).toBe(true);
    expect(validModel('opencode','bad/../id')).toBe(false);
  });
});
