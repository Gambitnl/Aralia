import { pickOverheardGossip, frameOverheardGossip, type TownNewsItem } from '../townNews';
import type { TownSimState, LifeEvent } from '../types';

function ev(p: Partial<LifeEvent> & { id: number; kind: LifeEvent['kind']; day: number }): LifeEvent {
  return { subjectId: 0, relatedIds: [], summary: `event ${p.id}`, ...p };
}

function townWith(events: LifeEvent[]): TownSimState {
  return {
    burgId: 1,
    villagers: {},
    chronicle: { burgId: 1, events, nextEventId: events.length + 1 },
    lastSimDay: events.reduce((m, e) => Math.max(m, e.day), 0),
    nextVillagerId: 1,
  };
}

// Kinds that must NEVER surface as public gossip (they belong to crier/boards).
const NON_GOSSIP_KINDS: LifeEvent['kind'][] = ['disaster', 'role_succession', 'marriage', 'economy'];

describe('pickOverheardGossip', () => {
  const currentDay = 1010;

  it('returns the most recent gossip-tier item, never a headline/notice-tier event', () => {
    const town = townWith([
      // headline-tier
      ev({ id: 1, kind: 'disaster', day: 1009, summary: 'A fire swept the town.' }),
      ev({ id: 2, kind: 'role_succession', day: 1010, summary: 'Mara succeeded as lord.' }),
      // notice-tier
      ev({ id: 3, kind: 'marriage', day: 1008, summary: 'A married B.' }),
      ev({ id: 4, kind: 'economy', day: 1007, summary: 'The market boomed.' }),
      // gossip-tier
      ev({ id: 5, kind: 'birth', day: 1005, summary: 'C was born.' }),
      ev({ id: 6, kind: 'festival', day: 1006, summary: 'Harvest festival.' }),
      ev({ id: 7, kind: 'came_of_age', day: 1004, summary: 'D came of age.' }),
      ev({ id: 8, kind: 'courtship', day: 1003, summary: 'E is courting F.' }),
      ev({ id: 9, kind: 'death', day: 1002, summary: 'G passed away.' }),
    ]);

    const first = pickOverheardGossip(town, currentDay);
    expect(first).not.toBeNull();
    expect(first!.kind).toBe('festival'); // most recent gossip-tier item (day 1006)
    expect(NON_GOSSIP_KINDS).not.toContain(first!.kind);
  });

  it('only ever returns gossip-tier kinds across repeated picks', () => {
    const town = townWith([
      ev({ id: 1, kind: 'disaster', day: 1009, summary: 'A fire swept the town.' }),
      ev({ id: 2, kind: 'role_succession', day: 1010, summary: 'Mara succeeded as lord.' }),
      ev({ id: 3, kind: 'marriage', day: 1008, summary: 'A married B.' }),
      ev({ id: 4, kind: 'economy', day: 1007, summary: 'The market boomed.' }),
      ev({ id: 5, kind: 'birth', day: 1005, summary: 'C was born.' }),
      ev({ id: 6, kind: 'festival', day: 1006, summary: 'Harvest festival.' }),
    ]);

    const heard = new Set<number>();
    for (let i = 0; i < 2; i++) {
      const item = pickOverheardGossip(town, currentDay, heard);
      expect(item).not.toBeNull();
      expect(NON_GOSSIP_KINDS).not.toContain(item!.kind);
      heard.add(item!.id);
    }
  });

  it('skips recently-heard items instead of alternating them', () => {
    const town = townWith([
      ev({ id: 5, kind: 'birth', day: 1005, summary: 'C was born.' }),
      ev({ id: 6, kind: 'festival', day: 1006, summary: 'Harvest festival.' }),
    ]);

    const first = pickOverheardGossip(town, currentDay, new Set());
    expect(first).not.toBeNull();
    expect(first!.id).toBe(6); // most recent gossip item

    const second = pickOverheardGossip(town, currentDay, new Set([6]));
    expect(second).not.toBeNull();
    expect(second!.id).toBe(5);
  });

  it('goes silent (null) when every gossip item was recently heard — no endless repeats', () => {
    const town = townWith([
      ev({ id: 5, kind: 'birth', day: 1005, summary: 'C was born.' }),
      ev({ id: 8, kind: 'came_of_age', day: 1008, summary: 'D came of age.' }),
    ]);
    expect(pickOverheardGossip(town, currentDay, new Set([5, 8]))).toBeNull();
  });

  it('reopens the pool once the cooldown set no longer contains an id', () => {
    const town = townWith([
      ev({ id: 8, kind: 'birth', day: 1008, summary: 'C was born.' }),
    ]);
    expect(pickOverheardGossip(town, currentDay, new Set([8]))).toBeNull();
    const again = pickOverheardGossip(town, currentDay, new Set());
    expect(again).not.toBeNull();
    expect(again!.id).toBe(8);
  });

  it('returns null when the town has no gossip-tier events', () => {
    const town = townWith([
      ev({ id: 1, kind: 'disaster', day: 1009, summary: 'A fire swept the town.' }),
      ev({ id: 2, kind: 'role_succession', day: 1010, summary: 'Mara succeeded as lord.' }),
      ev({ id: 3, kind: 'marriage', day: 1008, summary: 'A married B.' }),
      ev({ id: 4, kind: 'economy', day: 1007, summary: 'The market boomed.' }),
    ]);
    expect(pickOverheardGossip(town, currentDay)).toBeNull();
  });

  it('prefers another gossip kind over avoidKinds before falling back to the remaining pool', () => {
    const town = townWith([
      ev({ id: 10, kind: 'came_of_age', day: 1010, summary: 'A came of age.' }),
      ev({ id: 11, kind: 'came_of_age', day: 1009, summary: 'B came of age.' }),
      ev({ id: 12, kind: 'festival', day: 1008, summary: 'Spring market.' }),
    ]);

    const first = pickOverheardGossip(town, currentDay, new Set([10]), new Set(['came_of_age']));
    expect(first?.id).toBe(12);

    const fallback = pickOverheardGossip(town, currentDay, new Set([10, 12]), new Set(['came_of_age']));
    expect(fallback?.id).toBe(11);
  });
});

describe('frameOverheardGossip', () => {
  const item = (id: number): TownNewsItem => ({ id, day: 1, kind: 'birth', prominence: 'gossip', text: 'Ada was born.' });

  it('always includes the news text and is deterministic per id', () => {
    const a = frameOverheardGossip(item(3));
    expect(a).toContain('Ada was born.');
    expect(frameOverheardGossip(item(3))).toBe(a); // deterministic
  });

  it('varies the framing across different ids', () => {
    const framings = new Set([0, 1, 2, 3, 4].map((id) => frameOverheardGossip(item(id))));
    expect(framings.size).toBeGreaterThan(1);
  });

  it.each([0, 1, 2, 3, 4])('dates voice %s while preserving the existing undated API', (id) => {
    expect(frameOverheardGossip(item(id), '56 days ago')).toContain('(56 days ago): "Ada was born."');
    expect(frameOverheardGossip(item(id))).not.toContain('days ago');
  });
});
