import { Fig, Gain, type HowItWorksGuide } from '@/components/ui/HowItWorks';
import { ptsText } from '@/lib/leagues/leagues';
import { JOURNAL_POINTS } from '@/lib/points/pointsConfig';
import { MIN_JOURNAL_CONTENT_LENGTH } from '@/lib/items/journalRules';

/**
 * Journal. Rules from lib/pointsConfig.ts JOURNAL_POINTS (one entry a day, server-written),
 * lib/journalRules.ts MIN_JOURNAL_CONTENT_LENGTH, Journal.tsx (write today only, edit any entry's mood and notes, mood chart).
 */
export const journalGuide: HowItWorksGuide = {
  title: 'How the journal works',
  intro: 'One entry a day: a mood and a few lines.',
  steps: [
    { title: 'Write today', text: 'Pick a mood and write what’s on your mind. You can only write today’s entry. You can edit the mood and notes of any entry later; that never changes its day or its points.' },
    { title: 'Your mood', text: 'The mood chart shows how your days have been and how many days you wrote.' },
  ],
  notes: [
    'Deleting today’s entry takes its points back. Earlier days keep their points.',
    'Deleting an entry can break your streak and removes that day from your mood.',
  ],
  points: [
    <>
      Today’s entry with at least <Fig>{MIN_JOURNAL_CONTENT_LENGTH}</Fig> characters = <Gain>{ptsText(JOURNAL_POINTS.entryCompleted, true)}</Gain>,
      once a day.
    </>,
    'Editing an entry earns nothing extra.',
  ],
};
