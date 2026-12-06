import { useEffect, useMemo, useRef, useState } from 'react';
import { applyListOrder, byCreatedAsc, LIST_ORDER_KEYS, savedOrderIds } from '@/lib/items/listOrder';
import { confirmLeave } from '@/lib/ui/unsavedChanges';
import { AppStore } from '@/lib/store/store';
import { TimeTrackerActivity, TimeTrackerBlock, TimeTrackerTemplate } from '@/types';
import { ensureDefaultActivities, plannedBlocksForDate } from '@/lib/timeTracker/timeTracker';
import { addDays } from '@/lib/time/dates';
import { useLocalDayKey } from '@/lib/time/useLocalDayKey';
import { DayTab } from './timeTracker/DayTab';
import { TemplatesTab } from './timeTracker/TemplatesTab';
import { ActivitiesTab } from './timeTracker/ActivitiesTab';
import { TimeBlockModal, type BlockDraft } from './timeTracker/TimeBlockModal';
import { TemplateEditorModal } from './timeTracker/TemplateEditorModal';
import { ApplyTemplateModal } from './timeTracker/ApplyTemplateModal';
import { ActivityModal } from './timeTracker/ActivityModal';
import { useToast } from '@/components/ui/Toast';
import { HowItWorksButton, HowItWorksDialog, useHowItWorks } from '@/components/ui/HowItWorks';
import { timeTrackerGuide } from '@/components/howItWorks/timeTracker';
import { TabPanel, Tabs } from '@/components/ui/primitives';
import { CalendarClock, Layers, Tag } from 'lucide-react';
import { View } from '@/components/AppShell';

interface TimeTrackerViewProps {
  store: AppStore;
  onNavigate?: (view: View) => void;
}

type TabType = 'day' | 'templates' | 'categories';
const TIME_TRACKER_TABS: TabType[] = ['day', 'templates', 'categories'];

export function TimeTrackerView({ store, onNavigate }: TimeTrackerViewProps) {
  const guide = useHowItWorks();
  const { showSuccessToast } = useToast();
  const today = useLocalDayKey();

  const [activeTab, setActiveTab] = useState<TabType>('day');
  // A tab with unsaved moves (Reorder) asks to discard them before another tab opens. A tap on the
  // tab already open does nothing (its Discard could not undo the moves).
  const changeTab = (id: string) => {
    if (id === activeTab) return;
    confirmLeave(() => setActiveTab(id as TabType));
  };
  const [selectedDateKey, setSelectedDateKey] = useState<string>(today);

  // Midnight with the page open: a page that was on "today" moves to the new today and fills it
  // from its template, instead of staying on yesterday (now read-only).
  const previousTodayRef = useRef(today);
  useEffect(() => {
    const previousToday = previousTodayRef.current;
    if (previousToday === today) return;
    previousTodayRef.current = today;
    setSelectedDateKey((current) => (current === previousToday ? today : current));
  }, [today]);

  useEffect(() => {
    store.hydrateTimeTrackerForDate(today);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [today]);

  // Dialogs
  const [blockModalOpen, setBlockModalOpen] = useState(false);
  const [editingBlock, setEditingBlock] = useState<TimeTrackerBlock | null>(null);
  const [blockDefaults, setBlockDefaults] = useState<{ start: string; end: string }>({ start: '09:00', end: '10:00' });
  // The day the block dialog was opened for: a midnight with it open never moves the draft to the new
  // day (a day that turned past refuses the save in the form).
  const [blockDateKey, setBlockDateKey] = useState(selectedDateKey);

  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<TimeTrackerTemplate | null>(null);

  const [applyTemplateModalOpen, setApplyTemplateModalOpen] = useState(false);
  const [preselectedTemplateId, setPreselectedTemplateId] = useState<string | undefined>(undefined);

  const [activityModalOpen, setActivityModalOpen] = useState(false);
  const [editingActivity, setEditingActivity] = useState<TimeTrackerActivity | null>(null);

  const timeTracker = store.state.timeTracker;
  // The user's order (Reorder), else oldest first on every device (the state array's order
  // depends on the device); new ones join the end. The block picker uses the same order.
  const listOrders = store.state.listOrders;
  const activities = useMemo(
    () =>
      applyListOrder(
        ensureDefaultActivities(timeTracker?.activities || []),
        savedOrderIds(listOrders, LIST_ORDER_KEYS.ttActivities),
        byCreatedAsc,
        'end'
      ),
    [timeTracker?.activities, listOrders]
  );
  const templates = useMemo(
    () => applyListOrder(timeTracker?.templates || [], savedOrderIds(listOrders, LIST_ORDER_KEYS.ttTemplates), byCreatedAsc, 'end'),
    [timeTracker?.templates, listOrders]
  );

  const planned = useMemo(
    () => (timeTracker ? plannedBlocksForDate(timeTracker, selectedDateKey, today) : { blocks: [], source: 'none' as const }),
    [timeTracker, selectedDateKey, today]
  );
  const blockDayBlocks = useMemo(
    () =>
      blockDateKey === selectedDateKey
        ? planned.blocks
        : timeTracker
          ? plannedBlocksForDate(timeTracker, blockDateKey, today).blocks
          : [],
    [planned, timeTracker, blockDateKey, selectedDateKey, today]
  );
  const nextDayBlocks = useMemo(
    () => (timeTracker ? plannedBlocksForDate(timeTracker, addDays(blockDateKey, 1), today).blocks : []),
    [timeTracker, blockDateKey, today]
  );
  const openToday = (timeTracker?.dailyLogs?.[today] || []).filter((b) => !b.completed && !b.skipped).length;

  const openAddBlock = (start: string, end: string) => {
    setEditingBlock(null);
    setBlockDateKey(selectedDateKey);
    setBlockDefaults({ start, end });
    setBlockModalOpen(true);
  };

  const openEditBlock = (block: TimeTrackerBlock) => {
    setEditingBlock(block);
    setBlockDateKey(selectedDateKey);
    setBlockModalOpen(true);
  };

  const saveBlock = (draft: BlockDraft) => {
    // A failure reaches the dialog, which shows it in the form and stays open.
    if (editingBlock) {
      store.updateDailyTimeBlock(blockDateKey, editingBlock.id, draft);
      showSuccessToast('Block saved');
    } else {
      store.addDailyTimeBlock(blockDateKey, draft);
      showSuccessToast('Block added');
    }
  };

  const openTemplateEditor = (template: TimeTrackerTemplate | null) => {
    setEditingTemplate(template);
    setTemplateModalOpen(true);
  };

  const saveTemplate = (data: { title: string; activeDays: string[]; blocks: TimeTrackerBlock[] }, options?: { updateAsked?: boolean }) => {
    if (editingTemplate) {
      const reach = store.previewTemplateEditReach(editingTemplate.id, data);
      const reached = [...reach.autoDates, ...(options?.updateAsked ? reach.askDates : [])];
      store.updateTimeTrackerTemplate(editingTemplate.id, data, options);
      const later = reached.filter((d) => d !== today).length;
      const laterText = `${later} later day${later === 1 ? '' : 's'}`;
      let updated: string | undefined;
      if (reached.includes(today)) updated = later > 0 ? `Today and ${laterText} updated.` : 'Today updated.';
      else if (later > 0) updated = `${laterText} updated.`;
      showSuccessToast('Template saved', updated);
    } else {
      store.createTimeTrackerTemplate(data);
      showSuccessToast('Template created');
    }
  };

  const openApply = (templateId?: string) => {
    setPreselectedTemplateId(templateId);
    setApplyTemplateModalOpen(true);
  };

  const applyTemplate = (templateId: string, mode: 'merge' | 'replace', dateKey: string) => {
    const result = store.applyTemplateToDate(dateKey, templateId, mode);
    if (!result.applied) {
      // Nothing changed: the dialog stays open and says why.
      if (result.reason === 'past') throw new Error("Past days can’t change. Pick today or a later day.");
      if (result.reason === 'overlap')
        throw new Error(
          result.rejected === 1
            ? "That block overlaps what’s planned. Pick Replace to use this template."
            : `All ${result.rejected} blocks overlap what’s planned. Pick Replace to use this template.`
        );
      throw new Error('This template is no longer there.');
    }
    const blocks = (n: number) => `${n} block${n === 1 ? '' : 's'}`;
    if (mode === 'replace') showSuccessToast('Template applied', `${blocks(result.added)} planned.`);
    else if (result.rejected > 0) showSuccessToast('Template added', `${blocks(result.added)} added, ${result.rejected} left out (${result.rejected === 1 ? 'it overlaps' : 'they overlap'}).`);
    else showSuccessToast('Template added', `${blocks(result.added)} added.`);
  };

  const openActivity = (activity: TimeTrackerActivity | null) => {
    setEditingActivity(activity);
    setActivityModalOpen(true);
  };

  const saveActivity = (data: { name: string; color: string; icon: string; ascendModule?: string }) => {
    if (editingActivity) {
      store.updateTimeTrackerActivity(editingActivity.id, data);
      showSuccessToast('Category saved');
    } else {
      store.addTimeTrackerActivity({ ...data, isSystemDefault: false });
      showSuccessToast('Category created');
    }
  };

  return (
    <div className="space-y-6 pb-12">
      <div className="page-header">
        <div>
          <h1 className="page-title">Time Tracker</h1>
          <p className="page-subtitle">Plan your day in blocks and tick them off.</p>
          <HowItWorksButton onClick={guide.show} />
        </div>
        <div className="page-header-actions max-w-full">
          <Tabs
            idBase="time-tracker"
            ariaLabel="Time Tracker sections"
            variant="segmented"
            size="sm"
            scrollable
            value={activeTab}
            onChange={changeTab}
            items={[
              { id: 'day', label: 'Day', icon: CalendarClock, badge: openToday || undefined },
              { id: 'templates', label: 'Templates', icon: Layers },
              { id: 'categories', label: 'Categories', icon: Tag },
            ]}
          />
        </div>
      </div>

      <TabPanel idBase="time-tracker" ids={TIME_TRACKER_TABS} value={activeTab} onChange={changeTab}>
        {activeTab === 'day' && (
          <DayTab
            store={store}
            activities={activities}
            templates={templates}
            today={today}
            selectedDateKey={selectedDateKey}
            planned={planned}
            onSelectDateKey={setSelectedDateKey}
            onAddBlock={openAddBlock}
            onEditBlock={openEditBlock}
            onApplyTemplate={() => openApply()}
            onNavigate={onNavigate}
            onExplainPoints={guide.showPoints}
          />
        )}

        {activeTab === 'templates' && (
          <TemplatesTab
            store={store}
            templates={templates}
            activities={activities}
            onCreateTemplate={() => openTemplateEditor(null)}
            onEditTemplate={openTemplateEditor}
            onApplyTemplate={openApply}
          />
        )}

        {activeTab === 'categories' && (
          <ActivitiesTab
            store={store}
            activities={activities}
            today={today}
            onCreateCategory={() => openActivity(null)}
            onEditCategory={openActivity}
          />
        )}
      </TabPanel>

      <TimeBlockModal
        open={blockModalOpen}
        onClose={() => setBlockModalOpen(false)}
        onSave={saveBlock}
        activities={activities}
        context={{ kind: 'day', dateKey: blockDateKey, dayBlocks: blockDayBlocks, nextDayBlocks }}
        editingBlock={editingBlock}
        defaultStartTime={blockDefaults.start}
        defaultEndTime={blockDefaults.end}
      />

      <TemplateEditorModal
        open={templateModalOpen}
        onClose={() => setTemplateModalOpen(false)}
        onSave={saveTemplate}
        previewReach={(data) => (editingTemplate ? store.previewTemplateEditReach(editingTemplate.id, data).askDates : [])}
        today={today}
        activities={activities}
        templates={templates}
        editingTemplate={editingTemplate}
      />

      <ApplyTemplateModal
        open={applyTemplateModalOpen}
        onClose={() => {
          setApplyTemplateModalOpen(false);
          setPreselectedTemplateId(undefined);
        }}
        templates={templates}
        today={today}
        initialDate={selectedDateKey < today ? today : selectedDateKey}
        preselectedTemplateId={preselectedTemplateId}
        blocksForDate={(dateKey) => (timeTracker ? plannedBlocksForDate(timeTracker, dateKey, today).blocks : [])}
        onApply={applyTemplate}
      />

      <ActivityModal
        open={activityModalOpen}
        onClose={() => setActivityModalOpen(false)}
        onSave={saveActivity}
        editingActivity={editingActivity}
        activities={activities}
      />
      <HowItWorksDialog open={guide.open} onClose={guide.close} guide={timeTrackerGuide} focus={guide.focus} />
    </div>
  );
}
