import { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { WeeklyGoalItem } from '@/types';
import { Dialog, FieldErrorBubble } from '@/components/ui/primitives';
import { toUserMessage } from '@/lib/app/userMessage';
import { formatAmount, isLinkedGoal } from './weekMeta';

export interface UnfinishedGoal {
  weekKey: string;
  goal: WeeklyGoalItem;
  /** "habit", "book", "skill": the goal's linked item was deleted, so it carries over as a goal the user updates. */
  deletedLink?: string;
}

/**
 * Goals left unfinished in the last few weeks, shown on the current week only: carry each one
 * into this week or dismiss it. A manual goal with progress asks whether to resume it.
 */
export function CarryOverCard({
  items,
  labelFor,
  onCarry,
  onDismiss,
}: {
  items: UnfinishedGoal[];
  /** "last week" or the week's dates. */
  labelFor: (weekKey: string) => string;
  onCarry: (item: UnfinishedGoal, resumeProgress?: boolean) => void;
  /** Throws with a user-facing message when the store refuses. */
  onDismiss: (item: UnfinishedGoal) => void;
}) {
  const [resumePrompt, setResumePrompt] = useState<UnfinishedGoal | null>(null);
  const [dismissing, setDismissing] = useState<UnfinishedGoal | null>(null);
  const [dismissError, setDismissError] = useState<string | null>(null);
  const askDismiss = (item: UnfinishedGoal | null) => {
    setDismissError(null);
    setDismissing(item);
  };

  // A carried or dismissed goal's row leaves with the button that had focus (or that opened the
  // dialog), so focus would fall to the page: it goes to the next row's Carry over, and after the
  // last one to the first control after this card. Only when focus was really lost.
  const idPrefix = useId();
  const rowId = (item: UnfinishedGoal) => `${idPrefix}-${item.weekKey}-${item.goal.id}`;
  const sectionRef = useRef<HTMLElement>(null);
  const leaving = useRef<{ row: string; index: number; after: Element | null } | null>(null);
  const noteLeaving = (item: UnfinishedGoal) => {
    const index = items.findIndex((i) => rowId(i) === rowId(item));
    if (index !== -1) leaving.current = { row: rowId(item), index, after: sectionRef.current?.nextElementSibling ?? null };
  };
  useEffect(() => {
    const was = leaving.current;
    // Waits until the dialog is closed and the row is really gone.
    if (!was || resumePrompt || dismissing || items.some((i) => rowId(i) === was.row)) return;
    leaving.current = null;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const next = items[Math.min(was.index, items.length - 1)];
    const target = next
      ? document.getElementById(`${rowId(next)}-carry`)
      : was.after?.isConnected
        ? was.after.querySelector<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled])')
        : null;
    target?.focus();
  });

  const carry = (item: UnfinishedGoal) => {
    const g = item.goal;
    const hasManualProgress = !isLinkedGoal(g) && (g.targetValue || 1) > 1 && (g.manualProgress || 0) > 0;
    if (hasManualProgress) setResumePrompt(item);
    else {
      noteLeaving(item);
      onCarry(item);
    }
  };

  const prompt = resumePrompt?.goal;
  const promptUnit = prompt?.unit || 'times';

  return (
    <>
      {/* The dialogs stay mounted when the list empties, so they play their exit. */}
      {items.length > 0 && (
        <section ref={sectionRef} className="card space-y-3 p-5" aria-label="Unfinished goals">
          <div>
            <h2 className="section-title">Unfinished goals</h2>
            <p className="mt-0.5 text-xs text-content-muted">
              {items.length === 1 ? 'One goal' : `${items.length} goals`} from recent weeks. Carry into this week or let go.
            </p>
          </div>
          <div className="divide-y divide-overlay-subtle">
            {items.map((item) => (
              <div key={`${item.weekKey}-${item.goal.id}`} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1">
                  <p className="item-name text-sm break-words">{item.goal.title}</p>
                  <p className="text-xs text-content-muted">
                    From {labelFor(item.weekKey)} · <span className="capitalize">{item.goal.priority}</span> priority
                  </p>
                  {item.deletedLink && (
                    <p className="text-xs text-content-muted">Linked {item.deletedLink} was deleted, so it carries over as a goal you update yourself.</p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button id={`${rowId(item)}-dismiss`} type="button" onClick={() => askDismiss(item)} className="btn-secondary px-3 py-1.5 text-xs">
                    Dismiss
                  </button>
                  <button id={`${rowId(item)}-carry`} type="button" onClick={() => carry(item)} className="btn-primary gap-1 px-3 py-1.5 text-xs">
                    Carry over <ArrowRight size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <Dialog
        open={Boolean(resumePrompt)}
        onClose={() => setResumePrompt(null)}
        title="Carry over goal"
        description={prompt ? `“${prompt.title}” reached ${prompt.manualProgress || 0} of ${formatAmount(prompt.targetValue || 1, promptUnit)}.` : undefined}
        footer={
          <>
            <button
              type="button"
              onClick={() => {
                if (resumePrompt) {
                  noteLeaving(resumePrompt);
                  onCarry(resumePrompt, false);
                }
                setResumePrompt(null);
              }}
              className="btn-secondary"
            >
              Start from 0
            </button>
            <button
              type="button"
              onClick={() => {
                if (resumePrompt) {
                  noteLeaving(resumePrompt);
                  onCarry(resumePrompt, true);
                }
                setResumePrompt(null);
              }}
              className="btn-primary"
            >
              Keep progress
            </button>
          </>
        }
      >
        {null}
      </Dialog>

      {/* Not a delete: the goal stays in its week, so a neutral confirm (no trash icon, no "Deleting…"). */}
      <Dialog
        open={Boolean(dismissing)}
        onClose={() => askDismiss(null)}
        title="Dismiss goal?"
        description={dismissing ? `“${dismissing.goal.title}” stays in ${labelFor(dismissing.weekKey)} as it was, and won’t be suggested again.` : undefined}
        footer={
          <>
            <button type="button" onClick={() => askDismiss(null)} className="btn-secondary">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                if (!dismissing) return;
                try {
                  onDismiss(dismissing);
                  noteLeaving(dismissing);
                  askDismiss(null);
                } catch (err) {
                  setDismissError(toUserMessage(err, 'Couldn’t dismiss the goal. Try again.'));
                }
              }}
              className="btn-primary"
            >
              Dismiss
            </button>
          </>
        }
      >
        {dismissError ? <FieldErrorBubble message={dismissError} attached={false} /> : null}
      </Dialog>
    </>
  );
}
