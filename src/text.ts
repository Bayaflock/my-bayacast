// How long a text is for each network, and which parts of it are links.
const seg = new Intl.Segmenter('en', { granularity: 'grapheme' });
export const graphemes = (s: string): number => { let n = 0; for (const _ of seg.segment(s)) n++; return n; };
const LINK = /https?:\/\/[^\s<>"]+/g;
/** Points and brackets at the end of a sentence do not belong to a link. */
const trim = (u: string): string => { let v = u.replace(/[.,;:!?'"]+$/, ''); while (v.endsWith(')') && !v.includes('(')) v = v.slice(0, -1).replace(/[.,;:!?'"]+$/, ''); return v; };
export function length(network: string, s: string): number {
  // Mastodon counts every link as 23 characters, and only the first part of a name like @me@server.
  if (network === 'mastodon') s = s.replace(LINK, (u) => 'x'.repeat(23) + u.slice(trim(u).length)).replace(/(^|[^\w/])@(\w+)@[\w.-]+\w/g, '$1@$2');
  return graphemes(s);
}
export type Part = { start: number; end: number; link?: string; tag?: string; handle?: string };
const enc = new TextEncoder();
/** Bluesky wants the places in bytes, not in letters. */
export function parts(s: string): Part[] {
  const out: Part[] = [], at = (i: number): number => enc.encode(s.slice(0, i)).length, taken: [number, number][] = [];
  const add = (i: number, t: string, p: Omit<Part, 'start' | 'end'>): void => { if (taken.some(([a, b]) => i < b && i + t.length > a)) return; taken.push([i, i + t.length]); out.push({ start: at(i), end: at(i + t.length), ...p }); };
  for (const m of s.matchAll(LINK)) { const u = trim(m[0]); if (URL.canParse(u)) add(m.index, u, { link: u }); }
  for (const m of s.matchAll(/(^|[\s(])@([a-z0-9][a-z0-9.-]*\.[a-z]{2,})\b/gi)) add(m.index + m[1]!.length, `@${m[2]}`, { handle: m[2]!.toLowerCase() });
  for (const m of s.matchAll(/(^|\s)#([^\s#.,;:!?'"()]*[^\s#.,;:!?'"()\d][^\s#.,;:!?'"()]*)/gu)) if (graphemes(m[2]!) <= 64) add(m.index + m[1]!.length, `#${m[2]}`, { tag: m[2]! });
  return out.sort((a, b) => a.start - b.start);
}
