// Languages (Settings > Language): English, as the page is written, Japanese, or a dictionary module
// with the same keys as JA below: Simplified Chinese (i18n-zh.js), Spanish (i18n-es.js), European
// Portuguese (i18n-pt.js), Brazilian Portuguese (i18n-pt-BR.js), French (i18n-fr.js), German
// (i18n-de.js) and Russian (i18n-ru.js).
//
// In Japanese, the page's words are swapped as they appear, so the rest of the site stays written
// in English and needs no changes for it:
//  - elements with data-i18n="key" get JA_HTML[key] in place of their HTML (sentences with bold
//    words or links in them, whose order changes in Japanese);
//  - every other text node, and title / aria-label / placeholder, is looked up whole in JA (trimmed),
//    then tried against PATTERNS (words around a number or a name);
//  - a MutationObserver does the same for whatever the scripts add or change later.
// Anything inside translate="no" (names, songs, the changelog) is left alone. t() is the same
// lookup for scripts that build text that never touches the page (a download's file name, a tip).
// English does nothing at all. Changing the language reloads the page.
//
// Imported first by index.html's module, so this runs before the page's own code picks up its
// elements (the data-i18n swaps replace their contents).

const KEY = "uma-lang";
export const LANGS = { en: "English", ja: "日本語", zh: "简体中文", es: "Español", pt: "Português (Portugal)", "pt-BR": "Português (Brasil)",
                       fr: "Français", de: "Deutsch", ru: "Русский" };
// The locale for dates in each language.
export const LOCALE = { en: "en-GB", ja: "ja-JP", zh: "zh-CN", es: "es-ES", pt: "pt-PT", "pt-BR": "pt-BR", fr: "fr-FR", de: "de-DE", ru: "ru-RU" };

function saved() {
  try { return localStorage.getItem(KEY); } catch { return null; }
}
// What's saved, else the browser's language if it's one of these (Portuguese from Brazil gets pt-BR,
// any other Portuguese pt), else English.
export const lang = (() => {
  const s = saved();
  if (s && s in LANGS) return s;
  const nav = navigator.language || "";
  if (/^pt-BR\b/i.test(nav)) return "pt-BR";
  const m = nav.match(/^(ja|zh|es|pt|fr|de|ru)\b/i);
  return m ? m[1].toLowerCase() : "en";
})();
export function setLang(code) {
  if (!(code in LANGS) || code === lang) return;
  try { localStorage.setItem(KEY, code); } catch {}
  location.reload();
}

// The dictionary in use: Japanese here, the others from their own module (only fetched for that language).
const MODULES = {
  ja: () => import("./i18n-ja.js?v=41fd59f9"),
  zh: () => import("./i18n-zh.js?v=ccdea479"),
  es: () => import("./i18n-es.js?v=07711a8d"),
  pt: () => import("./i18n-pt.js?v=9a583406"),
  "pt-BR": () => import("./i18n-pt-BR.js?v=bec798a1"),
  fr: () => import("./i18n-fr.js?v=c0dd8358"),
  de: () => import("./i18n-de.js?v=63bc76ee"),
  ru: () => import("./i18n-ru.js?v=dddabd95"),
};
const other = lang !== "en" && MODULES[lang] ? await MODULES[lang]() : null;
const DICT = other ? { words: other.WORDS, html: other.HTML, patterns: other.PATTERNS } : { words: {}, html: {}, patterns: [] };
// The PC/Android app adds its own UI strings. (A variable, so build.mjs doesn't try to stamp a file the site hasn't got.)
if (window.UMADLE_APP && lang !== "en") {
  const APP_WORDS = "./app/i18n-app.js";
  try {
    const app = await import(APP_WORDS);
    Object.assign(DICT.words, app.WORDS[lang]);
    DICT.patterns = [...(app.PATTERNS[lang] ?? []), ...DICT.patterns];
  } catch {}
}
function lookup(s) {
  const key = s.trim();
  if (!key || !/[A-Za-z]/.test(key)) return null;
  const hit = DICT.words[key];
  if (hit !== undefined) return s.replace(key, hit);
  for (const [re, to] of DICT.patterns) if (re.test(key)) return s.replace(key, key.replace(re, to));
  return null;
}
// The translation of an English string the page shows (or the string itself, in English or if unknown).
export function t(s) {
  return lang !== "en" ? lookup(s) ?? s : s;
}

const ATTRS = ["title", "aria-label", "placeholder"];
const SKIP = "script, style, textarea, [translate=no], #changelog ul:not([data-changelog-copy]) li:not(:has(a[data-changelog-link]))";
const lastText = new WeakMap(), lastAttr = new WeakMap();
function translateText(node) {
  const p = node.parentElement;
  if (!p || p.closest(SKIP) || node.data === lastText.get(node)) return;
  const next = lookup(node.data);
  if (next !== null && next !== node.data) { lastText.set(node, next); node.data = next; }
}
const SKIP_ATTRS = "[translate=no], #changelog ul";
function translateAttr(el, a) {
  if (el.closest(SKIP_ATTRS)) return;
  const v = el.getAttribute(a);
  if (v === null) return;
  const seen = lastAttr.get(el);
  if (seen?.[a] === v) return;
  const next = lookup(v);
  if (next !== null && next !== v) {
    if (seen) seen[a] = next; else lastAttr.set(el, { [a]: next });
    el.setAttribute(a, next);
  }
}
function translateAttrs(el) {
  if (el.closest(SKIP_ATTRS)) return;
  for (const a of ATTRS) translateAttr(el, a);
}
function translateTree(root) {
  if (root.nodeType === Node.TEXT_NODE) return translateText(root);
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  if (root.matches(SKIP)) return translateAttrs(root);
  for (const el of [root, ...root.querySelectorAll("[data-i18n]")]) {
    const html = el.dataset?.i18n && DICT.html[el.dataset.i18n];
    if (html && el.dataset.i18nDone !== "1") { el.innerHTML = html; el.dataset.i18nDone = "1"; }
  }
  translateAttrs(root);
  for (const el of root.querySelectorAll("[title], [aria-label], [placeholder]")) translateAttrs(el);
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) translateText(n);
}

if (lang !== "en") {
  document.documentElement.lang = lang === "zh" ? "zh-CN" : lang;
  document.documentElement.classList.add("lang-" + lang);
  translateTree(document.body);
  const mo = new MutationObserver(list => {
    for (const m of list) {
      if (m.type === "characterData") translateText(m.target);
      else if (m.type === "attributes") translateAttr(m.target, m.attributeName);
      else for (const n of m.addedNodes) translateTree(n);
    }
    mo.takeRecords(); // discard mutations made by our own translations so they never re-trigger
  });
  mo.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}
