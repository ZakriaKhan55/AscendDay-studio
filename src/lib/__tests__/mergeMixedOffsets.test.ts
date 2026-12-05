// The merger orders habit ticks, habit copies and books by time, not by text: '…T10:00+05:00'
// (05:00 UTC) is OLDER than '…T06:00Z', though it sorts after it as text (L10, 2026-12-05).
import { DEFAULT_STATE, type AppState, type Habit, type UserBook } from '@/types';
import { mergeAppState } from '../store/stateMerger';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

const OLDER = '2026-11-02T10:00:00+05:00';
const NEWER = '2026-11-02T06:00:00Z';

function habit(overrides: Partial<Habit>): Habit {
  return {
    id: 'h1',
    name: 'Walk',
    frequency: 'daily',
    points: 1,
    isPreset: false,
    createdAt: '2026-11-01T00:00:00Z',
    createdAtPeriod: '2026-11-01',
    completions: {},
    ...overrides,
  } as Habit;
}

function book(overrides: Partial<UserBook>): UserBook {
  return { id: 'b1', title: 'Atomic Habits', author: 'James Clear', status: 'reading', addedAt: '2026-11-01T00:00:00Z', ...overrides } as UserBook;
}

const merge = (base: Partial<AppState>, inc: Partial<AppState>) =>
  mergeAppState({ ...DEFAULT_STATE, ...base } as AppState, { ...DEFAULT_STATE, ...inc } as AppState);

// 1. A tick: the newer (untick) wins in both directions.
{
  const older = habit({ completions: { '2026-11-02': { done: true, updatedAt: OLDER } } });
  const newer = habit({ completions: { '2026-11-02': { done: false, updatedAt: NEWER } } });
  assert(merge({ habits: [older] }, { habits: [newer] }).habits[0].completions['2026-11-02'].done === false, 'tick: incoming newer wins');
  assert(merge({ habits: [newer] }, { habits: [older] }).habits[0].completions['2026-11-02'].done === false, 'tick: base newer kept');
}

// 2. The habit copy itself (its name).
{
  const older = habit({ name: 'Walk', updatedAt: OLDER });
  const newer = habit({ name: 'Evening walk', updatedAt: NEWER });
  assert(merge({ habits: [older] }, { habits: [newer] }).habits[0].name === 'Evening walk', 'habit: incoming newer wins');
  assert(merge({ habits: [newer] }, { habits: [older] }).habits[0].name === 'Evening walk', 'habit: base newer kept');
}

// 3. A book's progress.
{
  const older = book({ currentAmount: 10, updatedAt: OLDER });
  const newer = book({ currentAmount: 40, updatedAt: NEWER });
  assert(merge({ libraryBooks: [older] }, { libraryBooks: [newer] }).libraryBooks[0].currentAmount === 40, 'book: incoming newer wins');
  assert(merge({ libraryBooks: [newer] }, { libraryBooks: [older] }).libraryBooks[0].currentAmount === 40, 'book: base newer kept');
}

console.log('mergeMixedOffsets: all passed');
