// Hook test (in-process fake Supabase, see src/lib/__tests__/harness/): a table larger than one page
// is read page by page after the last id (keyset), so a row hard-deleted on an earlier page between
// two page reads (the purge job) does not push a live row past the next page unread. Audit
// knowledge/full-audit-2026-12-05/lib-core.md L7 (a stale full pull then removed that row locally).
//   PK1 1005 habits; the boot pull's second page waits while the first 10 rows are hard-deleted:
//       every habit after the first page still arrives. (The fake returns rows in insertion order,
//       seeded by id, so it pages like the real ORDER BY id.)
/* eslint-disable @typescript-eslint/no-explicit-any */
import { bootHook, story, until, assert, pass, fake, server, habit, seedServerHabits, UID } from '../../__tests__/harness/bootHook';

await story('pullKeyset.hook (paged pull with rows purged between pages)', async () => {
  const id = (n: number) => `h${String(n).padStart(4, '0')}`;
  seedServerHabits(...Array.from({ length: 1005 }, (_, n) => habit(id(n), `Habit ${n}`)));
  // The rows after the first page are the oldest on the server, so the delta pull after boot (from
  // the newest stamp read) never brings them in: only the full read's second page can.
  const early = ['2026', '01', '01'].join('-') + 'T00:00:00.000Z';
  for (let n = 1000; n < 1005; n++) (server as any).t('habits').get(`${UID}:${id(n)}`).server_updated_at = early;
  let held: ReturnType<typeof fake.hold> | null = null;
  const h = await bootHook({
    as: 'signedIn',
    beforeRender: () => {
      // The second page of the full habits read (the first page carries no offset or id bound).
      held = fake.hold((r) => r.method === 'GET' && r.table === 'habits' && /offset=[1-9]|id=gt\./.test(r.search));
    },
  });
  await until(() => (held?.hits ?? 0) > 0, 'second page of habits is reading');
  for (let n = 0; n < 10; n++) (server as any).t('habits').delete(`${UID}:${id(n)}`); // purged meanwhile
  held!.release();
  await until(h.loaded, 'account loaded', 20_000);
  const ids = new Set(h.s().state.habits.map((x: any) => x.id));
  const missing = Array.from({ length: 5 }, (_, n) => id(1000 + n)).filter((x) => !ids.has(x));
  assert(missing.length === 0, `PK1: the rows after the first page arrived (missing: ${missing.join(',')})`);
  pass('PK1 keyset paging reads every live row when earlier rows are purged between pages');
}, 90_000);
