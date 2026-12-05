import { useState, useMemo } from 'react';
import { applyListOrder, byCreatedAsc, LIST_ORDER_KEYS, reorderInSlots, savedOrderIds } from '@/lib/items/listOrder';
import { LazyReorderList, ReorderButton } from '@/components/ui/Reorder';
import { Clock, Flame, Pencil, Plus, Target, Trash2, X } from 'lucide-react';
import { AppStore, CLEAR_SKILL_LOGS_MAX } from '@/lib/store/store';
import { ledgerPointsByDay } from '@/lib/points/ledgerDayPoints';
import { isRetiredAppSkillAward } from '@/lib/points/skillAwards';
import { ptsText } from '@/lib/leagues/leagues';
import { useLocalDayKey } from '@/lib/time/useLocalDayKey';
import { LATE_POINTS_TEXT, useTimezoneWait } from '@/lib/time/useTimezoneWait';
import { PREVIEW_EARN_LABEL, PREVIEW_MAX_LABEL, previewCapReachedText } from '@/lib/points/practicePreviews';
import { ConfirmDeleteModal } from '@/components/ui/ConfirmDeleteModal';
import { useToast } from '@/components/ui/Toast';
import { useAsyncAction } from '@/lib/actions/useAsyncAction';
import { Skill, SkillDrill, SkillLevel, SkillSessionLog, WeeklyGoalItem } from '@/types';
import { trustedNow } from '@/lib/time/clock';
import { todayKey, formatDateLong, startOfWeek, calculateStreak, weekKey, formatWeekdayDate, formatWeekdayShort, parseDate, uid } from '@/lib/time/dates';
import { SKILLS_POINTS, calculateSkillPoints } from '@/lib/points/pointsConfig';
import { CapMeterConnected } from '@/components/ui/CapMeterConnected';
import { HowItWorksButton, HowItWorksDialog, useHowItWorks } from '@/components/ui/HowItWorks';
import { skillsGuide } from '@/components/howItWorks/skills';
import { PageHero } from '@/components/ui/PageHero';
import { Dialog, EmptyState, FieldRow, Form, Input, NumberField, PageColumns, ProgressBar, Select, Textarea, useFormController } from '@/components/ui/primitives';
import { TAP_TARGET, TAP_TARGET_Y, cx } from '@/components/ui/primitives/shared';
import { BarChart } from '@/components/ui/charts';
import { AscendLoadingIndicator } from '@/components/ui/AscendLoadingIndicator';
import { CountUp, Reveal } from '@/components/ui/Motion';
import { lastDayKeys, sumPerDay } from '@/lib/time/weeklyActivity';
import { useUnsavedChanges } from '@/lib/ui/unsavedChanges';
import { nameTaken } from '@/lib/items/uniqueNames';
import { skillNameProblem } from '@/lib/items/itemEdits';
import { SKILL_LEVELS } from '@/lib/content/skillLevels';
import {
  DRILL_COUNT_MAX,
  DRILL_NAME_MAX_LENGTH,
  DRILL_UNIT_DEFAULT,
  DRILL_UNIT_MAX_LENGTH,
  DRILLS_PER_SKILL_MAX,
  drillCountInLogs,
  drillMetricKey,
  drillNameProblem,
  drillTotal,
  findDrill,
  formatDrillCount,
  isDrillGoal,
  liveDrills,
  prepareLogDrills,
} from '@/lib/content/skillDrills';
import { GoalFormDialog, type GoalPayload } from '@/components/weekly/GoalFormDialog';
import { toUserMessage } from '@/lib/app/userMessage';
import type { View } from '@/lib/app/views';
import { durationText } from '@/lib/time/duration';

const DAYS_PAGE = 7;
const QUICK_MINUTES = [45, 60, 120, 180];
/** Log practice's minutes limit. A focus session can make a longer log (up to 600 min); editing its note still saves. */
const SKILL_LOG_MAX_MINUTES = 300;
const quickLabel = (m: number) => (m >= 120 && m % 60 === 0 ? `${m / 60} hrs` : `${m} min`);

const LEVEL_BADGE: Record<SkillLevel, string> = {
  beginner: 'badge-emerald',
  intermediate: 'badge-blue',
  advanced: 'badge-purple',
  expert: 'badge-amber',
};

const minutesOf = (l: SkillSessionLog): number =>
  typeof l.durationMinutes === 'number' && Number.isFinite(l.durationMinutes) ? l.durationMinutes : 0;

/** A drill row's icon buttons sit side by side, so their tap areas grow in height only. */
const DRILL_ICON_BUTTON = cx(
  'inline-flex h-8 w-8 [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-overlay-subtle',
  TAP_TARGET_Y
);

/** The Log practice drill picker's value for a drill this save creates. */
const NEW_DRILL = 'new';
/** The Log practice drill picker's value for "no count on this log". */
const NO_DRILL = '';
/** Most drill rows one log form shows. */
const DRILL_ROWS_MAX = 10;

/**
 * One drill row of the Log practice form: an existing drill, or a new one (drillId NEW_DRILL) with
 * its name and unit. A row left empty is not logged.
 */
type CountRow = { key: string; drillId: string; name: string; unit: string; count: string };

const newRow = (drillId: string): CountRow => ({ key: uid(), drillId, name: '', unit: DRILL_UNIT_DEFAULT, count: '' });

/** The row a log of this skill starts with: "None" when it has drills, else an empty new drill (both log nothing). */
const startRows = (skill: Skill | undefined): CountRow[] => [newRow(liveDrills(skill).length > 0 ? NO_DRILL : NEW_DRILL)];

/** "Scales 50 reps · Chords 20 reps": a log's drill counts (a drill this device doesn't know is left out). */
const countsText = (log: SkillSessionLog, skill: Skill | undefined): string =>
  (Array.isArray(log.counts) ? log.counts : [])
    .map((c) => {
      const drill = c ? findDrill(skill, c.drillId) : undefined;
      return drill && c.count > 0 ? `${drill.name} ${formatDrillCount(c.count, drill.unit)}` : '';
    })
    .filter(Boolean)
    .join(' · ');

function levelOf(minutes: number) {
  const hours = minutes / 60;
  const index = SKILL_LEVELS.findIndex((l) => l.below === null || hours < l.below);
  const current = SKILL_LEVELS[index];
  const from = index > 0 ? (SKILL_LEVELS[index - 1].below as number) : 0;
  const progress = current.below === null ? 100 : Math.min(100, ((hours - from) / (current.below - from)) * 100);
  const text =
    current.below === null ? `${hours.toFixed(1)} hrs, top level` : `${hours.toFixed(1)}/${current.below} hrs to ${current.next}`;
  return { level: current.level, progress, text };
}

export function SkillTracker({ store, onNavigate }: { store: AppStore; onNavigate: (view: View) => void }) {
  const guide = useHowItWorks();
  const { showSuccessToast } = useToast();
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [logModalOpen, setLogModalOpen] = useState(false);
  const [deleteModalSkill, setDeleteModalSkill] = useState<Skill | null>(null);
  const [deleteModalLog, setDeleteModalLog] = useState<SkillSessionLog | null>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [daysShown, setDaysShown] = useState(DAYS_PAGE);

  // Form states
  const [skillName, setSkillName] = useState('');
  const [category, setCategory] = useState('');
  /** The skill the Add skill dialog renames (null: a new skill). */
  const [editSkill, setEditSkill] = useState<Skill | null>(null);
  const [logSkillId, setLogSkillId] = useState('');
  const [duration, setDuration] = useState(QUICK_MINUTES[0]);
  const [note, setNote] = useState('');
  const [countRows, setCountRows] = useState<CountRow[]>([]);
  /** The log the Log practice dialog edits (null: a new log). */
  const [editLog, setEditLog] = useState<SkillSessionLog | null>(null);
  const addForm = useUnsavedChanges(addModalOpen && editSkill ? `edit-${editSkill.id}` : addModalOpen, [skillName, category]);
  const logForm = useUnsavedChanges(logModalOpen && editLog ? `edit-${editLog.id}` : logModalOpen, [logSkillId, duration, note, JSON.stringify(countRows)] as const, {
    key: 'skill-log',
    restore: ([s, d, n, rows]) => {
      setLogSkillId(s);
      setDuration(d);
      setNote(n);
      setCountRows(JSON.parse(rows) as CountRow[]);
    },
  });
  const addIssues = useFormController();
  const logIssues = useFormController();

  // Edit drill dialog (drills are added while logging practice).
  const [drillDialog, setDrillDialog] = useState<{ skillId: string; drill: SkillDrill } | null>(null);
  const [drillName, setDrillName] = useState('');
  const [drillUnit, setDrillUnit] = useState(DRILL_UNIT_DEFAULT);
  const drillForm = useUnsavedChanges(Boolean(drillDialog), [drillName, drillUnit]);
  const drillIssues = useFormController();
  const [deleteDrillTarget, setDeleteDrillTarget] = useState<{ skill: Skill; drill: SkillDrill } | null>(null);

  // "Make it a weekly goal": the Weekly goals form, opened here for this week.
  const [goalForm, setGoalForm] = useState<{ key: number; editing: WeeklyGoalItem | null; initial?: Partial<GoalPayload> } | null>(null);

  const { isLoading: isLogging, executeFn: executeLog } = useAsyncAction();
  const { isLoading: isDeleting, executeFn: executeDelete } = useAsyncAction();

  // The user's order (Reorder), else oldest first on every device; new skills join the end.
  const skills = useMemo(
    () => applyListOrder(store.state.skills, savedOrderIds(store.state.listOrders, LIST_ORDER_KEYS.skills), byCreatedAsc, 'end'),
    [store.state.skills, store.state.listOrders]
  );
  const [reordering, setReordering] = useState(false);
  // A skill's counts: the user's order for that skill (Reorder on its card, also the Log practice
  // picker's order), else the order they were added; new counts join the end.
  const orderedDrills = (skill: Skill | undefined) => {
    const live = liveDrills(skill);
    if (!skill) return live;
    const added = new Map(live.map((d, i) => [d.id, i]));
    return applyListOrder(live, savedOrderIds(store.state.listOrders, LIST_ORDER_KEYS.drills(skill.id)), (a, b) => added.get(a.id)! - added.get(b.id)!, 'end');
  };
  const [reorderDrillsOf, setReorderDrillsOf] = useState<string | null>(null);
  const skillLogs = store.state.skillLogs;
  // Day points come from the ledger, so deleting or clearing an earlier day's practice never
  // shows that day's points going down (they stay on the server).
  const pointsHistory = store.state.pointsHistory;
  const ledgerDayPoints = useMemo(() => ledgerPointsByDay(pointsHistory, 'skill', isRetiredAppSkillAward), [pointsHistory]);
  const today = useLocalDayKey();

  const categories = useMemo(
    () => ['All', ...Array.from(new Set(skills.map((s) => s.category?.trim()).filter((c): c is string => Boolean(c))))],
    [skills]
  );
  // A picked category that no longer exists (its last skill deleted) or whose chips are hidden
  // (2 or fewer categories) falls back to All, so skills never hide behind a filter you can't see.
  const activeCategory = categories.length > 2 && categories.includes(selectedCategory) ? selectedCategory : 'All';
  const filteredSkills = activeCategory === 'All' ? skills : skills.filter((s) => s.category?.trim() === activeCategory);
  const nameOf = (id: string) => skills.find((s) => s.id === id)?.name || 'Skill';

  // Newest first, then grouped by day.
  const sorted = useMemo(
    () => [...skillLogs].sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || '')),
    [skillLogs]
  );
  const todayLogs = sorted.filter((l) => l.date === today);
  const earlierDays = useMemo(() => {
    const byDay = new Map<string, SkillSessionLog[]>();
    for (const l of sorted) {
      if (l.date === today) continue;
      byDay.set(l.date, [...(byDay.get(l.date) || []), l]);
    }
    return Array.from(byDay.entries());
  }, [sorted, today]);

  // Per-skill totals: logged minutes plus minutes of cleared logs, so hours and level never drop.
  const minutesBySkill = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of skills) map.set(s.id, s.clearedMinutes || 0);
    for (const l of skillLogs) if (map.has(l.skillId)) map.set(l.skillId, map.get(l.skillId)! + minutesOf(l));
    return map;
  }, [skills, skillLogs]);
  const totalMinutes = Array.from(minutesBySkill.values()).reduce((sum, m) => sum + m, 0);

  const practiceDays = lastDayKeys(7);
  const practiceMinutes = sumPerDay(skillLogs, practiceDays, (l) => l.durationMinutes);
  const practiceWeekTotal = practiceMinutes.reduce((sum, m) => sum + m, 0);

  // This week (Mon–Sun).
  const weekStartKey = todayKey(startOfWeek());
  const weekLogs = skillLogs.filter((l) => l.date >= weekStartKey && l.date <= today);
  const weekMinutes = weekLogs.reduce((sum, l) => sum + minutesOf(l), 0);
  const weekActiveDays = new Set(weekLogs.map((l) => l.date)).size;
  // "Clear older logs" keeps the Last 7 days (the chart and its total read the live logs). That
  // window always holds this week's Monday, so this week's goals keep counting too.
  const keepFromKey = practiceDays[0];
  const olderLogCount = skillLogs.filter((l) => l.date < keepFromKey).length;

  // This week's goals (Weekly goals' week: Monday local), for each drill's "Make it a weekly goal".
  const currentWeekKey = weekKey(parseDate(today) ?? undefined);
  const currentWeekGoals = store.state.weeklyGoals.find((w) => w.weekKey === currentWeekKey)?.goals ?? [];
  const drillGoal = (skillId: string, drillId: string) => currentWeekGoals.find((g) => !g.archived && isDrillGoal(g, skillId, drillId));

  const pointsToday = todayLogs.reduce((sum, l) => sum + (l.pointsAwarded || 0), 0);
  // No points preview while a timezone change waits: the server awards 0 today.
  const timezoneWait = useTimezoneWait();
  const remainingCap = Math.max(0, SKILLS_POINTS.dailyCap - pointsToday);
  const { rawPoints: previewRaw, pointsToAward: previewPoints } = calculateSkillPoints(Math.max(0, Number(duration) || 0), remainingCap);

  const linkedSkillGoalsCount = useMemo(() => {
    if (!deleteModalSkill) return 0;
    const currentWeekKey = weekKey(trustedNow());
    return store.state.weeklyGoals
      .filter((doc) => doc.weekKey >= currentWeekKey)
      .reduce((n, doc) => n + doc.goals.filter((g) => g.linkedModule === 'skill' && g.linkedItemId === deleteModalSkill.id).length, 0);
  }, [deleteModalSkill, store.state.weeklyGoals]);

  // Same rule as deleteSkillDrill: this week's and later goals on the drill go.
  const linkedDrillGoalsCount = useMemo(() => {
    if (!deleteDrillTarget) return 0;
    const currentKey = weekKey(trustedNow());
    const { skill, drill } = deleteDrillTarget;
    return store.state.weeklyGoals
      .filter((doc) => doc.weekKey >= currentKey)
      .reduce((n, doc) => n + doc.goals.filter((g) => isDrillGoal(g, skill.id, drill.id)).length, 0);
  }, [deleteDrillTarget, store.state.weeklyGoals]);

  // Every open starts clean.
  const openAddModal = () => {
    setEditSkill(null);
    setSkillName('');
    setCategory('');
    setAddModalOpen(true);
  };
  const openEditSkill = (skill: Skill) => {
    setEditSkill(skill);
    setSkillName(skill.name);
    setCategory(skill.category ?? '');
    setAddModalOpen(true);
  };
  const openLogModal = (skillId?: string) => {
    const id = skillId || (skills.length === 1 ? skills[0].id : '');
    setLogSkillId(id);
    setDuration(QUICK_MINUTES[0]);
    setNote('');
    setCountRows(startRows(skills.find((s) => s.id === id)));
    setEditLog(null);
    setLogModalOpen(true);
  };
  /**
   * Edit a practice log: minutes only on its own day, note and counts any day. The form shows live
   * drills only; counts of drills deleted since stay on the log on save (updateSkillLog).
   */
  const openEditLog = (log: SkillSessionLog) => {
    const skill = skills.find((s) => s.id === log.skillId);
    const rows = (Array.isArray(log.counts) ? log.counts : [])
      .filter((c) => c && c.count > 0 && liveDrills(skill).some((d) => d.id === c.drillId))
      .map((c) => ({ ...newRow(c.drillId), count: String(c.count) }));
    setLogSkillId(log.skillId);
    setDuration(minutesOf(log));
    setNote(log.note || '');
    setCountRows(rows.length > 0 ? rows : startRows(skill));
    setEditLog(log);
    setLogModalOpen(true);
  };
  const minutesLocked = Boolean(editLog && editLog.date !== today);
  const chooseLogSkill = (id: string) => {
    setLogSkillId(id);
    setCountRows(startRows(skills.find((s) => s.id === id)));
  };
  const logSkill = skills.find((s) => s.id === logSkillId);
  const logDrills = orderedDrills(logSkill);
  const setRow = (key: string, patch: Partial<CountRow>) => setCountRows((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  // A new row picks a drill no row uses yet, else starts a new drill (while the skill has room).
  const freeDrill = logDrills.find((d) => !countRows.some((r) => r.drillId === d.id));
  const newRowsCount = countRows.filter((r) => r.drillId === NEW_DRILL).length;
  const canAddRow = countRows.length < DRILL_ROWS_MAX && (Boolean(freeDrill) || logDrills.length + newRowsCount < DRILLS_PER_SKILL_MAX);
  const addRow = () => {
    if (canAddRow) setCountRows((rows) => [...rows, newRow(freeDrill?.id ?? NEW_DRILL)]);
  };

  const openDrillDialog = (skillId: string, drill: SkillDrill) => {
    setDrillName(drill.name);
    setDrillUnit(drill.unit);
    setDrillDialog({ skillId, drill });
  };
  const drillSkill = drillDialog ? skills.find((s) => s.id === drillDialog.skillId) : undefined;

  const handleDrillSubmit = () => {
    if (!drillDialog || !drillSkill) return;
    const problem = drillNameProblem(drillName, drillSkill, drillDialog.drill?.id);
    if (problem) {
      drillIssues.showError(problem, 'drill-name-input');
      return;
    }
    try {
      store.updateSkillDrill(drillSkill.id, drillDialog.drill.id, drillName, drillUnit);
      showSuccessToast('Count saved', drillName.trim());
      setDrillDialog(null);
    } catch (err) {
      drillIssues.showError(toUserMessage(err, "Couldn't save the count. Try again."));
    }
  };

  const openDrillGoal = (skill: Skill, drill: SkillDrill) => {
    const existing = drillGoal(skill.id, drill.id) ?? null;
    setGoalForm((prev) => ({
      key: (prev?.key ?? 0) + 1,
      editing: existing,
      initial: existing
        ? undefined
        : {
            title: `${skill.name}: ${drill.name}`,
            priority: 'medium',
            linkedModule: 'skill',
            linkedItemId: skill.id,
            linkedMetricKey: drillMetricKey(drill.id),
            targetValue: 50,
          },
    }));
  };
  const saveDrillGoal = (payload: GoalPayload) => {
    const editing = goalForm?.editing;
    if (editing) {
      // Deleted meanwhile (another device or tab): the store would skip it silently, so the dialog
      // stays open and says why instead of a false "saved".
      const stillThere = store.state.weeklyGoals.some((w) => w.weekKey === currentWeekKey && w.goals.some((g) => g.id === editing.id));
      if (!stillThere) throw new Error('This goal is no longer there.');
      store.updateWeeklyGoalItem(currentWeekKey, editing.id, payload);
    } else store.addWeeklyGoalItem(currentWeekKey, payload);
    // Ticks it at once when this week's counts already reach the target.
    store.syncLinkedWeeklyGoals();
    showSuccessToast(goalForm?.editing ? 'Goal saved' : 'Weekly goal added', 'It counts this week in Weekly goals.');
  };

  const handleAddSkillSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!skillName.trim()) {
      addIssues.showError('Fill in this field.', 'skill-name-input');
      return;
    }
    if (editSkill) {
      const problem = skillNameProblem(skillName, editSkill, skills);
      if (problem) {
        addIssues.showError(problem, 'skill-name-input');
        return;
      }
      try {
        store.updateSkill(editSkill.id, { name: skillName, category });
        setAddModalOpen(false);
        showSuccessToast('Skill saved', skillName.trim());
      } catch (err) {
        addIssues.showError(toUserMessage(err, "Couldn't save the skill. Try again."));
      }
      return;
    }
    if (nameTaken(skillName, skills)) {
      addIssues.showError('You already have a skill with this name.', 'skill-name-input');
      return;
    }
    store.addSkill(skillName, category);
    setAddModalOpen(false);
    showSuccessToast('Skill added', skillName.trim());
  };

  const handleLogSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!logSkillId) {
      logIssues.showError('Choose an option.', 'skill-log-skill');
      return;
    }
    if (!(duration > 0)) {
      logIssues.showError('Enter 1 or more.', 'skill-duration-input');
      return;
    }
    // Drills are optional: a row left empty is not logged. Minutes stay required. A new drill's
    // name and count save together: the drill joins the skill and its count goes on this log.
    const cleaned = prepareLogDrills(
      countRows.map((r) => ({
        // A "None" row is sent as an empty new row, which logs nothing.
        drillId: r.drillId === NEW_DRILL || r.drillId === NO_DRILL ? null : r.drillId,
        name: r.drillId === NO_DRILL ? '' : r.name,
        unit: r.unit,
        count: r.drillId === NO_DRILL || r.count.trim() === '' ? null : Number(r.count),
      })),
      logSkill ?? {}
    );
    if (cleaned.problem) {
      const row = countRows[cleaned.problem.index];
      logIssues.showError(cleaned.problem.message, `skill-count-${cleaned.problem.field}-${row.key}`);
      return;
    }
    if (editLog) {
      // Opened before midnight, saved after: the minutes can't change any more (the store and the
      // server keep the old ones), so say so instead of a quiet "Practice updated". The field goes
      // back to the saved minutes; a second Save keeps the note and counts.
      if (editLog.date !== todayKey() && Number(duration) !== minutesOf(editLog)) {
        setDuration(minutesOf(editLog));
        logIssues.showError('Minutes can only change on the day you logged them. Save again to keep your other changes.');
        return;
      }
      try {
        store.updateSkillLog(editLog.id, { durationMinutes: Number(duration), note: note.trim(), counts: cleaned.counts, newDrills: cleaned.newDrills });
        setLogModalOpen(false);
        showSuccessToast('Practice updated', `${nameOf(editLog.skillId)} saved.`);
      } catch (err) {
        logIssues.showError(toUserMessage(err, "Couldn't save the practice. Try again."));
      }
      return;
    }
    try {
      // Throws only when another write took a new name since the check above.
      await executeLog(async () => {
        await store.logSkillPractice(logSkillId, Number(duration), note.trim(), cleaned.counts, cleaned.newDrills);
        setLogModalOpen(false);
        showSuccessToast('Practice logged', previewPoints > 0 && !timezoneWait ? ptsText(previewPoints, true) : `${nameOf(logSkillId)} saved.`);
      });
    } catch (err) {
      logIssues.showError(toUserMessage(err, "Couldn't save the practice. Try again."));
    }
  };

  const renderRow = (log: SkillSessionLog) => {
    const counts = countsText(log, skills.find((s) => s.id === log.skillId));
    return (
      <div key={log.id} className="enter-item p-3.5 flex items-center justify-between gap-3 transition-colors hover:bg-overlay-subtle">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-primary-500/15 flex items-center justify-center text-brand-text shrink-0">
            <Clock size={18} />
          </div>
          <div className="min-w-0">
            <h3 className="item-name text-sm text-content-secondary truncate">
              {nameOf(log.skillId)} <span className="figure text-xs font-normal text-content-muted">{minutesOf(log)} min</span>
            </h3>
            {counts && <p className="figure text-xs text-content-muted truncate">{counts}</p>}
            {log.note && <p className="text-xs text-content-muted truncate">{log.note}</p>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {(log.pointsAwarded || 0) > 0 && (
            <span className="figure text-xs text-brand-text whitespace-nowrap">{ptsText(log.pointsAwarded, true)}</span>
          )}
          <button
            onClick={() => openEditLog(log)}
            aria-label={`Edit practice log: ${nameOf(log.skillId)}, ${minutesOf(log)} min`}
            title="Edit practice log"
            className={`p-1.5 rounded-lg text-content-muted hover:text-content-secondary hover:bg-overlay-subtle transition-colors ${TAP_TARGET}`}
          >
            <Pencil size={16} />
          </button>
          <button
            onClick={() => setDeleteModalLog(log)}
            aria-label={`Delete practice log: ${nameOf(log.skillId)}, ${minutesOf(log)} min`}
            title="Delete practice log"
            className={`p-1.5 rounded-lg text-content-muted hover:text-rose-theme hover:bg-rose-500/10 transition-colors ${TAP_TARGET}`}
          >
            <Trash2 size={16} />
          </button>
        </div>
      </div>
    );
  };

  const deletingTodayLog = deleteModalLog?.date === today;
  const skillHasToday = !!deleteModalSkill && todayLogs.some((l) => l.skillId === deleteModalSkill.id);

  return (
    <div className="space-y-6">
      <div className="page-header">
        <div>
          <h1 className="page-title">Skills</h1>
          <p className="page-subtitle">Practice what you're learning. Your hours build each skill's level.</p>
          <HowItWorksButton onClick={guide.show} />
        </div>
        <div className="flex gap-2 sm:shrink-0">
          <button onClick={openAddModal} className={skills.length > 0 ? 'btn-secondary' : 'btn-primary'}>
            <Plus size={18} />
            <span>Add skill</span>
          </button>
          {skills.length > 0 && (
            <button onClick={() => openLogModal()} className="btn-primary">
              <Plus size={18} />
              <span>Log practice</span>
            </button>
          )}
        </div>
      </div>

      <Reveal index={0}>
        <PageHero
          ariaLabel="Your practice today"
          ring={{
            value: pointsToday,
            max: SKILLS_POINTS.dailyCap,
            label: `Points today: ${pointsToday} of ${SKILLS_POINTS.dailyCap}`,
            center: (
              <>
                {pointsToday}
                <span className="text-sm font-medium text-content-muted">/{SKILLS_POINTS.dailyCap}</span>
              </>
            ),
            caption: 'points today',
          }}
          lead={{
            label: 'Practice this week',
            value: durationText(weekMinutes),
            hint: `${weekActiveDays} of 7 days active`,
            valueClassName: 'text-purple-hierarchy',
          }}
          stats={[
            { label: 'Total practice', value: durationText(totalMinutes), valueClassName: 'text-brand-text' },
            { label: 'Skills', value: <CountUp value={skills.length} />, valueClassName: 'text-brand-text' },
          ]}
          side={<CapMeterConnected state={store.state} capId="skills" bare onExplain={guide.showPoints} />}
        />
      </Reveal>

      <PageColumns
        stickyAside
        aside={
          skillLogs.length > 0 && (
            <Reveal index={1} className="card p-4 space-y-3">
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="section-title">Last 7 days</h2>
                <span className="figure text-xs text-content-muted">
                  <CountUp value={practiceWeekTotal} /> min
                </span>
              </div>
              <BarChart
                data={practiceDays.map((day, i) => ({ label: formatWeekdayShort(day), value: practiceMinutes[i] }))}
                label={`Skill practice minutes per day, last 7 days: ${practiceWeekTotal} total`}
                highlightIndex={practiceDays.length - 1}
                formatTooltip={(datum, i) => `${formatWeekdayDate(practiceDays[i])}: ${datum.value} min`}
              />
            </Reveal>
          )
        }
      >
        {skills.length === 0 ? (
          <EmptyState
            icon={Target}
            title="No skills yet"
            description="Add something you're learning, like Programming, Public speaking or Spanish, then log practice to earn points."
            action={
              <button onClick={openAddModal} className="btn-primary mx-auto">
                <Plus size={18} /> Add your first skill
              </button>
            }
          />
        ) : (
          <div className="space-y-6">
            <div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="section-title">Your skills</h2>
                  {!reordering && filteredSkills.length >= 2 && <ReorderButton label="skills" onClick={() => setReordering(true)} />}
                </div>
                {!reordering && categories.length > 2 && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {categories.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setSelectedCategory(cat)}
                        aria-pressed={activeCategory === cat}
                        className={cx(
                          'min-h-9 sm:min-h-0 px-2.5 py-1 rounded-lg text-xs border transition-colors',
                          activeCategory === cat
                            ? 'bg-primary-500/15 text-brand-text border-primary-500/40 font-medium'
                            : 'text-content-muted border-transparent hover:text-content-secondary hover:bg-overlay-subtle'
                        )}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {reordering ? (
                // A category's skills move only among their own slots in the full list.
                <LazyReorderList
                  label="skills"
                  items={filteredSkills.map((s) => ({ id: s.id, title: s.name }))}
                  onCancel={() => setReordering(false)}
                  onDone={(ids) => {
                    store.saveListOrder(LIST_ORDER_KEYS.skills, reorderInSlots(skills.map((s) => s.id), ids));
                    setReordering(false);
                  }}
                />
              ) : (
              <div className="grid-cards-lg gap-3">
                {filteredSkills.map((skill) => {
                  const minutes = minutesBySkill.get(skill.id) || 0;
                  const { level, progress, text } = levelOf(minutes);
                  const streak = calculateStreak(
                    skillLogs.filter((l) => l.skillId === skill.id).map((l) => l.date),
                    'daily'
                  );
                  const practicedToday = todayLogs.some((l) => l.skillId === skill.id);
                  const drills = orderedDrills(skill);
                  return (
                    <div key={skill.id} className="card enter-item p-4 flex flex-col gap-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="item-name text-base text-content-secondary truncate">{skill.name}</h3>
                          <div className="flex items-center gap-2 mt-0.5 text-xs text-content-muted">
                            <span className={`badge capitalize text-2xs px-2 py-0.5 ${LEVEL_BADGE[level]}`}>{level}</span>
                            {skill.category && <span className="truncate">{skill.category}</span>}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center">
                          <button
                            type="button"
                            onClick={() => openEditSkill(skill)}
                            aria-label={`Edit ${skill.name}`}
                            title="Edit skill"
                            className={`p-1.5 rounded-lg text-content-muted hover:text-content-secondary hover:bg-overlay-subtle transition-colors ${TAP_TARGET}`}
                          >
                            <Pencil size={16} />
                          </button>
                          <button
                            onClick={() => setDeleteModalSkill(skill)}
                            aria-label={`Delete ${skill.name}`}
                            title="Delete skill"
                            className={`p-1.5 rounded-lg text-content-muted hover:text-rose-theme hover:bg-rose-500/10 transition-colors ${TAP_TARGET}`}
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between items-center text-xs text-content-muted">
                          <span>{text}</span>
                          {streak > 0 && (
                            <span className="figure flex items-center gap-1 text-brand-text">
                              <Flame size={13} />
                              {streak} {streak === 1 ? 'day' : 'days'}
                            </span>
                          )}
                        </div>
                        <ProgressBar value={progress} label={`${skill.name} level progress`} size="sm" />
                      </div>

                      {drills.length > 0 && reorderDrillsOf === skill.id ? (
                        <div className="border-t border-overlay-subtle pt-2">
                          <LazyReorderList
                            label={`${skill.name} counts`}
                            items={drills.map((d) => ({ id: d.id, title: d.name }))}
                            onCancel={() => setReorderDrillsOf(null)}
                            onDone={(ids) => {
                              store.saveListOrder(LIST_ORDER_KEYS.drills(skill.id), ids);
                              setReorderDrillsOf(null);
                            }}
                          />
                        </div>
                      ) : drills.length > 0 && (
                        <div className="border-t border-overlay-subtle pt-2">
                        {drills.length >= 2 && !reorderDrillsOf && (
                          <div className="flex justify-end">
                            <ReorderButton label={`${skill.name} counts`} onClick={() => setReorderDrillsOf(skill.id)} />
                          </div>
                        )}
                        <ul className="space-y-1" aria-label={`${skill.name} counts`}>
                          {drills.map((drill) => {
                            const week = drillCountInLogs(weekLogs, skill.id, drill.id);
                            const goal = drillGoal(skill.id, drill.id);
                            const target = goal?.targetValue && goal.targetValue > 0 ? goal.targetValue : null;
                            return (
                              <li key={drill.id} className="flex items-center gap-1">
                                <div className="min-w-0 flex-1">
                                  <p className="text-sm text-content-secondary truncate">{drill.name}</p>
                                  <p className="figure text-xs text-content-muted truncate">
                                    <span className={target !== null ? 'text-brand-text' : undefined}>
                                      {target !== null
                                        ? `${week.toLocaleString('en-US')}/${formatDrillCount(target, drill.unit)}`
                                        : formatDrillCount(week, drill.unit)}
                                    </span>{' '}
                                    this week · {drillTotal(skill, skillLogs, drill.id).toLocaleString('en-US')} total
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => openDrillGoal(skill, drill)}
                                  aria-label={goal ? `Edit the weekly goal for ${drill.name}` : `Make ${drill.name} a weekly goal`}
                                  title={goal ? 'Edit weekly goal' : 'Make it a weekly goal'}
                                  className={cx(
                                    DRILL_ICON_BUTTON,
                                    goal ? 'text-brand-text' : 'text-content-muted hover:text-content-secondary'
                                  )}
                                >
                                  <Target size={16} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openDrillDialog(skill.id, drill)}
                                  aria-label={`Edit ${drill.name}`}
                                  title="Edit count"
                                  className={cx(DRILL_ICON_BUTTON, 'text-content-muted hover:text-content-secondary')}
                                >
                                  <Pencil size={16} />
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                        </div>
                      )}

                      <button
                        onClick={() => openLogModal(skill.id)}
                        className={cx('w-full text-sm', practicedToday ? 'btn-secondary' : 'btn-primary')}
                      >
                        <Plus size={16} />
                        <span>{practicedToday ? 'Log more' : 'Log practice'}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
              )}
            </div>

            <div>
              <h2 className="section-title mb-3">Today</h2>
              {todayLogs.length === 0 ? (
                <p className="card p-4 text-sm text-content-muted">No practice logged today yet.</p>
              ) : (
                <div className="card overflow-hidden divide-y divide-overlay-subtle">{todayLogs.map(renderRow)}</div>
              )}
            </div>

            {earlierDays.length > 0 && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="section-title">Earlier</h2>
                  {olderLogCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setClearOpen(true)}
                      className="btn-ghost text-xs text-content-muted hover:text-rose-theme flex items-center gap-1.5 max-sm:px-2 max-sm:py-1"
                    >
                      <Trash2 size={14} /> Clear older logs
                    </button>
                  )}
                </div>
                {earlierDays.slice(0, daysShown).map(([day, list]) => {
                  const dayPoints = ledgerDayPoints.get(day) || 0;
                  return (
                    <div key={day}>
                      <div className="flex items-center justify-between mb-1.5 px-1 text-xs text-content-muted">
                        <span>{formatDateLong(day)}</span>
                        {dayPoints > 0 && <span className="figure">{ptsText(dayPoints, true)}</span>}
                      </div>
                      <div className="card overflow-hidden divide-y divide-overlay-subtle">{list.map(renderRow)}</div>
                    </div>
                  );
                })}
                {earlierDays.length > daysShown && (
                  <button type="button" onClick={() => setDaysShown((n) => n + DAYS_PAGE)} className="btn-secondary w-full">
                    Show older days
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </PageColumns>

      <Dialog
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        dirty={addForm.dirty}
        title={editSkill ? 'Edit skill' : 'Add skill'}
        footer={
          <>
            <button type="button" onClick={() => addForm.confirmDiscard(() => setAddModalOpen(false))} className="btn-secondary">
              Cancel
            </button>
            <button type="submit" form="skill-add-form" className="btn-primary">
              {editSkill ? 'Save skill' : 'Add skill'}
            </button>
          </>
        }
      >
        <Form id="skill-add-form" onSubmit={handleAddSkillSubmit} controller={addIssues} className="space-y-4">
          <Input
            id="skill-name-input"
            label="Skill name"
            value={skillName}
            onChange={(e) => setSkillName(e.target.value)}
            placeholder="e.g. Programming, Public speaking, Spanish"
            maxLength={80}
            autoComplete="off"
          />
          <div className="space-y-2">
            <Input
              id="skill-category-input"
              label="Category"
              optional
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="e.g. Technology, Communication, Language"
              maxLength={40}
              autoComplete="off"
              enterKeyHint="done"
            />
            {categories.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                {categories.slice(1).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategory(cat)}
                    aria-pressed={category.trim() === cat}
                    className={cx(
                      'min-h-9 sm:min-h-0 text-xs px-2.5 py-1 rounded-lg border transition-colors',
                      category.trim() === cat
                        ? 'bg-primary-500/15 text-brand-text border-primary-500/40'
                        : 'text-content-muted border-overlay-subtle hover:border-overlay-strong hover:text-content-secondary'
                    )}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            )}
          </div>
        </Form>
      </Dialog>

      <Dialog
        open={logModalOpen}
        onClose={() => setLogModalOpen(false)}
        dirty={logForm.dirty}
        title={editLog ? 'Edit practice' : 'Log practice'}
        initialFocus={editLog ? (minutesLocked ? 'skill-note-input' : 'skill-duration-input') : logSkillId ? 'skill-duration-input' : undefined}
        preventClose={isLogging}
        footer={
          <>
            <button type="button" disabled={isLogging} onClick={() => logForm.confirmDiscard(() => setLogModalOpen(false))} className="btn-secondary">
              Cancel
            </button>
            <button type="submit" form="skill-log-form" disabled={isLogging} className="btn-primary">
              {isLogging ? <AscendLoadingIndicator size="sm" /> : null}
              <span>{isLogging ? 'Saving…' : editLog ? 'Save changes' : 'Save practice'}</span>
            </button>
          </>
        }
      >
        <Form id="skill-log-form" onSubmit={handleLogSubmit} controller={logIssues} className="space-y-5">
          <Select id="skill-log-skill" label="Skill" value={logSkillId} disabled={Boolean(editLog)} onChange={(e) => chooseLogSkill(e.target.value)}>
            <option value="" disabled>
              Choose a skill
            </option>
            {skills.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>

          <div className="space-y-2">
            <NumberField
              id="skill-duration-input"
              label="How many minutes?"
              min={1}
              max={editLog ? Math.max(SKILL_LOG_MAX_MINUTES, minutesOf(editLog)) : SKILL_LOG_MAX_MINUTES}
              value={duration}
              onValueChange={setDuration}
              enterKeyHint="done"
              disabled={minutesLocked}
              hint={minutesLocked ? 'Minutes can only change on the day you logged them, so points stay as earned.' : undefined}
            />
            {!minutesLocked && (
              <div className="grid grid-cols-4 gap-2">
                {QUICK_MINUTES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setDuration(m)}
                    aria-pressed={duration === m}
                    className={cx(
                      'min-h-10 rounded-xl border text-sm font-medium transition-colors figure',
                      duration === m
                        ? 'bg-primary-500/15 border-primary-500/50 text-brand-text'
                        : 'border-overlay-subtle text-content-muted hover:bg-overlay-subtle'
                    )}
                  >
                    {quickLabel(m)}
                  </button>
                ))}
              </div>
            )}
          </div>

          {logSkill && (
            <div className="space-y-3">
              {countRows.map((row, index) => {
                const isNew = row.drillId === NEW_DRILL;
                const unit = isNew ? row.unit.trim() || DRILL_UNIT_DEFAULT : logDrills.find((d) => d.id === row.drillId)?.unit ?? DRILL_UNIT_DEFAULT;
                // A skill without drills has nothing to pick: its rows start as a new drill,
                // name on the first line, count and unit under it.
                const showPicker = logDrills.length > 0;
                const countInput = (labelled: boolean) => (
                  <Input
                    id={`skill-count-count-${row.key}`}
                    label={labelled ? 'How many?' : undefined}
                    aria-label={labelled ? undefined : `How many ${unit}, count ${index + 1}`}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={DRILL_COUNT_MAX}
                    step={1}
                    value={row.count}
                    onChange={(e) => setRow(row.key, { count: e.target.value })}
                    // A new drill types its unit beside this, so it isn't repeated here.
                    placeholder={isNew ? 'e.g. 3' : unit}
                    disabled={row.drillId === NO_DRILL}
                    enterKeyHint="done"
                  />
                );
                const unitInput = (
                  <Input
                    id={`skill-count-unit-${row.key}`}
                    label="Unit"
                    value={row.unit}
                    onChange={(e) => setRow(row.key, { unit: e.target.value })}
                    placeholder={DRILL_UNIT_DEFAULT}
                    maxLength={DRILL_UNIT_MAX_LENGTH}
                    autoComplete="off"
                    enterKeyHint="done"
                  />
                );
                const nameInput = (labelled: boolean) => (
                  <Input
                    id={`skill-count-name-${row.key}`}
                    label={labelled ? (showPicker ? 'Name' : 'Count') : undefined}
                    aria-label={labelled ? undefined : `Count ${index + 1} name`}
                    optional={labelled && !showPicker}
                    value={row.name}
                    onChange={(e) => setRow(row.key, { name: e.target.value })}
                    placeholder="e.g. LeetCode problems"
                    maxLength={DRILL_NAME_MAX_LENGTH}
                    autoComplete="off"
                  />
                );
                return (
                  <div key={row.key} className="space-y-2">
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        {showPicker ? (
                          <Select
                            id={`skill-count-drill-${row.key}`}
                            label={index === 0 ? 'Count' : undefined}
                            aria-label={index === 0 ? undefined : `Count ${index + 1}`}
                            optional={index === 0}
                            value={row.drillId}
                            onChange={(e) => setRow(row.key, { drillId: e.target.value, ...(e.target.value === NO_DRILL ? { count: '' } : {}) })}
                          >
                            <option value={NO_DRILL}>None</option>
                            {logDrills.map((d) => (
                              <option key={d.id} value={d.id} disabled={d.id !== row.drillId && countRows.some((r) => r.drillId === d.id)}>
                                {d.name}
                              </option>
                            ))}
                            <option value={NEW_DRILL}>New count…</option>
                          </Select>
                        ) : (
                          nameInput(index === 0)
                        )}
                      </div>
                      {showPicker && <div className="w-28 shrink-0">{countInput(index === 0)}</div>}
                      {index > 0 && (
                        <button
                          type="button"
                          onClick={() => setCountRows((rows) => rows.filter((r) => r.key !== row.key))}
                          aria-label={`Remove count ${index + 1}`}
                          title="Remove"
                          className={`mt-2 p-1.5 rounded-lg text-content-muted hover:text-rose-theme hover:bg-rose-500/10 transition-colors ${TAP_TARGET}`}
                        >
                          <X size={16} />
                        </button>
                      )}
                    </div>
                    {isNew && (
                      <div className={cx('flex items-start gap-2', index > 0 && 'pr-9')}>
                        <div className="min-w-0 flex-1">{showPicker ? nameInput(true) : countInput(true)}</div>
                        <div className={showPicker ? 'w-28 shrink-0' : 'min-w-0 flex-1'}>{unitInput}</div>
                      </div>
                    )}
                  </div>
                );
              })}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-content-muted">Something you count, like LeetCode problems. Counts don't earn points; minutes do.</p>
                {canAddRow && (
                  <button
                    type="button"
                    onClick={addRow}
                    className="btn-ghost text-xs text-content-muted hover:text-content-secondary flex items-center gap-1.5 max-sm:px-2 max-sm:py-1"
                  >
                    <Plus size={14} /> Add count
                  </button>
                )}
              </div>
            </div>
          )}

          <Textarea
            id="skill-note-input"
            label="What did you practice?"
            optional
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. React hooks and custom components"
            maxLength={1000}
          />

          {!editLog && (
            <div className="rounded-xl p-3 text-xs text-content-muted flex items-center justify-between gap-3 border border-overlay-default">
              <span>
                {timezoneWait
                  ? `It saves now. ${LATE_POINTS_TEXT}`
                  : remainingCap === 0
                    ? previewCapReachedText(SKILLS_POINTS.dailyCap)
                    : previewRaw > previewPoints
                      ? PREVIEW_MAX_LABEL
                      : PREVIEW_EARN_LABEL}
              </span>
              {!timezoneWait && <span className="figure text-brand-text shrink-0">{ptsText(previewPoints, true)}</span>}
            </div>
          )}
        </Form>
      </Dialog>

      <Dialog
        open={Boolean(drillDialog)}
        onClose={() => setDrillDialog(null)}
        dirty={drillForm.dirty}
        title="Edit count"
        description={drillSkill ? `Something in ${drillSkill.name} you count, not time. Counts don't earn points.` : undefined}
        footer={
          <>
            {drillDialog && drillSkill && (
              <button
                type="button"
                onClick={() => {
                  const target = { skill: drillSkill, drill: drillDialog.drill };
                  setDrillDialog(null);
                  setDeleteDrillTarget(target);
                }}
                className="btn-danger sm:mr-auto"
              >
                <Trash2 size={16} />
                <span>Delete</span>
              </button>
            )}
            <button type="button" onClick={() => drillForm.confirmDiscard(() => setDrillDialog(null))} className="btn-secondary">
              Cancel
            </button>
            <button type="submit" form="skill-drill-form" className="btn-primary">
              Save count
            </button>
          </>
        }
      >
        <Form id="skill-drill-form" onSubmit={handleDrillSubmit} controller={drillIssues} className="space-y-4">
          <FieldRow>
            <Input
              id="drill-name-input"
              label="Count"
              value={drillName}
              onChange={(e) => setDrillName(e.target.value)}
              placeholder="e.g. LeetCode problems, New words"
              maxLength={DRILL_NAME_MAX_LENGTH}
              autoComplete="off"
              required
            />
            <Input
              id="drill-unit-input"
              label="Unit"
              value={drillUnit}
              onChange={(e) => setDrillUnit(e.target.value)}
              placeholder={DRILL_UNIT_DEFAULT}
              hint="What you count, like problems or words."
              maxLength={DRILL_UNIT_MAX_LENGTH}
              autoComplete="off"
              enterKeyHint="done"
            />
          </FieldRow>
        </Form>
      </Dialog>

      {goalForm && (
        <GoalFormDialog
          key={goalForm.key}
          open
          editing={goalForm.editing}
          initial={goalForm.initial}
          state={store.state}
          weekGoals={currentWeekGoals}
          weekText="this week"
          onClose={() => setGoalForm(null)}
          onSave={saveDrillGoal}
          onNavigate={onNavigate}
        />
      )}

      <ConfirmDeleteModal
        open={Boolean(deleteDrillTarget)}
        onClose={() => setDeleteDrillTarget(null)}
        isDeleting={isDeleting}
        onConfirm={async () => {
          if (!deleteDrillTarget) return;
          const { skill, drill } = deleteDrillTarget;
          await executeDelete(async () => {
            await store.deleteSkillDrill(skill.id, drill.id);
            setDeleteDrillTarget(null);
            showSuccessToast('Count deleted', `${drill.name} removed.`, `skill_drill_${drill.id}`);
          });
        }}
        title="Delete count?"
        itemName={deleteDrillTarget?.drill.name}
        description={[
          'It leaves the skill card. Practice logs keep their minutes, points and counts.',
          linkedDrillGoalsCount > 0
            ? `${linkedDrillGoalsCount} linked weekly goal${linkedDrillGoalsCount > 1 ? 's' : ''} for this week and later go too.`
            : '',
        ]
          .filter(Boolean)
          .join(' ')}
      />

      <ConfirmDeleteModal
        open={!!deleteModalSkill}
        onClose={() => setDeleteModalSkill(null)}
        isDeleting={isDeleting}
        onConfirm={async () => {
          if (!deleteModalSkill) return;
          const target = deleteModalSkill;
          await executeDelete(async () => {
            await store.deleteSkill(target.id);
            setDeleteModalSkill(null);
            showSuccessToast('Skill deleted', `${target.name} removed.`, `skill_${target.id}`);
          });
        }}
        title="Delete skill?"
        itemName={deleteModalSkill?.name}
        description={[
          liveDrills(deleteModalSkill).length > 0
            ? 'This removes the skill, its counts and all its practice logs.'
            : 'This removes the skill and all its practice logs.',
          skillHasToday
            ? "Points from today's practice come off today's total. Earlier days keep their points."
            : 'The points you already earned stay.',
          linkedSkillGoalsCount > 0
            ? `${linkedSkillGoalsCount} linked weekly goal${linkedSkillGoalsCount > 1 ? 's' : ''} for this week and later go too.`
            : '',
        ]
          .filter(Boolean)
          .join(' ')}
      />

      <ConfirmDeleteModal
        open={!!deleteModalLog}
        onClose={() => setDeleteModalLog(null)}
        isDeleting={isDeleting}
        onConfirm={async () => {
          if (!deleteModalLog) return;
          const target = deleteModalLog;
          await executeDelete(async () => {
            await store.deleteSkillLog(target.id);
            setDeleteModalLog(null);
            showSuccessToast('Log deleted', `${nameOf(target.skillId)} practice removed.`, `skill_log_${target.id}`);
          });
        }}
        title="Delete practice log?"
        itemName={deleteModalLog ? `${nameOf(deleteModalLog.skillId)} (${minutesOf(deleteModalLog)} min)` : ''}
        description={
          deletingTodayLog
            ? `Its points and minutes${deleteModalLog?.counts?.length ? ' and counts' : ''} come off today's total. The skill's streak may go down.`
            : `The points and practice hours you earned that day stay${deleteModalLog?.counts?.length ? ', and so do count totals' : ''}. The skill's streak may go down.`
        }
      />

      <ConfirmDeleteModal
        open={clearOpen}
        onClose={() => setClearOpen(false)}
        isDeleting={isDeleting}
        onConfirm={async () => {
          await executeDelete(async () => {
            await store.clearSkillLogsBefore(keepFromKey);
            setClearOpen(false);
            showSuccessToast(
              'Older logs cleared',
              olderLogCount > CLEAR_SKILL_LOGS_MAX
                ? `${CLEAR_SKILL_LOGS_MAX} cleared. Tap Clear older logs again for the rest. Points, hours, levels and count totals stay.`
                : 'Your points, hours, levels and count totals stay as they were.',
              'skill_logs_cleared'
            );
          });
        }}
        title="Clear older logs?"
        itemName={
          olderLogCount > CLEAR_SKILL_LOGS_MAX
            ? `${CLEAR_SKILL_LOGS_MAX} of the ${olderLogCount} practice logs older than the last 7 days`
            : `${olderLogCount} practice ${olderLogCount === 1 ? 'log' : 'logs'} older than the last 7 days`
        }
        description={`The points you earned stay, and each skill keeps its hours, level and count totals. Skill streaks can break, and your session count goes down. Logs from the last 7 days are kept.${
          olderLogCount > CLEAR_SKILL_LOGS_MAX ? ` Up to ${CLEAR_SKILL_LOGS_MAX} go at a time: tap again for the rest.` : ''
        }`}
        confirmText="Clear logs"
      />
      <HowItWorksDialog open={guide.open} onClose={guide.close} guide={skillsGuide} focus={guide.focus} />
    </div>
  );
}
