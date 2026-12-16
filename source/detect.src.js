// Works out which language a short chat message is in. Two small offline detectors and the
// browser's own guess vote, with a nudge towards what the chat is usually written in.
import { eld } from 'eld/medium';
import { detectAll } from 'tinyld';

const COMMON = new Set(['en', 'es', 'pt', 'fr', 'de', 'it', 'ru', 'ar', 'tr', 'fa', 'id', 'hi', 'zh', 'uk']);
const TRADITIONAL = /[們這個嗎來時說對會學國過還沒麼樣點開關見買賣錢謝請問題話電車長門間難讓認識愛聽寫讀書號與無]/;

// One-word messages too short for statistics.
const WORDS = {
  en: /\b(hello|hi|hey|yes|thanks|thank|please|the|you|is|are)\b/i,
  fr: /\b(merci|bonjour|salut|oui|bonsoir)\b/i,
  es: /\b(hola|gracias|buenos|buenas)\b/i,
  pt: /\b(bom dia|boa tarde|boa noite|obrigad[oa]|oi)\b/i,
  it: /\b(ciao|grazie|buongiorno|prego)\b/i,
  de: /\b(danke|hallo|bitte|ja|nein)\b/i,
  tr: /\b(selam|naber|merhaba|evet|tamam)\b/i,
  id: /\b(terima kasih|selamat|makasih)\b/i,
};

// Returns { iso, sure } or null when there is nothing to translate.
export function detect(text, { browser, browserSure, usual = [] } = {}) {
  const plain = text.replace(/https?:\/\/\S+|www\.\S+|[@#]\w+/g, ' ').replace(/[^\p{L}\p{M}\s'’]/gu, ' ').trim();
  if (!/\p{L}/u.test(plain)) return null;
  if (/^\p{Script=Latin}{1,3}$/u.test(plain)) return null; // "ok", "lol", "haha"-style fragments

  const votes = new Map();
  const add = (iso, n) => {
    if (iso === 'no') iso = 'nb';
    if (iso) votes.set(iso, (votes.get(iso) || 0) + n);
  };

  const scores = Object.entries(eld.detect(plain).getScores()).sort((a, b) => b[1] - a[1]);
  const top = scores[0]?.[1] || 1;
  for (const [iso, score] of scores.slice(0, 6)) {
    const n = (score / top) ** 4;
    add(iso, n);
    if (iso === 'ms') add('id', n); // this detector has one entry for Malay and Indonesian
  }
  for (const { lang, accuracy } of detectAll(plain).slice(0, 4)) add(lang, Math.sqrt(accuracy));
  if (browser) add(browser === 'zh-Hant' ? 'zh' : browser, browserSure ? 1.2 : 0.25);
  for (const [iso, words] of Object.entries(WORDS)) if (words.test(plain)) add(iso, 1.5);
  if (!votes.size) return usual[0] ? { iso: usual[0], sure: false } : null;
  for (const iso of votes.keys()) if (COMMON.has(iso)) add(iso, 0.15);
  usual.slice(0, 2).forEach((iso, i) => { if (votes.has(iso)) add(iso, i ? 0.15 : 0.35); });

  const ranked = [...votes].sort((a, b) => b[1] - a[1]);
  const [iso, best] = ranked[0];
  return {
    iso: iso === 'zh' && TRADITIONAL.test(plain) ? 'zh-Hant' : iso,
    sure: plain.length >= 12 && best - (ranked[1]?.[1] || 0) > 0.4,
  };
}
