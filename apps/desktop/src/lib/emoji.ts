import iamcal from "emojibase-data/en/shortcodes/iamcal.json";

// iamcal shortcodes are the set Slack uses. Map: hexcode ("1F468-200D-1F4BB") -> shortcode(s).
const BY_NAME: Map<string, string> = (() => {
  const m = new Map<string, string>();
  for (const [hex, names] of Object.entries(iamcal as Record<string, string | string[]>)) {
    for (const n of Array.isArray(names) ? names : [names]) if (!m.has(n)) m.set(n, hex);
  }
  return m;
})();

const SKIN_TONES: Record<string, string> = { "2": "\u{1F3FB}", "3": "\u{1F3FC}", "4": "\u{1F3FD}", "5": "\u{1F3FE}", "6": "\u{1F3FF}" };

/** Shortcode body (without colons) + optional skin tone digit (2-6) -> unicode, or null if unknown. */
export function emojiFor(name: string, skin?: string): string | null {
  const hex = BY_NAME.get(name.toLowerCase());
  if (!hex) return null;
  let s = String.fromCodePoint(...hex.split("-").map((h) => parseInt(h, 16)));
  const tone = skin ? SKIN_TONES[skin] : undefined;
  if (tone) s = s.replace(/️/g, "") + tone;
  else if (s.length === 1) s += "️"; // BMP symbols (heart, check mark...) -> emoji presentation
  return s;
}
