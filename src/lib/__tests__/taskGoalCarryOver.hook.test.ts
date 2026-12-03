// Hook test (real useAppState + in-process fake Supabase, see harness/): task goal auto carry-over
// in the store (rules v2, Zakria 2026-12-03 rule 4).
//   T70  not before the server data: while one table read fails at boot (isServerDataApplied false,
//        the device holds last week's task goal and its open task) nothing is carried, in state or
//        on the server
//   T71  once every table is read: last week's task goal is in this week ONCE (deterministic id,
//        task link, source remembered), and the week row on the server carries it
//   T72  another device writes the same carry (same id, newer stamp): the server merges goal by
//        goal and the device pulls it: still ONE goal for the task this week
//   T73  task delete: this week's carried goal and next week's goal of another task become goals
//        updated by hand, keeping title and tick (D2 still true for this and next week)
// Mutation proofs: see knowledge/mode-b-task-goal-rules-v2-2026-12-03.md (each reverted).
import { bootHook, story, until, quiet, rows, eq, assert, pass, server, fake, UID } from './harness/bootHook';
import { trustedNow } from '../time/clock';
import { offsetWeekKey, weekKey } from '../time/dates';

const blobAt = 'Sun 2026-11-01 5:00 AM PKT (UTC+05:00)';

await story('taskGoalCarryOver.hook (unfinished task goals carry themselves, only from the server copy)', async () => {
  const { SYNCED_COLLECTIONS } = await import('../sync/syncedCollections');
  const { taskCarryGoalId } = await import('../items/weeklyGoalCarryOver');
  const col = (table: string) => SYNCED_COLLECTIONS.find((c) => c.table === table)!;
  const cur = weekKey(trustedNow());
  const last = offsetWeekKey(cur, -1);
  const next = offsetWeekKey(cur, 1);
  const longAgo = new Date(trustedNow().getTime() - 20 * 86400_000).toISOString();
  const serverRow = (table: string, item: unknown, at = longAgo) => ({ ...col(table).toRow(item as never), user_id: UID, updated_at: at });

  const task = { id: 'hc-t1', title: 'HookCarryTask', priority: 'medium', completed: false, subtasks: [], createdAt: longAgo, updatedAt: longAgo };
  const goal = {
    id: 'hc-g1', title: 'HookCarryGoal', targetDescription: '', priority: 'high', linkedModule: 'task', linkedItemId: 'hc-t1',
    linkedMetricKey: 'task_progress', targetValue: 1, manualProgress: 0, completed: false, done: false, createdAt: longAgo, updatedAt: longAgo,
  };
  server.blob.set(UID, { state: { username: 'hooktester', lastSeenRelease: 100 }, updated_at: blobAt });
  server.upsert('tasks', [serverRow('tasks', task)], 'seed');
  server.upsert(
    'weekly_goals',
    [serverRow('weekly_goals', { id: 'hc-doc', weekKey: last, goals: [goal], reflections: [], deletedGoalIds: [], createdAt: longAgo })],
    'seed'
  );

  // T70: one table can't be read: the account opens, but not from the full server copy.
  const h = await bootHook({ as: 'signedIn', beforeRender: () => fake.fail('habits', 500, ['GET']) });
  await until(() => h.s().state.currentUser?.id === UID && !h.s().isAuthChecking && !h.s().isSessionLoading, 'T70: the account is on screen');
  await until(() => h.s().state.tasks.some((t: { id: string }) => t.id === 'hc-t1'), 'T70: the task is on the device');
  await until(() => h.s().state.weeklyGoals.some((w: { weekKey: string }) => w.weekKey === last), 'T70: last week is on the device');
  await quiet(2500);
  eq(h.s().isServerDataApplied, false, 'T70 precondition: server data not applied');
  const carriedNow = () =>
    (h.s().state.weeklyGoals.find((w: { weekKey: string }) => w.weekKey === cur)?.goals ?? []).filter(
      (g: { linkedItemId?: string; carriedOverFromGoalId?: string }) => g.linkedItemId === 'hc-t1' || g.carriedOverFromGoalId === 'hc-g1'
    );
  eq(carriedNow().length, 0, 'T70: nothing carried before the server data');
  const curRow = () => rows('weekly_goals').find((r: { id: string }) => r.id === cur);
  eq(((curRow()?.data?.goals ?? []) as unknown[]).length, 0, 'T70: nothing carried on the server');
  pass('T70 no carry before every table is read');

  // T71
  fake.unfail('habits');
  await until(() => h.s().isServerDataApplied, 'T71: server data applied (table re-read)', 20_000);
  await until(() => carriedNow().length > 0, 'T71: carried into this week', 10_000);
  await quiet(1500);
  const carried = carriedNow();
  eq(carried.length, 1, 'T71: exactly one goal follows the task this week');
  const c = carried[0];
  eq(
    [c.id, c.title, c.linkedModule, c.linkedItemId, c.carriedOverFromGoalId, c.carriedOverFromWeekKey, c.completed],
    [taskCarryGoalId('hc-g1', cur), 'HookCarryGoal', 'task', 'hc-t1', 'hc-g1', last, false],
    'T71: the carried task goal'
  );
  const lastGoals = h.s().state.weeklyGoals.find((w: { weekKey: string }) => w.weekKey === last)!.goals;
  eq(lastGoals.find((g: { id: string }) => g.id === 'hc-g1')?.completed, false, 'T71: old week keeps its unticked goal');
  await until(() => ((curRow()?.data?.goals ?? []) as { id: string }[]).some((g) => g.id === c.id), 'T71: the week row carries it', 8000);
  pass('T71 carried once after the server data');

  // T72: the other device's identical carry (newer stamp) meets this one on the server.
  const otherAt = new Date(trustedNow().getTime() + 1000).toISOString();
  const row = curRow()!;
  const otherGoals = ((row.data.goals ?? []) as { id: string }[]).map((g) => (g.id === c.id ? { ...g, title: 'HookCarryGoal', createdAt: otherAt, updatedAt: otherAt } : g));
  server.upsert('weekly_goals', [{ ...row, data: { ...row.data, goals: otherGoals }, updated_at: otherAt }], 'other-device');
  eq(((curRow()!.data.goals ?? []) as { id: string }[]).filter((g) => g.id === c.id).length, 1, 'T72: server: one goal');
  await quiet(3000);
  eq(carriedNow().length, 1, 'T72: device: still one goal for the task');
  pass('T72 two devices converge on one carried goal');

  // T73: delete the task; a next-week goal of another task too.
  h.s().addWeeklyGoalItem(cur, { title: 'HookTickedGoal', priority: 'medium', linkedModule: 'none', targetValue: 1, completed: true });
  const other = h.s().createTask({ title: 'HookNextTask' });
  await until(() => h.s().state.tasks.some((t: { id: string }) => t.id === other.id), 'T73: other task in state');
  h.s().addWeeklyGoalItem(next, { title: 'HookNextGoal', priority: 'low', linkedModule: 'task', linkedItemId: other.id, linkedMetricKey: 'task_progress', targetValue: 1 });
  const goalIn = (key: string, title: string) => h.s().state.weeklyGoals.find((w: { weekKey: string }) => w.weekKey === key)?.goals.find((g: { title: string }) => g.title === title);
  await until(() => goalIn(next, 'HookNextGoal'), 'T73: next week goal added');
  h.s().toggleTaskCompleted('hc-t1');
  await until(() => goalIn(cur, 'HookCarryGoal')?.completed === true, 'T73: finishing the task ticks the carried goal');
  h.s().deleteTask('hc-t1');
  h.s().deleteTask(other.id);
  await until(() => !h.s().state.tasks.some((t: { id: string }) => t.id === 'hc-t1' || t.id === other.id), 'T73: tasks deleted');
  const kept = goalIn(cur, 'HookCarryGoal')!;
  eq([kept.linkedModule, kept.completed, kept.title], ['none', true, 'HookCarryGoal'], 'T73: this week: manual, tick and title kept');
  const keptNext = goalIn(next, 'HookNextGoal')!;
  eq([keptNext.linkedModule, keptNext.completed, keptNext.title], ['none', false, 'HookNextGoal'], 'T73: next week: manual, title kept');
  assert(!goalIn(next, 'HookCarryGoal'), 'T73: nothing new carried');
  pass('T73 task delete unlinks (this week and next), keeps title and tick');
});
