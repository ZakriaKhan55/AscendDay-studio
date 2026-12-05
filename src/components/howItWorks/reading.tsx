import { Fig, Gain, type HowItWorksGuide } from '@/components/ui/HowItWorks';
import { ptsText } from '@/lib/leagues/leagues';
import { READING_POINTS } from '@/lib/points/pointsConfig';
import { PAGES_PER_CHAPTER, READING_BONUS_COOLDOWN_DAYS, READING_BONUS_MIN_LOG_DAYS, READING_BONUS_MIN_SPAN_DAYS } from '@/lib/points/readingAwards';

/**
 * Reading Hub. Rules from lib/pointsConfig.ts READING_POINTS, lib/readingAwards.ts (finish bonus:
 * log days, span, cooldown), lib/bookUnits.ts (switch a book's unit; finished books keep theirs),
 * FinishBookDialog (key takeaway required), ReadingHub.tsx (tabs, Discover Library/Start, Daily habit switch),
 * lib/reading/readingWeekBars.ts (Last 7 days bars: 1 chapter = PAGES_PER_CHAPTER pages).
 */
export const readingGuide: HowItWorksGuide = {
  title: 'How the Reading Hub works',
  intro: 'Log what you read each day. Books move from Library to Reading to Finished.',
  steps: [
    {
      title: 'Reading',
      text: 'Books you’re reading now. Log progress in pages, or in chapters if you set the book that way. You can switch a book between the two in Edit book.',
    },
    { title: 'Library', text: 'Books you want to read. Start one and it moves to Reading.' },
    { title: 'Finished', text: 'Finish a book with its key takeaway. You can read it again any time: what you log earns daily points, but no second finish bonus.' },
    { title: 'Discover', text: 'A picked list of books. Save one to your Library or start it right away.' },
    { title: 'Daily habit', text: 'Turn on the Reading habit and it ticks itself on Habits on days you log reading.' },
  ],
  notes: [
    'Removing a book takes back its finish bonus and today’s points from it. Earlier days keep their points.',
    'The Reading habit earns no points and has no penalty.',
    'Tap Reorder to put your To read list, or the books you are reading, in your own order. A book you log goes to the top of Reading.',
    `In the chart, 1 chapter counts as ${PAGES_PER_CHAPTER} pages.`,
  ],
  points: [
    <>
      Every <Fig>{READING_POINTS.pagesPerPoint}</Fig> pages = <Gain>1 pt</Gain>; in a book counted in chapters, every chapter ={' '}
      <Gain>{ptsText(READING_POINTS.pointsPerChapter)}</Gain>. Up to <Fig>{ptsText(READING_POINTS.dailyCap)}</Fig> a day across all books.
    </>,
    <>
      Finishing a book gives <Gain>{ptsText(READING_POINTS.completionBonus, true)}</Gain> once, when you logged reading on{' '}
      <Fig>{READING_BONUS_MIN_LOG_DAYS}</Fig> separate days and the first was <Fig>{READING_BONUS_MIN_SPAN_DAYS}</Fig>+ days ago.
    </>,
    <>
      At most one finish bonus every <Fig>{READING_BONUS_COOLDOWN_DAYS}</Fig> days; a book finished sooner gets none.
    </>,
    'The pages Finish adds for you earn no page points.',
    <>
      Switching a book between pages and chapters (<Fig>1</Fig> chapter = <Fig>{PAGES_PER_CHAPTER}</Fig> pages) earns and takes no
      points. Reading the same pages again that day earns nothing.
    </>,
  ],
};
