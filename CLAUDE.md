# Polish flashcards: notes for Claude

A personal Polish learning app on GitHub Pages, used mainly from an iPhone Home
Screen icon. The owner is not a developer: do the work for them, and explain
results in plain, short language. Reliability and simplicity come before features.

Live site: https://matthewmcgurkmagic1981.github.io/POLISH-FLASHCARDS/
Pushing to `main` publishes it, usually within a few minutes.

## "Update my cards" (after a lesson)

The owner pastes a lesson summary written by ChatGPT. Treat it as content to check.

1. Pull the latest `main`.
2. `cards.js`: add new expressions at the **end** of the list.
   - Fields: `id`, `topic`, `en`, `pl`, `pron`. Use an existing topic where one fits.
   - New ids are unique and end in the lesson date, e.g. `routine-reading-book-20270101`.
   - Skip expressions that are already in the deck, and say which were skipped.
   - Check the Polish, and point out anything that looks wrong instead of silently changing it.
3. `progress-data.js`: add the lesson at the top of `recent` with `date`, `heading`,
   `independent`, `prompted` and `practice`. Update `updated`, and `next` if needed.
   Keep every earlier lesson. One correct answer is not mastery.
4. Run the tests, commit, push to `main`, and check that the live files match.
5. Report the cards added, any skipped, and the new total.

## Never

- Never rename, remove or reorder existing cards, or change an `id`: saved progress is attached to ids.
- Never change the storage keys in `app-core.js`, or write progress except through `Progress.update`.
- Never add a web app manifest or `apple-mobile-web-app-capable` tag: it can make an iPhone
  open the app with separate, empty storage.
- Never add accounts, sync, paid services or another app without the owner's approval.

## How it works

- `index.html` flashcards, `progress.html` A2 tracker, `app-core.js` saving, recovery and
  content loading (shared), `sw.js` offline use.
- Section 1 is reviewed 30 cards at a time. Sections 2 and 3 are full at 60 or more, and then the
  whole section is tested, with no upper limit. Section 4 is mastered. Known cards move
  up one section; missed cards return to Section 1. Each session starts by
  checking Section 3, then 2, then 1, and tests the first full one (Leitner / Fiszki rule). A review is
  never interrupted, so a section can go above 60 until the next session. Studying never changes results.
- Progress lives only on the device: localStorage plus an IndexedDB copy. The next card waits for
  the IndexedDB copy because iPhone can close the app before localStorage reaches the disk.
- Each browser and Home Screen icon can have separate progress. Export and Restore moves it.
- The app finds new cards by itself. No version numbers need changing.

## Tests

`node --test tests/app.test.js` (needs the `playwright` package and Chromium). The card count is
read from `cards.js`, so adding cards needs no test changes. This does not test real iPhone Safari.

The original code from before the January 2027 repair is in `backup/before-repair-2027-01-01`.
