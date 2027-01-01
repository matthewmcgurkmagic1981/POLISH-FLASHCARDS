/* Shared by index.html and progress.html.
   Progress: loading, saving, recovery, export and restore of review results.
   Content:  loading the newest cards.js / progress-data.js, with an offline copy.

   Rules this file must keep:
   - Card results are stored by card id. Never rename an id in cards.js.
   - Never write saved progress without first re-reading what is stored.
   - Never discard a save that cannot be read: keep a copy of it. */
"use strict";

const Progress = (() => {
  const KEY = "road-to-poland-fiszki-v2";
  const OLD_KEY = "road-to-poland-flashcards-v1";
  const UNREADABLE = "road-to-poland-unreadable-";
  const MIRROR_DB = "road-to-poland-local-backup-v1";
  const MIRROR_STORE = "snapshots";

  // Ids used for a few days in December 2026, then renamed (same Polish text).
  const RENAMED = {
    "dec08-try-on": "clothes-shop-4", "dec13-looking-reflexive": "clothes-shop-3",
    "dec13-black": "colour-1", "dec13-white": "colour-2",
    "dec13-blue": "colour-3", "dec13-pink": "colour-4"
  };

  const isObject = x => !!x && typeof x === "object" && !Array.isArray(x);
  const copy = x => JSON.parse(JSON.stringify(x));
  const empty = () => ({ v: 2, reviews: {}, focus: [], session: null });
  const countSeen = s => Object.values(s.reviews).filter(r => r.seen).length;

  let state = empty();
  let writeFailed = false;
  let stored = Promise.resolve();

  function validReview(r) {
    return isObject(r) && Number.isInteger(r.tier) && r.tier >= 1 && r.tier <= 4;
  }
  function validSession(s) {
    return isObject(s) && [1, 2, 3].includes(s.tier) && Array.isArray(s.ids) &&
      s.ids.every(id => typeof id === "string") &&
      Number.isInteger(s.pos) && s.pos >= 0 && s.pos < s.ids.length;
  }
  // session.resume: a review paused by the version published on 1 January 2027; it is continued, not lost.
  function cleanSession(s) {
    if (!validSession(s)) return null;
    return { ...s, known: Number(s.known) || 0, missed: Number(s.missed) || 0, resume: cleanSession(s.resume) };
  }
  // Keeps every readable part. damaged=true means something could not be kept.
  function clean(x) {
    if (!isObject(x) || !isObject(x.reviews)) return { state: null, damaged: true };
    const out = { ...x, v: 2, reviews: {}, focus: [], session: null };
    let damaged = x.v !== 2;
    for (const [id, r] of Object.entries(x.reviews)) {
      if (validReview(r)) out.reviews[id] = r; else damaged = true;
    }
    if (Array.isArray(x.focus)) out.focus = x.focus.filter(id => typeof id === "string");
    else damaged = true;
    out.session = cleanSession(x.session);
    return { state: out, damaged };
  }
  function parse(raw) {
    if (!raw) return { state: null, damaged: false };
    try { return clean(JSON.parse(raw)); } catch (e) { return { state: null, damaged: true }; }
  }
  // First version of the app: {"card-id": "known" | "again"}
  function fromOldFormat(x) {
    const reviews = {};
    if (!isObject(x)) return reviews;
    for (const [oldId, r] of Object.entries(x)) {
      if (r !== "known" && r !== "again") continue;
      const id = RENAMED[oldId] || oldId;
      if (reviews[id] && oldId !== id) continue;
      reviews[id] = { tier: r === "known" ? 2 : 1, seen: true, missed: r === "again", due: 0 };
    }
    return reviews;
  }
  // Adds results that are missing, or strictly newer. Never lowers or removes anything else.
  function merge(target, reviews) {
    let added = 0, updated = 0;
    for (const [id, r] of Object.entries(reviews)) {
      const mine = target.reviews[id];
      if (!mine) { target.reviews[id] = r; if (r.seen) added++; }
      else if ((r.at || 0) > (mine.at || 0)) { target.reviews[id] = r; updated++; }
    }
    return { added, updated };
  }

  function unreadableKeys() {
    try { return Object.keys(localStorage).filter(k => k.startsWith(UNREADABLE)); } catch (e) { return []; }
  }
  function keepUnreadable(raw) {
    if (unreadableKeys().some(k => localStorage.getItem(k) === raw)) return;
    localStorage.setItem(UNREADABLE + Date.now(), raw);
  }

  /* Second on-device copy. Same browser storage area, so it protects against a
     damaged main save, not against the browser deleting the site's data. */
  function openMirror() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(Error("IndexedDB unavailable"));
      const q = indexedDB.open(MIRROR_DB, 1);
      q.onupgradeneeded = () => q.result.createObjectStore(MIRROR_STORE);
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
    });
  }
  async function readMirror() {
    const db = await openMirror();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(MIRROR_STORE, "readonly");
      const q = tx.objectStore(MIRROR_STORE).get(KEY);
      q.onsuccess = () => resolve(isObject(q.result) ? clean(q.result).state : null);
      tx.oncomplete = () => db.close();
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    });
  }
  async function writeMirror(snapshot) {
    const db = await openMirror();
    return new Promise((resolve, reject) => {
      // strict = on disk before "complete"; iPhone can end the app at any moment
      const tx = db.transaction(MIRROR_STORE, "readwrite", { durability: "strict" }), store = tx.objectStore(MIRROR_STORE);
      const q = store.get(KEY);
      q.onsuccess = () => {   // never replace a fuller copy with an emptier one
        const before = isObject(q.result) ? clean(q.result).state : null;
        if (before) merge(snapshot, before.reviews);
        store.put(snapshot, KEY);
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    });
  }
  const within = (ms, promise) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(Error("timeout")), ms))]);

  function write(next) {
    next.savedAt = Date.now();
    state = next;
    try {
      const raw = JSON.stringify(next);
      localStorage.setItem(KEY, raw);
      if (localStorage.getItem(KEY) !== raw) throw Error("Save did not verify");
      writeFailed = false;
    } catch (e) { writeFailed = true; }
    stored = writeMirror(copy(next)).catch(() => {});
    return stored;
  }
  // What is stored now, combined with what this page knows.
  function latest() {
    let raw = null;
    try { raw = localStorage.getItem(KEY); } catch (e) { writeFailed = true; }
    const found = parse(raw);
    if (found.damaged) keepUnreadable(raw);   // throws if the copy cannot be kept
    if (!found.state) return copy(state);
    const next = found.state;
    merge(next, state.reviews);
    if (writeFailed) { next.focus = state.focus.slice(); next.session = copy(state.session); }
    return next;
  }

  return {
    get state() { return state; },
    get saveFailed() { return writeFailed; },
    get hasUnreadable() { return unreadableKeys().length > 0; },
    seenCount: () => countSeen(state),
    record: id => state.reviews[id] || { tier: 1, seen: false, missed: false },

    /* Returns {warnings:[], notes:[]} to show to the user. */
    async load() {
      const warnings = [], notes = [];
      let raw = null, oldRaw = null;
      try { raw = localStorage.getItem(KEY); oldRaw = localStorage.getItem(OLD_KEY); }
      catch (e) {
        writeFailed = true;
        warnings.push("This browser is blocking saved data, so reviews cannot be saved here. Private Browsing or blocked cookies can cause this.");
        return { warnings, notes };
      }
      const main = parse(raw);
      const next = main.state || empty();
      let keptCopy = true;
      if (main.damaged) { try { keepUnreadable(raw); } catch (e) { keptCopy = false; } }

      let mirror = null;
      try { mirror = await within(2500, readMirror()); } catch (e) { /* second copy unavailable */ }
      let recovered = 0;
      if (mirror) {
        const m = merge(next, mirror.reviews);
        recovered = m.added + m.updated;
        if (!main.state || (mirror.savedAt || 0) > (next.savedAt || 0)) { next.focus = mirror.focus; next.session = mirror.session; }
      }
      let old = {};
      try { old = fromOldFormat(JSON.parse(oldRaw || "{}")); }
      catch (e) { warnings.push("Results from the first version of this app could not be read. They have been left untouched."); }
      const fromOld = merge(next, old).added;

      state = next;
      if (main.damaged) {
        warnings.push(countSeen(next)
          ? "Part of your saved progress was damaged. " + countSeen(next) + " card results were recovered." + (keptCopy ? " A copy of the damaged save was kept." : "")
          : "Your saved progress could not be read, and no backup was found in this browser. " + (keptCopy ? "The unreadable save has been kept, not deleted. " : "") + "If you have a backup file, choose Restore progress below.");
      } else if (recovered && !main.state) notes.push("Recovered " + recovered + " card results from the backup copy on this device.");
      if (fromOld) notes.push("Recovered " + fromOld + " card results from an earlier version of this app.");
      if ((recovered || fromOld || (main.damaged && countSeen(next))) && keptCopy) await within(2500, write(copy(next))).catch(() => {});
      else if (main.state && !main.damaged) writeMirror(copy(next)).catch(() => {});
      return { warnings, notes };
    },

    /* Re-read storage, e.g. after returning from another tab or the tracker. */
    refresh() {
      try { state = latest(); } catch (e) { /* keep what is in memory */ }
      return state;
    },

    /* The only way to change progress. change(latestState) may return false to cancel. */
    update(change) {
      let next;
      try { next = latest(); } catch (e) { writeFailed = true; return false; }
      if (change(next) === false) { state = next; return false; }
      write(next);
      return true;
    },

    /* Resolves once the last change is on disk. localStorage alone is written to
       disk a little later, and is lost if the app is closed first. */
    whenStored: () => within(1500, stored).catch(() => {}),

    /* Saves again and reads it back from disk. true only if every result is really there. */
    async saveNow() {
      this.update(() => {});
      await this.whenStored();
      try {
        const disk = await within(2500, readMirror());
        return !!disk && Object.entries(state.reviews).every(([id, r]) => disk.reviews[id] && disk.reviews[id].tier === r.tier && disk.reviews[id].at === r.at);
      } catch (e) { return false; }
    },

    askToKeep() {
      try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) {}
    },

    exportText() {
      const unreadable = unreadableKeys().map(k => localStorage.getItem(k));
      return JSON.stringify({ ...state, exportedAt: new Date().toISOString(), ...(unreadable.length ? { unreadable } : {}) }, null, 2);
    },

    /* Checks a backup without changing anything. Throws if it is unusable. */
    inspectBackup(text) {
      const x = JSON.parse(text);
      let incoming = clean(x).state;
      if (!incoming) incoming = { ...empty(), reviews: fromOldFormat(x) };
      if (!countSeen(incoming) && !incoming.focus.length) throw Error("No review results in this file");
      delete incoming.exportedAt; delete incoming.unreadable;
      const trial = copy(this.refresh());
      return { incoming, total: countSeen(incoming), ...merge(trial, copy(incoming.reviews)) };
    },
    async restore(incoming) {
      const next = latest();
      const wasUnused = !countSeen(next) && !next.session;
      merge(next, copy(incoming.reviews));
      next.focus = [...new Set([...next.focus, ...incoming.focus])];
      if (wasUnused) next.session = copy(incoming.session);
      await within(2500, write(next)).catch(() => {});
      return !writeFailed;
    }
  };
})();

const Content = (() => {
  const CACHE = "road-to-poland-content-v1";
  const loaded = {};   // file -> {text, published}

  function hash(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return (h >>> 0).toString(16).padStart(8, "0").slice(0, 6);
  }
  function evaluate(file, text) {
    const box = {};
    new Function("window", text)(box);
    if (file === "progress-data.js") {
      const d = box.POLISH_ROADMAP;
      if (!d || !["milestones", "skills", "recent"].every(k => Array.isArray(d[k]))) throw Error("Invalid " + file);
      return d;
    }
    const ids = new Set();
    const cards = (Array.isArray(box.POLISH_CARDS) ? box.POLISH_CARDS : []).filter(c => {
      const ok = c && c.id && c.topic && c.en && c.pl && !ids.has(c.id);
      if (ok) ids.add(c.id);
      return ok;
    });
    if (!cards.length) throw Error("Invalid " + file);
    return cards;
  }
  async function download(file, ms) {
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), ms);
    try {
      // no-cache = always ask GitHub Pages whether the file has changed
      const r = await fetch("./" + file, { cache: "no-cache", signal: stop.signal });
      if (!r.ok) throw Error("HTTP " + r.status);
      return { text: await r.text(), published: r.headers.get("Last-Modified") || "" };
    } finally { clearTimeout(timer); }
  }
  async function keep(file, got) {
    try {
      const c = await caches.open(CACHE);
      await c.put("./" + file, new Response(got.text, { headers: { "X-Published": got.published } }));
    } catch (e) { /* offline copy unavailable */ }
  }
  async function kept(file) {
    const r = await (await caches.open(CACHE)).match("./" + file);
    if (!r) throw Error("No offline copy");
    return { text: await r.text(), published: r.headers.get("X-Published") || "" };
  }

  return {
    /* {data, source: "latest" | "offline"}; throws only if nothing usable exists. */
    async load(file) {
      try {
        const got = await download(file, 6000), data = evaluate(file, got.text);
        loaded[file] = got; await keep(file, got);
        return { data, source: "latest" };
      } catch (e) {
        const got = await kept(file), data = evaluate(file, got.text);
        loaded[file] = got;
        return { data, source: "offline" };
      }
    },
    /* New data if the published file differs from the one in use, otherwise null. Throws if the check failed. */
    async check(file) {
      const got = await download(file, 10000), data = evaluate(file, got.text);
      const changed = !loaded[file] || loaded[file].text !== got.text;
      loaded[file] = got; await keep(file, got);
      return changed ? data : null;
    },
    version(file) {
      const f = loaded[file];
      if (!f) return "";
      const d = new Date(f.published);
      return "version " + hash(f.text) + (isNaN(d) ? "" : " · published " + d.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }));
    },
    startOffline() {
      if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(() => {});
    }
  };
})();
