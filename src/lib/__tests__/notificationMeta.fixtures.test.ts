import type { AppNotification } from '@/types';
import { describeGroup, describeNotification, groupNotifications, notificationPenalty } from '../app/notificationMeta';

function assert(condition: boolean, msg: string) {
  if (!condition) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

let seq = 0;
function n(partial: Partial<AppNotification> & { type: string }): AppNotification {
  seq += 1;
  return {
    id: `n${seq}`,
    recipientId: 'me',
    message: '',
    read: false,
    createdAt: `2026-10-17T19:${String(60 - seq).padStart(2, '0')}:00.000Z`,
    payload: {},
    ...partial,
  };
}

// Sample rows shaped like the server's (title/message/payload as written in SQL).
const SAMPLES: AppNotification[] = [
  n({ type: 'partner_invite', actorUsername: 'ali', actorAvatar: '🦊', title: 'New Partner Invite', message: 'ali sent you an accountability partner invite!', payload: { inviteId: 'i1' } }),
  n({ type: 'partner_invite_accepted', actorUsername: 'ali', title: 'Partner Invite Accepted 🎉', message: 'ali accepted your partner invite!' }),
  n({ type: 'partner_invite_declined', actorUsername: 'ali', title: 'Partner Invite Declined', message: 'ali declined your partner invite.' }),
  n({ type: 'partner_removed', actorUsername: 'ali', title: 'Partner removed', message: 'ali removed you as a partner.' }),
  n({ type: 'challenge_deleted', actorUsername: 'ali', title: 'Challenge deleted', message: 'ali deleted the challenge "Run 5k".' }),
  n({ type: 'partner_nudge', actorUsername: 'ali', title: 'Your partner nudged you', message: "ali is waiting for you to finish today's challenges." }),
  n({ type: 'partner_pledge_done', actorUsername: 'ali', title: 'Partner Completed Challenge Today', message: 'ali completed today\'s target for "Run 5k"! Don\'t break your joint streak!' }),
  n({ type: 'challenge_completed', actorUsername: 'ali', title: 'Shared Challenge Completed! 🎉', message: 'Congratulations! You and ali completed the "Run 5k" challenge!' }),
  n({ type: 'partner_missed_habit', actorId: 'a1', actorUsername: 'ali', title: 'Streak Risk Warning', message: 'Your partner ali missed their habit "Read". Reach out to encourage them!', payload: { habitName: 'Read', period: '2026-10-17' } }),
  n({ type: 'missed_habit', title: 'Habit Missed Penalty', message: 'You missed your habit "Read" for period 2026-10-17. 3 points deducted.', payload: { habitName: 'Read', period: '2026-10-17' } }),
  n({ type: 'missed_habit', title: 'Habit Missed Penalty', message: 'You missed your habit "Walk" for period 2026-10-17. 4 points deducted.', payload: { habitName: 'Walk', period: '2026-10-17' } }),
  n({ type: 'missed_habit', title: 'Habit Missed Penalty', message: 'You missed your habit "Gym" for period 2026-W42. ', payload: { habitName: 'Gym', period: '2026-W42' } }),
  n({ type: 'bad_habit_no_report', title: 'Bad Habit No-Report Penalty', message: 'No status reported for "Doomscrolling" on 2026-10-17. 3 points deducted.', payload: { badHabitName: 'Doomscrolling', date: '2026-10-17' } }),
  n({ type: 'addiction_milestone', title: 'Sobriety Milestone Reached! 🎉', message: 'Congratulations! You unlocked milestone(s): 1 Week Clean for Smoking.', payload: { substance: 'Smoking', milestones: ['1 Week Clean'] } }),
  n({ type: 'daily_reminder', actorUsername: 'Ascend System', actorAvatar: '⚡', title: 'Evening Tracker Check-in 🌙', message: "Don't break your momentum!", payload: { date: '2026-10-17', missing: ['Journal', 'Read'] } }),
  n({ type: 'sunday_planning', title: 'Plan next week', message: 'Set a few goals for next week, and look back at this one.', payload: { weekKey: '2026-W46', planWeekKey: '2026-W47', dedupKey: 'sunday_planning_2026-W46' } }),
  n({ type: 'challenge_created', actorUsername: 'ali', actorAvatar: '🦊', title: 'New challenge', message: 'ali started the challenge "Run 5k" with you.', payload: { challengeId: 'c1' } }),
];

function runFixtures() {
  for (const row of SAMPLES) {
    const view = describeNotification(row);
    const text = `${view.title} ${view.message}`;
    assert(Boolean(view.title) && Boolean(view.message), `${row.type}: has title and message`);
    assert(!/[🎉🌙🏅🏆👑]/u.test(text), `${row.type}: no emoji (${text})`);
    assert(!text.includes('!'), `${row.type}: no exclamation (${text})`);
    assert(!/points deducted|velocity|for period|\d{4}-\d{2}-\d{2}|\d{4}-W\d{2}/.test(text), `${row.type}: no raw server text (${text})`);
    assert(view.link !== null, `${row.type}: opens a page`);
  }

  const byType = (type: string) => describeNotification(SAMPLES.find((s) => s.type === type)!);
  assert(byType('missed_habit').link === 'habits', 'missed habit opens Habits');
  assert(byType('bad_habit_no_report').link === 'bad-habits', 'bad habit opens Bad habits');
  assert(byType('partner_invite').link === 'partner', 'invite opens Partners');
  assert(byType('sunday_planning').link === 'weekly-goals', 'Sunday planning opens Weekly goals');
  assert(byType('sunday_planning').search === '?week=2026-W47', 'Sunday planning opens the week in planWeekKey');
  assert(byType('sunday_planning').title === 'Plan next week', 'Sunday planning title');
  assert(byType('sunday_planning').message === 'Set a few goals for next week, and look back at this one.', 'Sunday planning message');
  assert(byType('sunday_planning').showActor === false, 'Sunday planning shows no sender');
  // A row from before planWeekKey (old server copy, ISO weekKey): the week of the day after it was sent.
  const sundayEvening = new Date(2026, 10, 1, 19, 2).toISOString(); // Sun Nov 1, 19:02 local
  const oldRow = describeNotification(
    n({ type: 'sunday_planning', actorUsername: 'Ascend Executive System', actorAvatar: '🎯', title: 'Sunday Evening Goal Planning', message: "Take 5 minutes to set your top 3 measurable goals and review last week's velocity.", payload: { weekKey: '2026-W44', dedupKey: 'sunday_planning_2026-W44' }, createdAt: sundayEvening })
  );
  assert(oldRow.search === '?week=2026-W45', `old Sunday planning row opens the week after it was sent (${oldRow.search})`);
  assert(oldRow.title === 'Plan next week' && !oldRow.message.includes('velocity'), 'old row shows the new words');
  const unreadable = describeNotification(n({ type: 'sunday_planning', payload: { planWeekKey: '2026-W99' }, createdAt: 'never' }));
  assert(unreadable.link === 'weekly-goals' && unreadable.search === undefined, 'no readable week: opens Weekly goals on this week');
  assert(byType('addiction_milestone').link === 'recovery', 'milestone opens Recovery');
  assert(byType('daily_reminder').link === 'dashboard', 'daily reminder opens Dashboard');
  assert(byType('bad_habit_no_report').message.endsWith('−3 pts'), 'penalty shown in points');
  assert(byType('addiction_milestone').message === '1 week clean from Smoking.', 'milestone copy');
  assert(byType('daily_reminder').showActor === false, 'system notices hide their emoji avatar');
  assert(byType('partner_invite').showActor === true, 'partner notices show the avatar');
  assert(byType('challenge_created').link === 'partner', 'new challenge opens Partners');
  assert(byType('challenge_created').title === 'New challenge' && byType('challenge_created').message === 'ali started “Run 5k” with you.', 'new challenge copy');
  assert(byType('challenge_created').showActor === true, 'new challenge shows the partner avatar');

  assert(notificationPenalty(SAMPLES[9]) === 3, 'penalty parsed');
  assert(notificationPenalty(SAMPLES[11]) === null, 'no penalty when none deducted');

  const unknown = describeNotification(n({ type: 'something_new', title: 'Hello', message: 'World' }));
  assert(unknown.title === 'Hello' && unknown.message === 'World' && unknown.link === null, 'unknown type falls back to stored text');

  const entries = groupNotifications(SAMPLES);
  const groups = entries.filter((e) => e.kind === 'group');
  assert(groups.length === 1, 'one group: two missed habits on the same day');
  const group = groups[0];
  assert(group.kind === 'group' && group.items.length === 2, 'the group holds both rows');
  if (group.kind === 'group') {
    const view = describeGroup(group.items);
    assert(view.title === 'Missed 2 habits', `group title (${view.title})`);
    assert(view.message.endsWith('−7 pts'), `group total (${view.message})`);
  }
  assert(entries.length === SAMPLES.length - 1, 'every other row stays single');
  const groupIndex = entries.findIndex((e) => e.kind === 'group');
  assert(groupIndex === 9, 'group sits where its newest row was');

  // 20261110150000 (GLB-L5): the new server texts (the push words) give the app the same view as
  // the old ones: the challenge name still comes from the straight-quoted part of the message.
  const pairs: Array<[AppNotification, AppNotification]> = [
    [
      n({ type: 'partner_pledge_done', actorUsername: 'ali', title: 'Partner Completed Challenge Today', message: 'ali completed today\'s target for "Run 5k"! Don\'t break your joint streak!' }),
      n({ type: 'partner_pledge_done', actorUsername: 'ali', title: "ali did today's part", message: 'ali finished today\'s target for "Run 5k". Your turn.' }),
    ],
    [
      n({ type: 'challenge_completed', actorUsername: 'ali', title: 'Shared Challenge Completed! 🎉', message: 'Congratulations! You and ali completed the "Run 5k" challenge!' }),
      n({ type: 'challenge_completed', actorUsername: 'ali', title: 'Challenge complete', message: 'You and ali finished "Run 5k".' }),
    ],
    [
      n({ type: 'challenge_created', actorUsername: 'ali', title: 'New challenge', message: 'ali started the challenge "Run 5k" with you.' }),
      n({ type: 'challenge_created', actorUsername: 'ali', title: 'New challenge', message: 'ali started "Run 5k" with you.' }),
    ],
    [
      n({ type: 'daily_reminder', actorUsername: 'Ascend System', title: 'Evening Tracker Check-in 🌙', message: "Don't break your momentum!", payload: { missing: ['journal entry'] } }),
      n({ type: 'daily_reminder', actorUsername: 'Ascend System', title: 'Evening check-in', message: 'Still open today: journal entry.', payload: { missing: ['journal entry'] } }),
    ],
  ];
  for (const [before, after] of pairs) {
    const a = describeNotification(before);
    const b = describeNotification(after);
    assert(a.title === b.title && a.message === b.message, `${before.type}: same app text after the push-text change (${b.message})`);
  }
  assert(describeNotification(pairs[0][1]).message.includes('“Run 5k”'), 'pledge: challenge name read from the new message');

  console.log('\nAll notificationMeta fixture assertions PASSED successfully!');
}

runFixtures();
