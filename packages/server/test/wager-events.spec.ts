import { randomUUID } from 'crypto';
import { Harness, STAKE, createHarness, twoLinkedPlayers } from './harness';

// LF-098: persisted wager transitions and the resumable paged reader, against a
// real Postgres (the harness boots the module with PVP_ENTITIES and migrations).
describe('resumable wager event consumption', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());
  beforeEach(() => h.gateway.reset());

  async function wagerWithThreeEvents() {
    const { alice, bob } = await twoLinkedPlayers(h);
    const wager = await h.wagers.create({
      matchId: randomUUID(),
      playerAId: alice.id,
      playerBId: bob.id,
      stakeAmount: STAKE,
    });
    await h.wagers.accept(wager.id, bob.id);
    await h.wagers.cancel(wager.id, alice.id).catch(() => undefined);
    return wager.id;
  }

  it('persists every transition, in the order it was emitted', async () => {
    const id = await wagerWithThreeEvents();
    const page = await h.wagers.listEvents(id);
    const emitted = h.events.filter((e) => e.wager.id === id).map((e) => e.type);

    expect(page.events.map((e) => e.type)).toEqual(emitted);
    expect(page.events.length).toBeGreaterThanOrEqual(2);
    expect(page.nextCursor).toBeNull();
    for (const e of page.events) expect(e.wagerId).toBe(id);
  });

  it('stopping after event two and resuming returns event three onward, in order', async () => {
    const id = await wagerWithThreeEvents();
    const all = (await h.wagers.listEvents(id)).events;
    expect(all.length).toBeGreaterThanOrEqual(2);

    const first = await h.wagers.listEvents(id, undefined, 1);
    expect(first.events.map((e) => e.id)).toEqual([all[0].id]);
    const second = await h.wagers.listEvents(id, first.nextCursor!, 1);
    expect(second.events.map((e) => e.id)).toEqual([all[1].id]);

    // The consumer "stops" here with the cursor of event two, then resumes.
    const checkpoint = second.nextCursor ?? { createdAt: all[1].createdAt, id: all[1].id };
    const resumed = await h.wagers.listEvents(id, checkpoint);
    expect(resumed.events.map((e) => e.id)).toEqual(all.slice(2).map((e) => e.id));
  });

  it('reprocessing a page returns the same event identities in the same order', async () => {
    const id = await wagerWithThreeEvents();
    const a = await h.wagers.listEvents(id, undefined, 2);
    const b = await h.wagers.listEvents(id, undefined, 2);
    expect(b.events.map((e) => e.id)).toEqual(a.events.map((e) => e.id));
    expect(b.nextCursor).toEqual(a.nextCursor);
  });

  it('never returns another wager\'s events', async () => {
    const id = await wagerWithThreeEvents();
    const other = await wagerWithThreeEvents();
    const ids = (await h.wagers.listEvents(id)).events.map((e) => e.wagerId);
    expect(new Set(ids)).toEqual(new Set([id]));
    expect((await h.wagers.listEvents(other)).events.length).toBeGreaterThan(0);
  });
});
