/** Number wording shared by the public pages (numbers themselves always come from the app's code). */

/** "1–3", or "2" when every value is the same. */
export const range = (values: number[]) => {
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  return lo === hi ? `${lo}` : `${lo}–${hi}`;
};

/** A loss range: "−1 to −3", or "−2" when every value is the same. */
export const negRange = (values: number[]) => {
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  return lo === hi ? `−${lo}` : `−${lo} to −${hi}`;
};

/** "1 point", "5 points", "1–3 points". */
export const pts = (n: number | string) => `${n} ${n === 1 || n === '1' ? 'point' : 'points'}`;

/** A multiplier: 2 → "×2", the one notation on every public page. */
export const times = (m: number) => `×${m}`;

/** 5000 → "5,000". */
export const fmt = (n: number) => n.toLocaleString('en-US');

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

/** 9 → "nine" (digits above twelve), for counts read from code inside running text. */
export const countWord = (n: number) => WORDS[n] ?? `${n}`;
