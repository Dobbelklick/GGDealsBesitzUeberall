// ==UserScript==
// @name         GG.deals: Besitz über alle Plattformen
// @namespace    https://github.com/Dobbelklick/GGDealsBesitzUeberall
// @version      2.1.1
// @description  Graut auf GG.deals die Fassungen eines Spiels aus (oder blendet sie aus), die du schon auf einer anderen Plattform besitzt, z. B. die PS5-Fassung, wenn du das Spiel auf Steam hast.
// @homepageURL  https://github.com/Dobbelklick/GGDealsBesitzUeberall
// @supportURL   https://github.com/Dobbelklick/GGDealsBesitzUeberall/issues
// @downloadURL  https://raw.githubusercontent.com/Dobbelklick/GGDealsBesitzUeberall/main/gg-deals-besitz-ueberall.user.js
// @updateURL    https://raw.githubusercontent.com/Dobbelklick/GGDealsBesitzUeberall/main/gg-deals-besitz-ueberall.meta.js
// @match        https://gg.deals/*
// @run-at       document-end
// @inject-into  page
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @grant        GM_addValueChangeListener
// ==/UserScript==

/*
 * GG.deals führt jede Plattformfassung als eigenes Spiel (hades, hades-xbox-pc, hades-ps4-ps5,
 * hades-nintendo-switch) und merkt sich den Besitz je Fassung. Alle Fassungen tragen aber denselben
 * Titel plus Plattform ("Hades", "Hades PS4 & PS5"). Dieses Skript
 *   1. kennt deine Sammlung (mitgelieferter Stand, danach einmal am Tag die neuesten Einträge),
 *   2. vergleicht in allen Listen den Titel ohne Plattform mit deiner Sammlung,
 *   3. graut die Fassungen aus, die du so schon besitzt, oder blendet sie aus, und zeigt auf deren
 *      Spielseite einen Hinweis.
 * Spielseiten ruft es nie selbst ab. Öffnest du eine, merkt es sich deren Plattform-Reiter; die gehen
 * dem Titelvergleich vor. Die Daten bleiben im Speicher von Violentmonkey.
 */
(function () {
  'use strict';

  const CFG = {
    pageDelayMs: 10000,      // Abstand zwischen zwei Seiten der Sammlung; bei 4-7 s bremste GG.deals nach 60 Seiten
    jitterMs: 4000,          // zufälliger Zuschlag, damit die Abrufe nicht im Takt kommen
    autoSyncHours: 24,       // so oft liest das Skript die neuesten Einträge der Sammlung
    overlapMs: 3600000,      // so weit vor den letzten Abgleich liest es dabei zurück
    lockStaleMs: 20000,      // so lange gilt die Sperre eines anderen Tabs ohne Lebenszeichen
    maxPages: 1000,          // Sicherung gegen eine Endlosschleife beim Blättern
    partMaxMs: 3600000,      // so lange gilt eine halb gelesene Sammlung, danach beginnt sie bei Seite 1
  };
  // Mitgelieferter Stand der Sammlung: { stand: Zeitpunkt, spiele: [[slug, Titel], ...] } oder null.
  const SEED = /*SEED*/null/*SEED*/;
  const PREFIX = 'ggx';
  // Kennung dieses Browser-Tabs; bleibt über Seitenwechsel im selben Tab erhalten.
  const TAB_ID = sessionStorage.getItem(`${PREFIX}-tab`) || Math.random().toString(36).slice(2);
  sessionStorage.setItem(`${PREFIX}-tab`, TAB_ID);

  // ---------------------------------------------------------------------------
  // Speicher
  // ---------------------------------------------------------------------------

  const store = {
    get(key, fallback) {
      try {
        const v = GM_getValue(key);
        return v === undefined || v === null ? fallback : v;
      } catch (e) {
        return fallback;
      }
    },
    set(key, value) {
      GM_setValue(key, value);
    },
  };

  const META_DEFAULT = {
    mode: 'grau',        // 'grau' oder 'aus'
    lastSync: 0,         // Zeitpunkt des letzten vollständigen Abgleichs
    lastTry: 0,          // Zeitpunkt des letzten Versuchs; nach einem Fehler geht es erst am nächsten Tag weiter
    running: '',         // '', 'neu' oder 'ganz': läuft ein Abgleich (auch über einen Seitenwechsel hinweg)
    note: '',            // letzte Meldung (Fehler oder Hinweis)
    noteKind: '',        // '', 'fehler', 'pause'
    found: 0,            // seit dem letzten Abgleich auf Seiten entdeckte eigene Spiele, die hier noch fehlten
    widget: true,        // kleine Anzeige unten links
  };

  let owned = store.get('owned', {});     // slug -> Titel, nur Spiele
  let tabs = store.get('tabs', {});       // slug -> [[slug, Plattform], ...] aus den Reitern besuchter Spielseiten
  let meta = Object.assign({}, META_DEFAULT, store.get('meta', {}));
  let covered = new Map();                // slug -> [{ slug, label }] der besessenen Geschwister laut Reitern
  let byTitle = new Map();                // Titel ohne Plattform -> [{ slug, label }] der besessenen Fassungen

  if (SEED && store.get('seed', 0) < SEED.stand) {
    owned = Object.assign({}, owned, Object.fromEntries(SEED.spiele));
    meta.lastSync = Math.max(meta.lastSync, SEED.stand);
    store.set('owned', owned);
    store.set('meta', meta);
    store.set('seed', SEED.stand);
  }

  function saveMeta() {
    store.set('meta', meta);
  }

  function reloadFromStore() {
    owned = store.get('owned', {});
    tabs = store.get('tabs', {});
    meta = Object.assign({}, META_DEFAULT, store.get('meta', {}));
  }

  function saveTabs() {
    store.set('tabs', tabs);
  }

  // ---------------------------------------------------------------------------
  // Hilfen
  // ---------------------------------------------------------------------------

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fmt = (n) => Number(n).toLocaleString('de-DE');
  const uniq = (a) => [...new Set(a)];

  function slugFromHref(href) {
    const m = /\/game\/([^/?#]+)/.exec(href || '');
    if (!m) return null;
    try {
      return decodeURIComponent(m[1]);
    } catch (e) {
      return m[1];
    }
  }

  function dauer(ms) {
    const min = Math.round(ms / 60000);
    if (min < 1) return 'unter 1 Minute';
    if (min < 60) return `${min} Minute${min === 1 ? '' : 'n'}`;
    const h = Math.floor(min / 60);
    const rest = min % 60;
    return `${h} h ${rest} min`;
  }

  /** "heute 00:48", "gestern 21:10" oder "vor 3 Tagen" */
  function wann(t) {
    const d = new Date(t);
    const tage = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5);
    if (tage > 1) return `vor ${tage} Tagen`;
    return `${tage === 1 ? 'gestern' : 'heute'} ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`;
  }

  const isOld = (t) => Date.now() - t > CFG.autoSyncHours * 3600 * 1000;

  /** "Hades PS4 & PS5" -> ["hades", "PS4 & PS5"]; ohne Zusatz ist es die PC-Fassung. */
  const PLATFORM = /\s+(Nintendo Switch(?: 2)?|(?:Xbox|PS|PlayStation)(?: ?(?:One|Series|360|Original|[1-6]|Vita))?(?: & (?:(?:Xbox |PS)?(?:One|Series|360|[1-6])|PC))*)$/;
  function splitTitle(title) {
    const t = (title || '').trim();
    const m = PLATFORM.exec(t);
    const base = (m ? t.slice(0, m.index) : t).normalize('NFKD').toLowerCase()
      .replace(/[\u0300-\u036f\u2122\u00ae\u00a9'\u2019]/g, '').replace(/&/g, ' and ')
      .replace(/[^\p{L}\p{N}+]+/gu, ' ').trim();
    return [base, m ? m[1] : 'PC'];
  }

  /** Gäste bekommen guest-assets.js, Angemeldete user-assets.js. */
  function isLoggedIn() {
    if (document.querySelector('script[src*="/scripts/guest-assets.js"]')) return false;
    return !!document.querySelector('script[src*="/scripts/user-assets.js"], script[src*="/scripts/user.js"], ' +
      '#top-menu-link-notifications, a[href*="/logout"]');
  }

  class SyncError extends Error {
    constructor(kind, message) {
      super(message);
      this.kind = kind; // 'login', 'block', 'leer', 'http', 'stop'
    }
  }

  // ---------------------------------------------------------------------------
  // Seiten lesen
  // ---------------------------------------------------------------------------

  /** Plattform-Reiter einer Spielseite: [[slug, Beschriftung], ...] */
  function parseTabs(doc) {
    const out = [];
    doc.querySelectorAll('.platform-tabs-list a.platform-tab[href*="/game/"]').forEach((a) => {
      const slug = slugFromHref(a.getAttribute('href'));
      if (!slug || out.some((x) => x[0] === slug)) return;
      const label = ((a.querySelector('span') && a.querySelector('span').textContent) ||
        (a.getAttribute('aria-label') || '').replace(/^Platform:\s*/i, '') || '').trim();
      out.push([slug, label]);
    });
    return out;
  }

  /** Einträge einer Seite der Sammlung: [{ slug, title, game, added }]; game: Spiel statt DLC oder Paket. */
  function parseCollection(doc) {
    return [...doc.querySelectorAll('.list-items [data-container-game-id][data-game-name]')].map((el) => {
      const time = el.querySelector('.tag-time-added time[datetime]');
      return {
        slug: el.getAttribute('data-game-name'),
        title: el.getAttribute('data-game-title') || '',
        game: isGame(el),
        added: time ? Date.parse(time.getAttribute('datetime')) || 0 : 0,
      };
    });
  }

  function isGame(el) {
    const type = el.getAttribute('data-product-type');
    if (type) return type === 'Game';
    return !!el.querySelector(`a[href*="/game/${CSS.escape(el.getAttribute('data-game-name'))}/"]`);
  }

  function lastPageOf(doc) {
    let max = 1;
    doc.querySelectorAll('.pagination a[href*="page="], a[href*="page="][rel~="next"]').forEach((a) => {
      const m = /[?&]page=(\d+)/.exec(a.getAttribute('href') || '');
      if (m) max = Math.max(max, parseInt(m[1], 10));
    });
    return max;
  }

  /**
   * Wartet, bis der nächste Abruf erlaubt ist, und belegt den Platz danach. Der Zeitpunkt liegt im
   * gemeinsamen Speicher, damit der Abstand auch über Seitenwechsel und Tabs hinweg gilt.
   */
  async function waitTurn() {
    const max = CFG.pageDelayMs + CFG.jitterMs;           // Obergrenze, falls die Uhr verstellt wurde
    const wait = Math.min(store.get('nextAt', 0) - Date.now(), max);
    if (wait > 0) await sleepStoppable(wait);
    checkStop();
    store.set('nextAt', Date.now() + CFG.pageDelayMs + Math.random() * CFG.jitterMs);
  }

  async function fetchDoc(path) {
    await waitTurn();
    const r = await fetch(path, { credentials: 'same-origin', headers: { Accept: 'text/html' } });
    if (/^\/(\w\w\/)?login\/?$/.test(new URL(r.url).pathname)) {
      throw new SyncError('login', 'Du bist bei GG.deals nicht angemeldet. Bitte anmelden, dann erneut abgleichen.');
    }
    if (r.status === 403 || r.status === 429 || r.status === 503) {
      throw new SyncError('block', `GG.deals bremst gerade (HTTP ${r.status}). Dein bisheriger Stand gilt weiter.`);
    }
    if (!r.ok) throw new SyncError('http', `GG.deals antwortete mit HTTP ${r.status} auf ${path}.`);
    return new DOMParser().parseFromString(await r.text(), 'text/html');
  }

  // ---------------------------------------------------------------------------
  // Index: welche Fassungen sind über ein Geschwister schon im Besitz?
  // ---------------------------------------------------------------------------

  function buildIndex() {
    byTitle = new Map();
    for (const [slug, title] of Object.entries(owned)) {
      const [base, label] = splitTitle(title);
      if (!base) continue;
      if (!byTitle.has(base)) byTitle.set(base, []);
      byTitle.get(base).push({ slug, label });
    }
    covered = new Map();
    for (const list of Object.values(tabs)) {
      if (!Array.isArray(list) || list.length < 2) continue;
      const ownedHere = list.filter(([s]) => owned[s]);
      if (!ownedHere.length) continue;
      for (const [slug] of list) {
        if (owned[slug]) continue;
        const cur = covered.get(slug) || [];
        for (const [s, label] of ownedHere) {
          if (!cur.some((c) => c.slug === s)) cur.push({ slug: s, label: label || 'andere Fassung' });
        }
        covered.set(slug, cur);
      }
    }
  }

  /** Besessene andere Fassungen eines Spiels oder null. */
  function coverFor(slug, title) {
    if (!slug || owned[slug]) return null;
    if (covered.has(slug)) return covered.get(slug);
    if (tabs[slug]) return null;                          // Spielseite gesehen: keine besessene Fassung dabei
    return byTitle.get(splitTitle(title)[0]) || null;
  }

  // ---------------------------------------------------------------------------
  // Abgleich
  // ---------------------------------------------------------------------------

  let running = false;
  let stopRequested = false;
  let heartbeat = null;
  let leaving = false;              // Seite wird gerade verlassen: der Abbruch des Abrufs ist dann kein Fehler
  window.addEventListener('beforeunload', () => {
    leaving = true;
    setTimeout(() => { leaving = false; }, 5000);
  });
  let progress = { done: 0, total: 0 };

  function checkStop() {
    if (stopRequested) throw new SyncError('stop', 'Abgleich angehalten. Dein bisheriger Stand gilt weiter.');
  }

  async function sleepStoppable(ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      checkStop();
      await sleep(Math.min(500, end - Date.now()));
    }
  }

  function lockFree() {
    const l = store.get('lock', null);
    return !l || l.tab === TAB_ID || Date.now() - l.ts > CFG.lockStaleMs;
  }

  function takeLock() {
    store.set('lock', { tab: TAB_ID, ts: Date.now() });
  }

  function releaseLock() {
    const l = store.get('lock', null);
    if (l && l.tab === TAB_ID) store.set('lock', null);
  }

  /** art 'neu': nur die neuesten Einträge; 'ganz': die ganze Sammlung. */
  async function sync(art, auto) {
    if (running) return;
    if (!lockFree()) {
      if (!auto) {
        setNote('Ein anderer GG.deals-Tab gleicht gerade ab.', '');
        panel.show();
      }
      return;
    }
    running = true;
    takeLock();
    await sleep(400);                 // zwei Tabs, die gleichzeitig starten: nur einer behält die Sperre
    const l = store.get('lock', null);
    if (!l || l.tab !== TAB_ID) {
      running = false;
      return;
    }
    stopRequested = false;
    progress = { done: 0, total: 0 };
    heartbeat = setInterval(takeLock, 5000);
    meta.running = art;
    meta.lastTry = Date.now();
    meta.note = '';
    meta.noteKind = '';
    saveMeta();
    if (!auto) panel.show();
    try {
      const startedAt = Date.now();
      const neu = art === 'ganz' ? await readAll() : await readNewest();
      meta.lastSync = startedAt;
      meta.found = 0;
      const k = Object.keys(owned).length;
      setNote(auto ? '' : `Fertig. ${fmt(k)} Spiel${k === 1 ? '' : 'e'} in deiner Sammlung, ${fmt(neu)} davon neu.`, '');
    } catch (e) {
      const text = e instanceof SyncError ? e.message : `Unerwarteter Fehler: ${e && e.message ? e.message : e}`;
      if (!(e instanceof SyncError)) console.error('[GG.deals Besitz]', e);
      // Der tägliche Abgleich im Hintergrund stört nicht: am nächsten Tag versucht er es erneut.
      if (leaving) panel.status = '';
      else if (auto) console.info('[GG.deals Besitz]', text);
      else setNote(text, e.kind === 'stop' ? 'pause' : 'fehler');
    } finally {
      clearInterval(heartbeat);
      releaseLock();
      running = false;
      meta.running = leaving ? art : '';
      panel.status = '';
      saveMeta();
      buildIndex();
      apply();
      panel.render();
    }
  }

  /** Liest von vorn, bis die Einträge älter sind als der letzte Abgleich. Meist genügt eine Seite. */
  async function readNewest() {
    const until = meta.lastSync - CFG.overlapMs;
    let neu = 0;
    for (let page = 1; page <= CFG.maxPages; page++) {
      setStatus(`Neue Einträge der Sammlung lesen: Seite ${page} …`);
      const doc = await fetchDoc(`/collection/?page=${page}`);
      const items = parseCollection(doc);
      if (!items.length) {
        if (page === 1) emptyError(doc);
        break;
      }
      for (const it of items) {
        if (!it.game || owned[it.slug]) continue;
        owned[it.slug] = it.title;
        neu++;
      }
      store.set('owned', owned);
      const oldest = Math.min(...items.map((it) => it.added || Infinity));
      if (!(oldest > until) || oldest === Infinity || page >= lastPageOf(doc)) break;
    }
    return neu;
  }

  /** Liest die ganze Sammlung neu. Nur so verschwinden Spiele, die du dort entfernt hast. */
  async function readAll() {
    // Zwischenstand, damit ein Seitenwechsel nicht wieder bei Seite 1 beginnt.
    const saved = store.get('part', null);
    const part = saved && Date.now() - saved.ts < CFG.partMaxMs ? saved : { page: 1, last: 1, found: {} };
    for (; part.page <= Math.min(part.last, CFG.maxPages); part.page++) {
      progress = { done: part.page - 1, total: part.last };
      const rest = (part.last - part.page + 1) * (CFG.pageDelayMs + CFG.jitterMs / 2);
      setStatus(`Sammlung lesen: Seite ${fmt(part.page)}${part.last > 1 ? ` von ${fmt(part.last)}, noch etwa ${dauer(rest)}` : ''}.`);
      const doc = await fetchDoc(`/collection/?page=${part.page}`);
      const items = parseCollection(doc);
      if (!items.length) {
        if (part.page === 1) emptyError(doc);
        break;
      }
      for (const it of items) if (it.game) part.found[it.slug] = it.title;
      part.last = Math.max(part.last, lastPageOf(doc));
      store.set('part', { page: part.page + 1, last: part.last, found: part.found, ts: Date.now() });
    }
    const neu = Object.keys(part.found).filter((s) => !owned[s]).length;
    owned = part.found;
    store.set('owned', owned);
    store.set('part', null);
    return neu;
  }

  function emptyError(doc) {
    console.warn('[GG.deals Besitz] Sammlungsseite ohne erkannte Spiele. Titel:', doc.title,
      '\nAusschnitt:', doc.body ? doc.body.innerHTML.replace(/\s+/g, ' ').slice(0, 3000) : '-');
    throw new SyncError('leer', 'In deiner Sammlung habe ich keine Spiele gefunden. Ist sie leer, ' +
      'oder hat GG.deals die Sammlungsseite umgebaut? Details stehen in der Browser-Konsole.');
  }

  function stop() {
    if (!running) return;
    stopRequested = true;
    setStatus('Halte an …');
  }

  function setStatus(text) {
    panel.status = text;
    panel.render();
  }

  function setNote(text, kind) {
    meta.note = text;
    meta.noteKind = kind || '';
    panel.status = '';
  }

  // ---------------------------------------------------------------------------
  // Anzeige auf den Seiten
  // ---------------------------------------------------------------------------

  GM_addStyle(`
    .${PREFIX}-covered { position: relative; }
    /* Schleier in der Hintergrundfarbe der Seite statt Filter: so bleibt das Abzeichen farbig.
       GG.deals legt den Inhalt der Kacheln auf z-index 19-22, das Punktemenü auf 30. */
    .${PREFIX}-covered::after {
      content: ""; position: absolute; inset: 0; z-index: 25; pointer-events: none;
      background: var(--${PREFIX}-veil, rgba(240, 241, 245, .66)); transition: opacity .15s;
    }
    .${PREFIX}-covered:hover::after { opacity: 0; }
    html.${PREFIX}-aus .${PREFIX}-covered { display: none !important; }
    .${PREFIX}-badge {
      position: relative; z-index: 26; flex: none; align-self: center; display: inline-block;
      margin: 0 0 0 8px; padding: 0 7px; border-radius: 999px; width: auto;
      background: #1f7a4a; color: #fff; font-size: 11px; font-weight: 700; line-height: 18px;
      white-space: nowrap; max-width: 100%; overflow: hidden; text-overflow: ellipsis; vertical-align: middle;
    }
    .${PREFIX}-badge-float { position: absolute; top: 6px; left: 6px; margin: 0; }
    .platform-tab.${PREFIX}-tab-owned::after { content: "✓"; margin-left: 5px; font-weight: 700; color: #3ddc84; }
    #${PREFIX}-banner {
      margin: 10px 0; padding: 9px 13px; border-radius: 6px; background: #1f7a4a; color: #fff;
      font-size: 14px; font-weight: 600; line-height: 1.4;
    }
    #${PREFIX}-banner a { color: #fff; text-decoration: underline; }
    #${PREFIX}-panel {
      position: fixed; left: 16px; bottom: 16px; z-index: 2147483000; width: 360px; max-width: calc(100vw - 32px);
      box-sizing: border-box; padding: 12px 14px; border-radius: 8px; border: 1px solid #2f3642;
      background: #151920; color: #e6e9ee; box-shadow: 0 6px 24px rgba(0,0,0,.45);
      font: 13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    #${PREFIX}-panel[hidden], #${PREFIX}-widget[hidden] { display: none; }
    #${PREFIX}-widget {
      position: fixed; left: 16px; bottom: 16px; z-index: 2147483000; max-width: calc(100vw - 32px);
      box-sizing: border-box; padding: 6px 12px; border-radius: 999px; border: 1px solid #2f3642; cursor: pointer;
      background: #151920; color: #c3cad4; box-shadow: 0 3px 12px rgba(0,0,0,.35); text-align: left;
      font: 600 12px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    #${PREFIX}-widget::before {
      content: ""; display: inline-block; width: 8px; height: 8px; margin-right: 8px; border-radius: 50%; background: #6b7482;
    }
    #${PREFIX}-widget[data-kind="gut"]::before { background: #3ddc84; }
    #${PREFIX}-widget[data-kind="laeuft"]::before { background: #14a7d0; }
    #${PREFIX}-widget[data-kind="offen"] { background: #ffd479; border-color: #ffd479; color: #2a1f00; }
    #${PREFIX}-widget[data-kind="offen"]::before { background: #b34700; }
    #${PREFIX}-widget:hover { border-color: #14a7d0; }
    #${PREFIX}-widget:focus-visible { outline: 2px solid #14a7d0; outline-offset: 2px; }
    #${PREFIX}-panel .${PREFIX}-head { display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 14px; margin-bottom: 6px; }
    #${PREFIX}-panel .${PREFIX}-head span { flex: 1; }
    #${PREFIX}-panel .${PREFIX}-x {
      background: none; border: 0; color: #9aa3b0; font-size: 18px; line-height: 1; cursor: pointer; padding: 0 2px;
    }
    #${PREFIX}-panel .${PREFIX}-x:hover { color: #fff; }
    #${PREFIX}-panel p { margin: 0 0 8px; }
    #${PREFIX}-panel .${PREFIX}-stats { color: #9aa3b0; font-size: 12px; }
    #${PREFIX}-panel .${PREFIX}-fehler { color: #ff8a80; }
    #${PREFIX}-panel .${PREFIX}-pause { color: #ffd479; }
    #${PREFIX}-panel .${PREFIX}-bar { height: 4px; border-radius: 2px; background: #2f3642; margin: 0 0 8px; overflow: hidden; }
    #${PREFIX}-panel .${PREFIX}-bar i { display: block; height: 100%; background: #14a7d0; width: 0; transition: width .3s; }
    #${PREFIX}-panel .${PREFIX}-buttons { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
    #${PREFIX}-panel button.${PREFIX}-btn {
      font: inherit; font-weight: 600; cursor: pointer; border-radius: 5px; padding: 5px 10px;
      border: 1px solid #3a4250; background: transparent; color: #e6e9ee;
    }
    #${PREFIX}-panel button.${PREFIX}-btn:hover { border-color: #14a7d0; }
    #${PREFIX}-panel button.${PREFIX}-primary { background: #14a7d0; border-color: #14a7d0; color: #061219; }
    #${PREFIX}-panel button.${PREFIX}-primary:hover { background: #2bbce6; }
  `);

  function badgeText(cov) {
    return '✓ ' + uniq(cov.map((c) => c.label)).join(', ');
  }

  function badgeTitle(cov) {
    return 'Schon im Besitz als: ' + cov.map((c) => `${c.label} (${c.slug})`).join(', ');
  }

  function markItem(el) {
    const slug = el.getAttribute('data-game-name');
    const cov = !el.classList.contains('owned') && isGame(el) ? coverFor(slug, el.getAttribute('data-game-title')) : null;
    let badge = el.querySelector(`.${PREFIX}-badge`);
    if (!cov) {
      if (el.classList.contains(`${PREFIX}-covered`)) el.classList.remove(`${PREFIX}-covered`);
      if (badge) badge.remove();
      return;
    }
    if (!el.classList.contains(`${PREFIX}-covered`)) el.classList.add(`${PREFIX}-covered`);
    if (!badge) {
      badge = document.createElement('span');
      badge.className = `${PREFIX}-badge`;
      const titleRow = el.querySelector('.game-info-title-wrapper');
      const title = el.querySelector('.game-info-title, a.title');
      if (titleRow) {
        titleRow.appendChild(badge);
      } else if (title) {
        title.insertAdjacentElement('afterend', badge);
      } else {
        badge.classList.add(`${PREFIX}-badge-float`);
        el.prepend(badge);
      }
    }
    const text = badgeText(cov);
    if (badge.textContent !== text) badge.textContent = text;
    const title = badgeTitle(cov);
    if (badge.title !== title) badge.title = title;
  }

  function gamePage() {
    const slug = slugFromHref(location.pathname);
    if (!slug || !document.querySelector('.game-heading, .game-header-box')) return;
    const tabList = document.querySelector('.platform-tabs-list');

    // Nebenbei lernen: jede besuchte Spielseite liefert ihre Fassungen mit, auch „es gibt nur eine“.
    const list = parseTabs(document);
    if (JSON.stringify(tabs[slug]) !== JSON.stringify(list)) {
      tabs[slug] = list;
      saveTabs();
      buildIndex();
    }

    if (tabList) tabList.querySelectorAll('a.platform-tab').forEach((a) => {
      const s = slugFromHref(a.getAttribute('href'));
      const has = !!(s && owned[s]);
      if (a.classList.contains(`${PREFIX}-tab-owned`) !== has) a.classList.toggle(`${PREFIX}-tab-owned`, has);
      const t = has ? 'Diese Fassung besitzt du' : '';
      if (has && a.title !== t) a.title = t;
    });

    const cov = coverFor(slug, '');
    let banner = document.getElementById(`${PREFIX}-banner`);
    if (!cov) {
      if (banner) banner.remove();
      return;
    }
    if (!banner) {
      banner = document.createElement('div');
      banner.id = `${PREFIX}-banner`;
      const heading = document.querySelector('.game-heading');
      const header = document.querySelector('.game-header-box');
      if (heading && heading.parentElement) heading.parentElement.insertBefore(banner, heading);
      else if (header) header.insertAdjacentElement('afterend', banner);
      else return;
    }
    const key = JSON.stringify(cov);
    if (banner.dataset.key !== key) {
      banner.dataset.key = key;
      banner.textContent = '✓ Dieses Spiel besitzt du schon in einer anderen Fassung: ';
      cov.forEach((c, i) => {
        if (i) banner.append(', ');
        const a = document.createElement('a');
        a.href = `/game/${encodeURIComponent(c.slug)}/`;
        a.textContent = c.label;
        banner.append(a);
      });
    }
  }

  /** Schleierfarbe aus dem Seitenhintergrund, damit es im hellen und dunklen Design passt. */
  let veilFrom = '';
  function updateVeil() {
    const opaque = (el) => {
      const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(getComputedStyle(el).backgroundColor);
      return m && (m[4] === undefined || parseFloat(m[4]) > 0.5) ? m : null;
    };
    const m = opaque(document.body) || opaque(document.documentElement);
    const key = m ? m[0] : '';
    if (key === veilFrom) return;
    veilFrom = key;
    if (m) document.documentElement.style.setProperty(`--${PREFIX}-veil`, `rgba(${m[1]}, ${m[2]}, ${m[3]}, .66)`);
    else document.documentElement.style.removeProperty(`--${PREFIX}-veil`);
  }

  /** GG.deals hakt eigene Spiele in Listen selbst ab. Fehlt so eines hier, kam es seit dem letzten Abgleich dazu. */
  function learnOwned() {
    if (running) return;
    let n = 0;
    document.querySelectorAll('.owned[data-container-game-id][data-game-name]').forEach((el) => {
      const slug = el.getAttribute('data-game-name');
      const title = el.getAttribute('data-game-title');
      if (!slug || !title || owned[slug] || !isGame(el)) return;
      owned[slug] = title;
      n++;
    });
    if (!n) return;
    meta.found += n;
    store.set('owned', owned);
    saveMeta();
    buildIndex();
    panel.render();
  }

  function apply() {
    updateVeil();
    learnOwned();
    const wantAus = meta.mode === 'aus';
    if (document.documentElement.classList.contains(`${PREFIX}-aus`) !== wantAus) {
      document.documentElement.classList.toggle(`${PREFIX}-aus`, wantAus);
    }
    document.querySelectorAll('[data-container-game-id][data-game-name]').forEach(markItem);
    gamePage();
  }

  // ---------------------------------------------------------------------------
  // Bedienfeld
  // ---------------------------------------------------------------------------

  const panel = {
    el: null,
    status: '',
    closed: sessionStorage.getItem(`${PREFIX}-closed`) === '1',
    forced: false,

    show() {
      this.closed = false;
      this.forced = true;
      sessionStorage.removeItem(`${PREFIX}-closed`);
      this.render();
    },

    hide() {
      this.closed = true;
      this.forced = false;
      if (!running && meta.note) {             // gelesen: soll im nächsten Tab nicht wieder aufgehen
        meta.note = '';
        meta.noteKind = '';
        saveMeta();
      }
      sessionStorage.setItem(`${PREFIX}-closed`, '1');
      this.render();
    },

    wanted() {
      if (this.forced) return true;
      if (this.closed) return false;           // im Tab geschlossen: bleibt zu, bis du es über Widget oder Menü öffnest
      return !!(meta.note || (!meta.lastSync && isLoggedIn()));   // der tägliche Abgleich zeigt sich nur im Widget
    },

    /** Zustand für das Widget: [Art, Text]; Art 'gut', 'offen' (Abgleich nötig), 'laeuft' oder ''. */
    state() {
      if (running) return ['laeuft', 'Sammlung wird abgeglichen …'];
      if (!isLoggedIn()) return ['', 'Zum Abgleichen anmelden'];
      if (!meta.lastSync) return ['offen', 'Erster Abgleich nötig'];
      if (meta.found) {
        return ['offen', `${fmt(meta.found)} neue${meta.found === 1 ? 's Spiel' : ' Spiele'} entdeckt · bitte abgleichen`];
      }
      if (isOld(meta.lastSync)) return ['offen', `Abgleich fällig · zuletzt ${wann(meta.lastSync)}`];
      return ['gut', `Kein Abgleich nötig · zuletzt ${wann(meta.lastSync)}`];
    },

    /** Das Widget ändert die Seite nur, wenn sich etwas geändert hat; sonst liefe der Beobachter der Seite im Kreis. */
    renderWidget(panelOpen) {
      if (!this.pill) {
        this.pill = document.createElement('button');
        this.pill.type = 'button';
        this.pill.id = `${PREFIX}-widget`;
        this.pill.title = 'Besitz über alle Plattformen: Bedienfeld öffnen';
        this.pill.addEventListener('click', () => this.show());
        document.body.appendChild(this.pill);
      }
      const hidden = panelOpen || !meta.widget;
      if (this.pill.hidden !== hidden) this.pill.hidden = hidden;
      const [kind, text] = this.state();
      if (this.pill.dataset.kind !== kind) this.pill.dataset.kind = kind;
      if (this.pill.textContent !== text) this.pill.textContent = text;
    },

    build() {
      const el = document.createElement('div');
      el.id = `${PREFIX}-panel`;
      el.setAttribute('role', 'status');
      el.innerHTML = `
        <div class="${PREFIX}-head"><span>Besitz über alle Plattformen</span>
          <button class="${PREFIX}-x" type="button" title="Schließen" aria-label="Schließen">×</button></div>
        <div class="${PREFIX}-body"></div>
        <div class="${PREFIX}-buttons"></div>`;
      el.querySelector(`.${PREFIX}-x`).addEventListener('click', () => this.hide());
      document.body.appendChild(el);
      this.el = el;
    },

    button(label, handler, primary) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `${PREFIX}-btn` + (primary ? ` ${PREFIX}-primary` : '');
      b.textContent = label;
      b.addEventListener('click', handler);
      return b;
    },

    render() {
      if (!document.body) return;
      if (!this.el) this.build();
      const show = this.wanted();
      this.el.hidden = !show;
      this.renderWidget(show);
      if (!show) return;

      const body = this.el.querySelector(`.${PREFIX}-body`);
      body.textContent = '';
      const p = (text, cls) => {
        const e = document.createElement('p');
        e.textContent = text;
        if (cls) e.className = cls;
        body.appendChild(e);
      };

      if (running) {
        p(this.status || 'Gleiche ab …');
        if (progress.total > 1) {
          const bar = document.createElement('div');
          bar.className = `${PREFIX}-bar`;
          const i = document.createElement('i');
          i.style.width = `${Math.round((progress.done / progress.total) * 100)}%`;
          bar.appendChild(i);
          body.appendChild(bar);
        }
      } else if (meta.note) {
        p(meta.note, meta.noteKind ? `${PREFIX}-${meta.noteKind}` : '');
      } else if (!meta.lastSync && !isLoggedIn()) {
        p('Melde dich bei GG.deals an; dann kann das Skript deine Sammlung lesen.');
      } else if (!meta.lastSync) {
        p('GG.deals merkt sich den Besitz je Plattformfassung. Dieses Skript liest einmal deine Sammlung und graut ' +
          'danach die Fassungen aus, die du schon auf einer anderen Plattform hast.');
        p('Das Lesen dauert etwa 12 Sekunden je 48 Einträge. Du kannst dabei weiter surfen; ' +
          'beim nächsten Seitenaufruf geht es weiter.');
      } else {
        const [kind, text] = this.state();
        p(`${text}.`, kind === 'offen' ? `${PREFIX}-pause` : '');
      }

      const nOwned = Object.keys(owned).length;
      if (nOwned) {
        const stats = `${fmt(nOwned)} Spiel${nOwned === 1 ? '' : 'e'} in der Sammlung` +
          (meta.lastSync ? ` · zuletzt abgeglichen ${new Date(meta.lastSync).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}` : '');
        p(stats, `${PREFIX}-stats`);
      }

      const buttons = this.el.querySelector(`.${PREFIX}-buttons`);
      buttons.textContent = '';
      if (running) {
        buttons.appendChild(this.button('Anhalten', stop));
      } else {
        buttons.appendChild(this.button(meta.lastSync ? 'Neue Spiele abgleichen' : 'Jetzt abgleichen',
          () => sync(meta.lastSync ? 'neu' : 'ganz'), true));
      }
      buttons.appendChild(this.button(meta.mode === 'aus' ? 'Ausgrauen statt ausblenden' : 'Ausblenden statt ausgrauen', toggleMode));
    },
  };

  function toggleMode() {
    meta.mode = meta.mode === 'aus' ? 'grau' : 'aus';
    saveMeta();
    apply();
    panel.render();
  }

  function toggleWidget() {
    meta.widget = !meta.widget;
    saveMeta();
    panel.render();
  }

  function resetAll() {
    if (running) stop();
    if (!confirm('Gespeicherte Sammlung und Fassungen löschen? Danach ist ein neuer Abgleich nötig.')) return;
    owned = {};
    tabs = {};
    meta = Object.assign({}, META_DEFAULT, { mode: meta.mode, widget: meta.widget });
    store.set('owned', owned);
    saveTabs();
    store.set('lock', null);
    store.set('part', null);
    store.set('seed', SEED ? SEED.stand : 0);        // sonst käme der mitgelieferte Stand sofort zurück
    saveMeta();
    buildIndex();
    apply();
    panel.show();
  }

  // ---------------------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------------------

  GM_registerMenuCommand('Neue Spiele abgleichen', () => sync(meta.lastSync ? 'neu' : 'ganz'));
  GM_registerMenuCommand('Sammlung ganz neu einlesen', () => sync('ganz'));
  GM_registerMenuCommand('Anhalten', stop);
  GM_registerMenuCommand('Ausgrauen / ausblenden umschalten', toggleMode);
  GM_registerMenuCommand('Status zeigen', () => panel.show());
  GM_registerMenuCommand('Widget anzeigen / verstecken', toggleWidget);
  GM_registerMenuCommand('Gespeicherte Daten löschen', resetAll);

  // Andere Tabs schreiben in denselben Speicher: deren Ergebnis hier übernehmen.
  if (typeof GM_addValueChangeListener === 'function') {
    const onChange = (name, oldValue, newValue, remote) => {
      if (!remote || running) return;
      reloadFromStore();
      buildIndex();
      apply();
      panel.render();
    };
    GM_addValueChangeListener('owned', onChange);
    GM_addValueChangeListener('tabs', onChange);
    GM_addValueChangeListener('meta', onChange);
  }

  buildIndex();
  apply();

  let scheduled = null;
  new MutationObserver(() => {
    if (scheduled) return;
    scheduled = setTimeout(() => {
      scheduled = null;
      apply();
    }, 150);
  }).observe(document.body, { childList: true, subtree: true });
  // Wechsel zwischen hellem und dunklem Design
  new MutationObserver(updateVeil).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
  new MutationObserver(updateVeil).observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme'] });

  function autoStart() {
    if (running || !isLoggedIn() || !lockFree()) return;
    if (meta.running) sync(meta.running, meta.running === 'neu');          // nach einem Seitenwechsel weitermachen
    else if (meta.lastSync && isOld(meta.lastSync) && isOld(meta.lastTry)) sync('neu', true);
  }

  autoStart();
  setInterval(() => {
    autoStart();
    if (panel.el) panel.renderWidget(!panel.el.hidden);
  }, 30000);
  panel.render();
})();
