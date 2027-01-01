// Run: node --test tests/app.test.js   (needs the "playwright" package and Chromium)
const { test } = require("node:test"), assert = require("node:assert/strict");
const { chromium, devices } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path"), os = require("os");
const ROOT = path.join(__dirname, ".."), KEY = "road-to-poland-fiszki-v2", OLD = "road-to-poland-flashcards-v1";
const CARDS = fs.readFileSync(path.join(ROOT, "cards.js"), "utf8");
const box = {}; new Function("window", CARDS)(box); const ids = box.POLISH_CARDS.map(c => c.id), N = ids.length;
const NEW_CARD = CARDS.replace(/\n\];\s*$/, ',\n{"id":"test-new","topic":"Everyday","en":"Test","pl":"Nowa karta","pron":""}\n];');

// Small server behaving like GitHub Pages (10-minute cache header). Files can be overridden or broken.
async function site(fn) {
  const over = {}, profile = fs.mkdtempSync(path.join(os.tmpdir(), "rtp-"));
  const srv = http.createServer((q, r) => {
    let p = q.url.split("?")[0].slice(1) || "index.html";
    const o = over[p] ?? over["*"];
    if (typeof o === "number") { r.writeHead(o); return r.end(); }
    try {
      const b = o ?? fs.readFileSync(path.join(ROOT, p));
      r.writeHead(200, { "content-type": p.endsWith("js") ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8", "cache-control": "max-age=600", "last-modified": "Fri, 01 Jan 2027 13:33:00 GMT" });
      r.end(b);
    } catch { r.writeHead(404); r.end(); }
  });
  await new Promise(ok => srv.listen(0, ok));
  const url = `http://localhost:${srv.address().port}/`, errors = [];
  const { defaultBrowserType, ...phone } = devices["iPhone 13"];
  const open = async () => {
    const c = await chromium.launchPersistentContext(profile, { ...phone, acceptDownloads: true });
    c.setDefaultTimeout(8000);
    c.on("page", p => p.on("pageerror", e => errors.push(e.message)));
    c.pages()[0].on("pageerror", e => errors.push(e.message));
    return c;
  };
  let ctx = await open();
  const t = {
    url, over, errors, get ctx() { return ctx; },
    page: async (file = "") => { const p = await ctx.newPage(); await p.goto(url + file); await ready(p); return p; },
    reopen: async () => { await ctx.close(); ctx = await open(); },
  };
  try { await fn(t); assert.deepEqual(errors, []); }
  finally { await ctx.close(); srv.closeAllConnections(); srv.close(); fs.rmSync(profile, { recursive: true, force: true }); }
}
const ready = p => p.waitForFunction(() => document.querySelector("#total") ? /reviewed/.test(document.querySelector("#total").textContent) : /\d/.test(document.querySelector("#cardTotal").textContent));
const saved = p => p.evaluate(k => JSON.parse(localStorage.getItem(k)), KEY);
const put = (p, v, k = KEY) => p.evaluate(([k, v]) => localStorage.setItem(k, v), [k, typeof v === "string" ? v : JSON.stringify(v)]);
const answer = async (p, known) => { await p.click("text=Reveal answer"); await p.click(known ? 'text="I knew it"' : "text=I didn't know it"); };
const make = (n, tier, extra = {}, from = 0) => Object.fromEntries(ids.slice(from, from + n).map(i => [i, { tier, seen: true, missed: false, due: 0, ...extra }]));
const full = (reviews, session = null) => ({ v: 2, reviews, focus: [], session });
const mirror = p => p.evaluate(k => new Promise(r => { const q = indexedDB.open("road-to-poland-local-backup-v1"); q.onsuccess = () => { const g = q.result.transaction("snapshots").objectStore("snapshots").get(k); g.onsuccess = () => { q.result.close(); r(g.result || null); }; }; }), KEY);
const seed = async (t, v, k) => { const p = await t.page(); await put(p, v, k); await p.reload(); await ready(p); return p; };

test("all scenarios", { concurrency: 4 }, async t0 => {
const T = (name, fn) => t0.test(name, () => site(fn));
await Promise.all([
T("1. loads every card, 10 topics, and the eight 1 January cards", async t => {
  const p = await t.page(); await p.click("#study");
  assert.equal(await p.locator(".studycard").count(), N);
  assert.equal(await p.locator("#topic option").count(), 11);
  for (const pl of ["Uczę się polskiego.", "Czytam książkę.", "Oglądam film.", "Słucham muzyki.", "Uczę się codziennie.", "Czytam.", "Książkę.", "Codziennie."])
    assert.equal(await p.getByText(pl, { exact: true }).count(), 1, pl);
  assert.match(await p.textContent("#version"), new RegExp(`^${N} cards · version \\w{6} · published 1 Jan 2027`));
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await saved(p), null, "studying alone writes no results");
}),
T("2-4. results survive refresh, tracker visit, and closing the browser", async t => {
  let p = await t.page(); await p.click("#start");
  for (const k of [true, false, true, true, false]) await answer(p, k);
  const before = await saved(p);
  assert.deepEqual(ids.slice(0, 5).map(i => [before.reviews[i].tier, before.reviews[i].missed]), [[2, false], [1, true], [2, false], [2, false], [1, true]]);
  await p.reload(); await ready(p); assert.deepEqual(await saved(p), before);
  await p.click("text=My A2 progress"); await ready(p); await p.click("text=Flashcards"); await ready(p);
  assert.deepEqual(await saved(p), before);
  await t.reopen(); p = await t.page(); assert.deepEqual(await saved(p), before);
  assert.match(await p.textContent("#next"), /5 of 30/);
  await p.click("#start"); assert.match(await p.textContent("#counter"), /6 \/ 30/);
}),
T("5-6. a new card appears without changing results, even mid-review", async t => {
  const p = await t.page(); await p.click("#start"); await answer(p, true); await answer(p, false);
  const before = await saved(p); t.over["cards.js"] = NEW_CARD;
  await p.click("#check"); await p.waitForFunction(() => /1 new card/.test(checkResult.textContent));
  assert.match(await p.textContent("#total"), new RegExp(`^${N + 1} cards · 2 reviewed`));
  assert.match(await p.textContent("#counter"), /3 \/ 30/); assert.deepEqual(await saved(p), before);
  await p.reload(); await ready(p); assert.match(await p.textContent("#total"), new RegExp(`^${N + 1} cards · 2 reviewed`)); assert.deepEqual(await saved(p), before);
}),
T("5b. an app left open picks up new cards when you return to it", async t => {
  const p = await t.page(); t.over["cards.js"] = NEW_CARD;
  await p.evaluate(() => { lastCheck = 0; document.dispatchEvent(new Event("visibilitychange")); });
  await p.waitForFunction(n => total.textContent.startsWith(n + " cards"), N + 1);
}),
T("7. export, then restore in another browser", async t => {
  const p = await seed(t, full(make(40, 2, { at: 5 })));
  await p.evaluate(() => Object.defineProperty(navigator, "canShare", { value: undefined }));
  const [d] = await Promise.all([p.waitForEvent("download"), p.click("#backup")]), file = await d.path();
  assert.match(d.suggestedFilename(), /^road-to-poland-progress-\d{4}-\d\d-\d\d\.json$/);
  const text = fs.readFileSync(file, "utf8"); assert.equal(Object.keys(JSON.parse(text).reviews).length, 40);
  await site(async u => {
    // The other browser already has a newer result for one card; it must be kept.
    const q = await seed(u, full({ [ids[0]]: { tier: 3, seen: true, missed: false, at: 9 }, [ids[100]]: { tier: 1, seen: true, missed: true, at: 9 } }));
    q.on("dialog", d => d.accept());
    await q.setInputFiles("#file", { name: "b.json", mimeType: "application/json", buffer: Buffer.from(text) });
    await q.waitForFunction(() => /41 cards reviewed/.test(notice.textContent));
    const s = await saved(q); assert.equal(s.reviews[ids[0]].tier, 3); assert.equal(s.reviews[ids[1]].tier, 2); assert.equal(s.reviews[ids[100]].missed, true);
    for (const bad of ["not json", "{}", '{"v":2,"reviews":{},"focus":[]}', "[1]", "null"]) {
      await q.setInputFiles("#file", { name: "b.json", mimeType: "application/json", buffer: Buffer.from(bad) });
      await q.waitForFunction(() => file.value === ""); assert.deepEqual(await saved(q), s, bad);
    }
  });
}),
T("7b. iPhone share sheet receives the backup file", async t => {
  const p = await seed(t, full(make(3, 2)));
  await p.evaluate(() => { Object.defineProperty(navigator, "maxTouchPoints", { value: 5 }); navigator.canShare = () => true; navigator.share = async x => { window.got = await x.files[0].text(); }; });
  await p.click("#backup"); await p.waitForFunction(() => window.got);
  assert.equal(Object.keys(JSON.parse(await p.evaluate(() => got)).reviews).length, 3);
}),
T("8. damaged save with a backup copy: recovered, warned, original kept", async t => {
  const p = await seed(t, full(make(60, 2))); await p.waitForTimeout(300);
  const bad = '{"v":2,"reviews":{"cafe-coffee":{"tier":3'; await put(p, bad); await p.reload(); await ready(p);
  assert.match(await p.textContent("#warning"), /damaged.*60 card results were recovered/);
  assert.equal(Object.keys((await saved(p)).reviews).length, 60);
  assert.ok(await p.evaluate(b => Object.values(localStorage).includes(b), bad));
}),
T("8b. damaged save without a backup: clear warning, never erased", async t => {
  const p = await t.page(); const bad = '{"v":2,"reviews":'; await put(p, bad);
  await p.evaluate(() => new Promise(r => { const q = indexedDB.deleteDatabase("road-to-poland-local-backup-v1"); q.onsuccess = q.onerror = q.onblocked = r; }));
  await p.reload(); await ready(p); assert.match(await p.textContent("#warning"), /could not be read/);
  await p.click("#start"); await answer(p, true); assert.match(await p.textContent("#warning"), /could not be read/);
  assert.ok(await p.evaluate(b => Object.values(localStorage).includes(b), bad)); assert.equal(Object.keys((await saved(p)).reviews).length, 1);
}),
T("8c. missing save: restored from the backup copy, which is never emptied", async t => {
  const p = await seed(t, full(make(100, 2))); await p.waitForTimeout(300);
  await p.evaluate(k => localStorage.removeItem(k), KEY); await p.reload(); await ready(p);
  assert.match(await p.textContent("#notice"), /Recovered 100/); assert.match(await p.textContent("#total"), /100 reviewed/);
  await p.click("#start"); await answer(p, true); await p.waitForTimeout(300); assert.equal(Object.keys((await mirror(p)).reviews).length, 100);
}),
T("8d. unknown newer format and partly invalid records keep what is readable", async t => {
  const p = await seed(t, { v: 9, reviews: { ...make(4, 3), x: { tier: 77 } }, focus: [ids[1]] });
  assert.match(await p.textContent("#warning"), /damaged/); const s = await saved(p); assert.equal(Object.keys(s.reviews).length, 4); assert.deepEqual(s.focus, [ids[1]]);
}),
T("8e. first-version results are recovered, including renamed cards, without lowering newer ones", async t => {
  const p = await t.page(); await put(p, full({ "cafe-plain": { tier: 3, seen: true, missed: false } }));
  await put(p, { "cafe-coffee": "known", "cafe-plain": "again", "dec13-black": "known", "dec08-try-on": "again" }, OLD);
  await p.reload(); await ready(p); const r = (await saved(p)).reviews;
  assert.deepEqual([r["cafe-coffee"].tier, r["cafe-plain"].tier, r["colour-1"].tier, r["clothes-shop-4"].missed], [2, 3, 2, true]);
}),
T("8f. failed save shows a warning and a later save keeps everything", async t => {
  const p = await t.page(); await p.click("#start");
  await p.evaluate(() => { window.real = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw Error("full"); }; });
  await answer(p, true); assert.match(await p.textContent("#warning"), /could not be saved/); await answer(p, true);
  await p.evaluate(() => { Storage.prototype.setItem = real; }); await answer(p, true);
  assert.equal(await p.textContent("#warning"), ""); const s = await saved(p); assert.equal(Object.keys(s.reviews).length, 3); assert.equal(s.session.pos, 3);
}),
T("9. tracker shows correct card count and separate learning stages", async t => {
  const p = await t.page(); await put(p, full({ ...make(10, 2), ...make(5, 3, {}, 10), ...make(4, 1, { missed: true }, 15), ...make(3, 4, {}, 19) }));
  await p.goto(t.url + "progress.html"); await ready(p);
  const n = {}; for (const k of ["cardTotal", "reviewed", "independent", "prompted", "weak", "mastered"]) n[k] = await p.textContent("#" + k);
  assert.deepEqual(n, { cardTotal: String(N), reviewed: "22", independent: "15", prompted: "2", weak: "4", mastered: "3" });
  assert.equal(await p.locator(".session").count(), 4); assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}),
...[[1, 30], [2, 60], [3, 60]].map(([tier, size]) => T(`10. section ${tier}: starts at ${size}, promotes known, returns missed`, async t => {
  const start = n => full({ ...make(N, 4), ...make(n, tier) });
  const p = await seed(t, start(size - 1)); assert.equal(await p.isDisabled("#start"), true);
  await put(p, start(size)); await p.reload(); await ready(p); assert.equal(await p.isDisabled("#start"), false);
  await p.click("#start"); assert.match(await p.textContent("#counter"), new RegExp(`Section ${tier} · 1 / ${size}$`));
  await p.evaluate(async () => { const wait = async () => { while (Progress.state.session && !shown) await new Promise(r => setTimeout(r)); }; for (let i = 0; i < 400 && Progress.state.session; i++) { [...testContent.querySelectorAll("button")].find(b => b.textContent === "Reveal answer").click(); [...testContent.querySelectorAll("button")].find(b => b.textContent === (Progress.state.session.pos % 5 ? "I knew it" : "I didn't know it")).click(); await wait(); } });
  await p.waitForFunction(() => counter.textContent === "Review complete");
  assert.match(await p.textContent("#testContent"), new RegExp(`${size * .8} knew it · ${size * .2} to practise`));
  const r = (await saved(p)).reviews; ids.slice(0, size).forEach((id, i) => assert.equal(r[id].tier, i % 5 ? tier + 1 : 1));
  assert.ok(ids.slice(size).every(i => r[i].tier === 4));
})),
T("10c. a section is tested the moment it reaches 60, then the paused review continues", async t => {
  const p = await seed(t, full(make(58, 2))); await p.click("#start");
  await answer(p, true); await p.waitForFunction(() => /2 \/ 30/.test(counter.textContent)); await answer(p, true);
  await p.waitForFunction(() => counter.textContent === "Section 2 is full"); assert.equal(await p.evaluate(() => tier(2).length), 60);
  await p.reload(); await ready(p); assert.match(await p.textContent("#counter"), /Section 2 · 1 \/ 60/);
  // All 60 known: Section 3 becomes full on the last card, so it is tested next, then Section 1 continues.
  const runAll = () => p.evaluate(async () => { const b = t => [...testContent.querySelectorAll("button")].find(x => x.textContent === t), tierNow = Progress.state.session.tier; let max = 0;
    while (Progress.state.session.tier === tierNow) { b("Reveal answer").click(); b("I knew it").click(); while (!shown && !/complete|full/.test(counter.textContent)) await new Promise(r => setTimeout(r)); max = Math.max(max, tier(2).length, tier(3).length); } return max; });
  assert.ok(await runAll() <= 60); await p.waitForFunction(() => counter.textContent === "Review complete");
  await p.click("text=Test Section 3"); assert.match(await p.textContent("#counter"), /Section 3 · 1 \/ 60/); await runAll();
  await p.click("text=Continue Section 1 review"); assert.match(await p.textContent("#counter"), /Section 1 · 3 \/ 30/);
  assert.deepEqual(await p.evaluate(() => [2, 3, 4].map(n => tier(n).length)), [0, 0, 60]);
}),
T("10d. an overfull section (73) is tested on opening, keeping the unfinished review", async t => {
  const p = await seed(t, full(make(73, 2), { tier: 1, ids: ids.slice(73, 103), pos: 4, known: 4, missed: 0 }));
  assert.match(await p.textContent("#counter"), /Section 2 · 1 \/ 60/); assert.match(await p.textContent("#next"), /then back to Section 1/);
  const s = await saved(p); assert.equal(s.session.resume.pos, 4); assert.equal(Object.keys(s.reviews).length, 73);
}),
T("10b. a half-finished review from the previous version continues", async t => {
  const p = await seed(t, full(make(50, 2), { tier: 2, ids: ids.slice(0, 50), pos: 25, known: 25, missed: 0 }));
  await p.click("#start"); assert.match(await p.textContent("#counter"), /26 \/ 50/);
}),
T("11. failed, broken and offline updates keep cards and progress", async t => {
  const p = await t.page(); await p.click("#start"); await answer(p, true); const before = await saved(p);
  for (const bad of [500, 404, "window.POLISH_CARDS = [ {oops", "window.POLISH_CARDS = [];"]) {
    t.over["cards.js"] = bad; await p.click("#check"); await p.waitForFunction(() => /Could not get/.test(checkResult.textContent));
    await p.reload(); await ready(p); assert.match(await p.textContent("#total"), new RegExp(`^${N} cards · 1 reviewed`)); assert.match(await p.textContent("#version"), /saved copy/); assert.deepEqual(await saved(p), before);
  }
  delete t.over["cards.js"]; await p.click("#check"); await p.waitForFunction(() => /latest published/.test(checkResult.textContent));
  await p.evaluate(() => navigator.serviceWorker.ready.then(() => 1)); await p.goto(t.url + "progress.html"); await ready(p);
  await t.ctx.setOffline(true);
  await p.goto(t.url); await ready(p); assert.match(await p.textContent("#total"), new RegExp(`^${N} cards · 1 reviewed`));
  await p.click("#start"); await answer(p, true); await p.goto(t.url + "progress.html"); await ready(p); assert.equal(await p.textContent("#reviewed"), "2");
  await t.ctx.setOffline(false); t.over["cards.js"] = NEW_CARD; await p.goto(t.url); await ready(p); assert.match(await p.textContent("#total"), new RegExp(`^${N + 1} cards · 2 reviewed`));
}),
T("12. app code updates are used on the next open, despite the 10-minute cache", async t => {
  const p = await t.page(); await p.evaluate(() => navigator.serviceWorker.ready.then(() => 1)); await p.reload(); await ready(p);
  t.over["index.html"] = fs.readFileSync(path.join(ROOT, "index.html"), "utf8").replace("<h1>Road to Poland", "<h1>NEW Road to Poland");
  await p.goto(t.url); await ready(p); assert.match(await p.textContent("h1"), /NEW/);
}),
T("13. two open tabs never overwrite each other or mark the wrong card", async t => {
  const a = await t.page(); await a.click("#start"); await answer(a, true); await a.click("text=Reveal answer");
  await a.evaluate(() => { removeEventListener("storage", resync); });
  const b = await t.page(); await b.click("#start"); for (let i = 0; i < 10; i++) await answer(b, true);
  await a.bringToFront(); await a.waitForTimeout(200);
  if (await a.locator('text="I knew it"').count()) await a.click('text="I knew it"');
  const s = await saved(a); assert.equal(Object.keys(s.reviews).length, 11); assert.equal(s.session.pos, 11); assert.match(await a.textContent("#counter"), /12 \/ 30/);
}),
T("15. Save button confirms only when results are really stored", async t => {
  const p = await t.page(); await p.click("#start"); await answer(p, true); await p.waitForFunction(() => /2 \/ 30/.test(counter.textContent));
  await p.click("#save"); await p.waitForFunction(() => /✓ Saved · 1 cards/.test(saveResult.textContent));
  await p.evaluate(() => { indexedDB.open = () => { throw Error("blocked"); }; });
  await p.click("#save"); await p.waitForFunction(() => /Could not confirm/.test(saveResult.textContent));
}),
T("16. answers survive even if the main save never reached the disk", async t => {
  const p = await t.page(); await p.click("#start"); await answer(p, true); await p.waitForFunction(() => /2 \/ 30/.test(counter.textContent));
  const behind = JSON.stringify(await saved(p)); await answer(p, false); await p.waitForFunction(() => /3 \/ 30/.test(counter.textContent));
  await put(p, behind); await p.reload(); await ready(p);   // what a sudden close leaves behind
  assert.match(await p.textContent("#total"), /2 reviewed/); assert.equal(await p.isVisible("#test"), true); assert.match(await p.textContent("#counter"), /3 \/ 30/);
}),
T("14. Missed and Starred lists work and studying does not change results", async t => {
  const p = await seed(t, full({ ...make(3, 1, { missed: true }), ...make(4, 2, {}, 3) })), before = (await saved(p)).reviews;
  await p.click("#study"); await p.click("#missedStudy"); assert.equal(await p.locator(".studycard").count(), 3);
  await p.locator(".studycard >> text=☆ Star").first().click(); await p.click("#focusStudy"); assert.equal(await p.locator(".studycard").count(), 1);
  await p.selectOption("#topic", "Colours"); assert.equal(await p.locator(".studycard").count(), 6);
  await p.evaluate(() => { window.said = []; speechSynthesis.speak = u => said.push([u.text, u.lang]); }); await p.locator("text=Listen").first().click();
  assert.equal((await p.evaluate(() => said))[0][1], "pl-PL"); assert.deepEqual((await saved(p)).reviews, before);
}),
]);
});
