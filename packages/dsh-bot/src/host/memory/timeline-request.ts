import type { Agent } from '@deepseek-ai/dsh-agent';
import { isAgentLoopRequest, type GenerateOptions } from '@deepseek-ai/dsh-llm';
import { isDeepStrictEqual } from 'node:util';

interface Snapshot {
  epoch: number;
  seq: number;
  length: number;
  provider: string;
  model: string;
  last?: { seq: number; id: string; repair: boolean; provider: string; model: string };
}

interface CompletedReport {
  id: string;
  contextSeq: number;
  level: number;
  policy: string;
  children: string[];
  start: number;
  end: number;
  summary: unknown;
}

// DSH 0.3 serializes the input of a rollup as the last JSON line. Compare
// data, not localized instructions. No report text is retained between calls.
function matchesRollup(text: string, reports: CompletedReport[], predecessor?: CompletedReport): boolean {
  try {
    const rows: unknown = JSON.parse(text.slice(text.lastIndexOf('\n') + 1));
    if (!Array.isArray(rows) || !rows.length || rows.length > reports.length) return false;
    const used = new Set(reports.flatMap(r => r.children));
    const available = reports.filter(r => !used.has(r.id)).sort((a, b) => a.end - b.end);
    const projection = (r: CompletedReport) => ({
      start: new Date(r.start).toISOString(), end: new Date(r.end).toISOString(), summary: r.summary,
    });
    const first = predecessor ?? available.find(r => isDeepStrictEqual(projection(r), rows[0]));
    if (!first || used.has(first.id)) return false;
    const children = available.filter(r => r.level === first.level && r.policy === first.policy);
    return isDeepStrictEqual(rows, children.map(projection));
  } catch { return false; }
}

interface ReportRequest {
  version: number;
  id: string;
  sessionId: string;
  prefixLength: number;
  contextSeq: number;
  request: unknown;
}

export function timelineRequest(options: GenerateOptions): boolean {
  // Timeline was added after the minimum supported version of dsh-llm.
  return (options.purpose as string | undefined) === 'timeline-report';
}

/** Timeline records the suffix, not a second copy of the private conversation.
 * Keep only the coordinates of an admitted loop call. A log entry on its own
 * (including one replayed after a restart) does not confer model access. */
export class TimelineRequests {
  private readonly snapshots = new WeakMap<Agent, { current: Snapshot; previous?: Snapshot; active?: Snapshot }>();

  admitted(agent: Agent, call: GenerateOptions, epoch: number, seq: number): void {
    if (call.purpose !== undefined || !isAgentLoopRequest(call) || call.sessionId !== agent.session.id) return;
    // A rollup can start at turn/start, before the new step takes its read
    // lease. Preserve only its immediately preceding coordinates, never text.
    const prior = this.snapshots.get(agent);
    const previous = prior?.current;
    const current = { epoch, seq, length: call.messages.length, provider: call.provider, model: call.model };
    this.snapshots.set(agent, previous?.epoch === epoch ? { current, previous, active: prior?.active } : { current });
  }

  matches(agent: Agent, call: GenerateOptions, epoch: number, consume: boolean): boolean {
    const state = this.snapshots.get(agent);
    if (!state || state.current.epoch !== epoch || !timelineRequest(call) || isAgentLoopRequest(call) ||
        call.sessionId !== agent.session.id ||
        !call.signal || call.signal.aborted || call.tools !== undefined || call.toolHistory !== undefined) return false;

    const events = agent.session.snapshotEvents();
    const event = events.findLast(e => String(e.type) === 'plugin:timeline/request');
    if (!event || event.seq < agent.session.firstLiveSeq) return false;
    const record = event.data as unknown as ReportRequest;
    if (!record || record.version !== 1 || record.sessionId !== call.sessionId ||
        !/^report-[0-9a-f]{16}$/.test(record.id) || record.contextSeq >= event.seq ||
        event.seq <= (state.active?.last?.seq ?? -1)) return false;
    const anchor = [state.current, state.previous, state.active].find(x => x?.seq === record.contextSeq);
    if (!anchor || anchor.seq < agent.session.firstLiveSeq) return false;
    const { prefixLength, id } = record;
    const repair = anchor.last?.id === id;
    // One native check can spend many foreground steps awaiting a model.
    // Only an in-flight check can keep using an older snapshot after that.
    const late = anchor !== state.current && event.seq >= state.current.seq;
    if (late && (anchor !== state.active || prefixLength !== 0)) return false;
    const expected = repair ? anchor.last : anchor;
    if (call.provider !== expected?.provider || call.model !== expected.model) {
      if (repair || prefixLength !== 0) return false;
      // For rollups only, the host may select the current model again.
      const route = (agent as Agent & { model?: { current?(): { provider: string; model: string } | undefined } }).model?.current?.();
      if (!route || route.provider !== call.provider || route.model !== call.model) return false;
    }
    const { signal: _signal, messages, ...route } = call;
    const question = messages.at(-1);
    if (messages.length !== prefixLength + 1 || question?.role !== 'user' || question.content.length !== 1 ||
        question.content[0]?.type !== 'text' || !question.content[0].text ||
        !isDeepStrictEqual(record.request, { ...route, messages: [question] })) return false;

    // A prior report can be included in the prompt even when the current
    // surface is clean. Never reintroduce a summary from an erased history.
    let erased = -1;
    const reports: CompletedReport[] = [];
    let predecessor: CompletedReport | undefined;
    for (const e of events) {
      if (e.type === 'user/message' && e.data.source.kind === 'dsh-bot-memory-forget') erased = e.seq;
      if (e.seq > anchor.seq && e.surfaceOp && e.surfaceOp !== 'append') return false;
      const data = e.data as { id?: string; sessionId?: string; report?: CompletedReport };
      if (String(e.type) === 'plugin:timeline/failure' && data?.id === id) return false;
      if (String(e.type) === 'plugin:timeline/report') {
        if (!data?.report || data.report.id === id || data.sessionId !== call.sessionId) return false;
        reports.push(data.report);
        if (anchor.last?.id === data.report.id && anchor.last.seq < e.seq && e.seq < event.seq)
          predecessor = data.report;
      }
    }
    if (erased >= 0 && reports.some(r => !(r.contextSeq > erased))) return false;
    if (prefixLength > 0) {
      if (repair || call.system !== undefined || prefixLength !== anchor.length ||
          !isDeepStrictEqual(messages.slice(0, prefixLength), agent.session.deriveMessages().slice(0, prefixLength))) return false;
    } else {
      // Rollups summarize persisted reports. A format repair is the one
      // subsequent request with the same report ID and no history prefix.
      if (!call.system || (repair ? anchor.last?.repair :
        (late && !predecessor) || !matchesRollup(question.content[0].text, reports, late ? predecessor : undefined))) return false;
    }
    if (consume) {
      anchor.last = { seq: event.seq, id, repair, provider: call.provider, model: call.model };
      state.active = anchor;
    }
    return true;
  }
}
