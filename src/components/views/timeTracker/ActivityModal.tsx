import React, { useState, useEffect } from 'react';
import { Dialog, FieldGroup, Form, Input, Select, useFormController } from '@/components/ui/primitives';
import { useUnsavedChanges } from '@/lib/ui/unsavedChanges';
import { TimeTrackerActivity } from '@/types';
import { ActivityIcon } from './ActivityIcon';
import {
  getActivityThemeColor,
  resolveActivityColor,
  AVAILABLE_ACTIVITY_ICONS,
  AVAILABLE_ACTIVITY_COLORS,
} from '@/lib/timeTracker/timeTracker';
import { appliedTheme } from '@/lib/ui/theme';
import { AscendLoadingIndicator } from '@/components/ui/AscendLoadingIndicator';
import { Shapes, Check } from 'lucide-react';
import { toUserMessage } from '@/lib/app/userMessage';
import { categoryNameTaken } from './categoryNames';
import { canonicalModule, MODULE_LABELS, moduleLabel } from '@/lib/timeTracker/dayMeta';

interface ActivityModalProps {
  open: boolean;
  onClose: () => void;
  onSave: (activityData: {
    name: string;
    color: string;
    icon: string;
    ascendModule?: string;
  }) => Promise<void> | void;
  editingActivity?: TimeTrackerActivity | null;
  /** Every category (built-in included), so a new name can't repeat one. */
  activities: TimeTrackerActivity[];
}

const MODULE_OPTIONS = [
  { label: 'Not linked', value: '' },
  ...Object.entries(MODULE_LABELS).map(([value, label]) => ({ label, value })),
];

export function ActivityModal({
  open,
  onClose,
  onSave,
  editingActivity,
  activities,
}: ActivityModalProps) {
  const [name, setName] = useState<string>('');
  const [color, setColor] = useState<string>('');
  const [icon, setIcon] = useState<string>('');
  const [ascendModule, setAscendModule] = useState<string>('');
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const formIssues = useFormController();
  const theme = appliedTheme();
  const resolvedPreviewColor = color ? getActivityThemeColor(color, theme) : '';
  const form = useUnsavedChanges(open ? (editingActivity?.id ?? 'new') : null, [name, color, icon, ascendModule]);

  useEffect(() => {
    if (!open) return;

    if (editingActivity) {
      setName(editingActivity.name);
      setColor(resolveActivityColor(editingActivity) ?? editingActivity.color);
      setIcon(editingActivity.icon);
      // An old section name shows as its current option (one that opens nothing as Not linked).
      setAscendModule(canonicalModule(editingActivity.ascendModule));
    } else {
      setName('');
      setColor('');
      setIcon('');
      setAscendModule('');
    }
    formIssues.clear();
    // Prefill once per open (and per edited category): a sync or realtime update must not wipe typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editingActivity?.id]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return; // the name field's required rule says so

    setIsSaving(true);
    try {
      await onSave({
        name: name.trim(),
        color,
        icon,
        ascendModule: ascendModule || undefined,
      });
      onClose();
    } catch (err: any) {
      formIssues.showError(toUserMessage(err, "Couldn’t save this category. Try again."));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dirty={form.dirty}
      title={editingActivity ? 'Edit category' : 'New category'}
      maxWidth="max-w-md"
      preventClose={isSaving}
      footer={
        <>
          <button type="button" onClick={() => form.confirmDiscard(onClose)} disabled={isSaving} className="btn-secondary">
            Cancel
          </button>
          <button type="submit" form="tt-activity-form" disabled={isSaving} className="btn-primary">
            {isSaving ? <AscendLoadingIndicator size="sm" /> : <Check size={16} />}
            <span>{isSaving ? 'Saving…' : editingActivity ? 'Save category' : 'Create category'}</span>
          </button>
        </>
      }
    >
      <Form
        id="tt-activity-form"
        onSubmit={handleSubmit}
        controller={formIssues}
        validate={() =>
          categoryNameTaken(name, activities, editingActivity)
            ? { message: 'You already have a category with this name.', field: 'tt-act-name' }
            : !color
            ? { message: 'Pick a colour.', field: 'tt-act-colour' }
            : !icon
              ? { message: 'Pick an icon.', field: 'tt-act-icon' }
              : null
        }
        className="space-y-4"
      >
        {/* Live preview */}
        <div className="flex items-center gap-3 p-3 rounded-xl border border-overlay-default">
          <div
            className="w-12 h-12 rounded-xl flex items-center justify-center transition-colors"
            style={{
              backgroundColor: resolvedPreviewColor ? `${resolvedPreviewColor}25` : 'var(--bg-overlay-subtle)',
              color: resolvedPreviewColor || 'var(--color-content-muted)',
              border: resolvedPreviewColor ? `1px solid ${resolvedPreviewColor}40` : '1px solid var(--border-overlay-default)',
            }}
          >
            {icon ? (
              <ActivityIcon iconName={icon} size={24} />
            ) : (
              <Shapes size={22} className="text-content-disabled" />
            )}
          </div>
          <div className="min-w-0">
            <p className="item-name text-sm truncate">
              {name.trim() || 'Category name'}
            </p>
            <p className="text-xs text-content-muted">
              {ascendModule ? `Opens ${moduleLabel(ascendModule)}` : 'Not linked'}
            </p>
          </div>
        </div>

        <Input
          id="tt-act-name"
          label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Client work, Meditation, Spanish"
          maxLength={60}
          autoComplete="off"
          required
        />

        <FieldGroup id="tt-act-colour" label="Colour">
          <div className="flex flex-wrap gap-2">
            {AVAILABLE_ACTIVITY_COLORS.map((col) => {
              const isSelected = color === col.value;
              const displaySwatchColor = getActivityThemeColor(col.value, theme);
              return (
                <button
                  type="button"
                  key={col.value}
                  onClick={() => setColor(col.value)}
                  aria-pressed={isSelected}
                  className={`w-9 h-9 sm:w-7 sm:h-7 rounded-full border-2 transition-[border-color,opacity] cursor-pointer ${
                    isSelected ? 'border-content-primary shadow-sm' : 'border-transparent opacity-80 hover:opacity-100'
                  }`}
                  style={{ backgroundColor: displaySwatchColor }}
                  title={col.name}
                  aria-label={`Colour ${col.name}`}
                />
              );
            })}
          </div>
        </FieldGroup>

        <FieldGroup id="tt-act-icon" label="Icon">
          <div className="grid grid-cols-6 sm:grid-cols-8 gap-1.5 max-h-40 overflow-y-auto p-1 rounded-xl border border-overlay-subtle">
            {AVAILABLE_ACTIVITY_ICONS.map((ic) => {
              const isSelected = icon === ic;
              return (
                <button
                  type="button"
                  key={ic}
                  onClick={() => setIcon(ic)}
                  aria-label={`Icon ${ic}`}
                  aria-pressed={isSelected}
                  className={`min-h-11 sm:min-h-9 p-2 rounded-lg flex items-center justify-center transition-colors cursor-pointer border ${
                    isSelected
                      ? 'bg-primary-500/15 text-brand-text border-primary-500/40'
                      : 'border-transparent text-content-muted hover:text-content-secondary hover:bg-overlay-subtle'
                  }`}
                >
                  <ActivityIcon iconName={ic} size={18} />
                </button>
              );
            })}
          </div>
        </FieldGroup>

        <Select
          id="tt-act-module"
          label="Link to a section"
          optional
          hint="A block of this category gets a button that opens the section."
          value={ascendModule}
          onChange={(e) => setAscendModule(e.target.value)}
        >
          {MODULE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </Select>
      </Form>
    </Dialog>
  );
}
