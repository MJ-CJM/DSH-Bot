import type { GroupDelivery, GroupRecord, GroupTurn } from '../../shared/groups.js';
import { OperationError } from '../common/operations.js';
import { terminal } from './model.js';
import type { GroupState } from './state.js';

export const compareTurns = (a: GroupTurn, b: GroupTurn) => a.createdAt - b.createdAt || a.id.localeCompare(b.id);

// All group lookup indexes use the same replacement/deletion semantics.
export class RecordIndex {
  private readonly byOwner = new Map<string, Set<string>>();
  private readonly ownerById = new Map<string, string>();

  update(id: string, owner?: string) {
    const previous = this.ownerById.get(id);
    if (previous === owner) return;
    if (previous !== undefined) {
      const ids = this.byOwner.get(previous);
      ids?.delete(id);
      if (!ids?.size) this.byOwner.delete(previous);
      this.ownerById.delete(id);
    }
    if (owner === undefined) return;
    const ids = this.byOwner.get(owner) ?? new Set<string>();
    ids.add(id);
    this.byOwner.set(owner, ids);
    this.ownerById.set(id, owner);
  }

  ids(owner: string): Iterable<string> {
    return this.byOwner.get(owner) ?? [];
  }

  clear() {
    this.byOwner.clear();
    this.ownerById.clear();
  }
}

export interface HistoryTurns {
  get(id: string): GroupTurn | undefined;
  input(messageId: string): GroupTurn | undefined;
  /** Superset of running, paused, pending export and historical review work. */
  candidates: GroupTurn[];
}

/** Rebuild on domain open. Only IDs are indexed. Message text, readers, approval
 * state, and the projection of a delivery always come from the current request. */
export class GroupHistoryIndex {
  private closed = false;
  private readonly byInput = new RecordIndex();
  private readonly active = new Set<string>();
  private readonly reviews = new Map<string, string>();

  turn(id: string, turn?: GroupTurn) {
    this.byInput.update(id, turn?.inputMessageId);
    if (turn && (!terminal(turn) || turn.state === 'paused')) this.active.add(id);
    else this.active.delete(id);
  }

  delivery(id: string, delivery?: GroupDelivery) {
    // Keep both current and pre-approval legacy candidates. The live review
    // predicate still checks group generation, publication, closure and flow.
    if (delivery && (delivery.reasonCode === 'export-approval-required' ||
        (delivery.state === 'unknown' && delivery.reasonCode === 'native-failure'))) {
      this.reviews.set(id, delivery.turnId);
    } else this.reviews.delete(id);
  }

  read(state: GroupState, group: GroupRecord): HistoryTurns {
    if (this.closed) throw new OperationError('unavailable');
    const turns = state.table('turns');
    const get = (id: string) => {
      const turn = turns.get(id);
      return turn?.id === id && turn.group.groupId === group.id && turn.group.groupCreatedAt === group.createdAt ? turn : undefined;
    };
    const candidates = new Set(this.active);
    for (const id of this.reviews.values()) candidates.add(id);
    return {
      get,
      input: messageId => {
        let last: GroupTurn | undefined;
        // The complete view uses the last matching input in durable turn order.
        for (const id of this.byInput.ids(messageId)) {
          const turn = get(id);
          if (turn?.inputMessageId === messageId && (!last || compareTurns(last, turn) < 0)) last = turn;
        }
        return last;
      },
      candidates: Array.from(candidates, get).filter(t => t !== undefined).sort(compareTurns),
    };
  }

  clear() {
    this.closed = true;
    this.byInput.clear();
    this.active.clear();
    this.reviews.clear();
  }
}

/** A supplied turn list is a fixed snapshot (including legacy full views).
 * Never substitute a different set of records half-way through projection. */
export function historyTurns(state: GroupState, group: GroupRecord, snapshot?: GroupTurn[]): HistoryTurns {
  if (!snapshot && state.historyIndex) return state.historyIndex.read(state, group);
  const turns = snapshot ?? state.turns(group);
  const byInput = new Map(turns.map(t => [t.inputMessageId, t]));
  const byId = new Map(turns.map(t => [t.id, t]));
  return { get: id => byId.get(id), input: id => byInput.get(id), candidates: turns };
}
