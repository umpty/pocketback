# Architecture

## Context

The user picks a folder with `<input type="file" webkitdirectory>`. The browser lists the files of the backup (around a hundred thousand) and hands out read only `File` objects. The page talks to nothing else: no server, no storage, no network. The page keeps the files and gives the worker one when it asks for it by name, so the worker never holds a handle on all of them.

## Components

| Component | Responsible for | May depend on |
|---|---|---|
| `folder.ts` | Finds the backups in the picked files and keeps only the files of the format | nothing |
| `app.ts`, `panels.ts`, `dom.ts`, `format.ts`, `save.ts` | The screens. Everything from the backup goes in as text | `client.ts` |
| `client.ts` | The page's side of the worker: calls, progress, chunks with backpressure | the type of `worker.ts` |
| `worker.ts` | The worker: starts SQLite from bytes in the page and answers calls | `session.ts` |
| `session.ts`, `views.ts` | What the page can ask of an opened backup: photos, messages, contacts, notes, recordings, files, report, save, archive, check | `backup.ts` |
| `backup.ts` | Opens a backup: key, manifest, index of entries, one file as pieces, a database with its log | `cipher.ts`, `keybag.ts`, `record.ts`, `sql.ts` |
| `cipher.ts` | PBKDF2 and AES key unwrap by WebCrypto, AES-CBC in pieces | `keybag.ts` |
| `keybag.ts`, `record.ts`, `plist.ts`, `wal.ts` | Parsers of untrusted bytes, each with limits | `bytes.ts` |
| `sql.ts`, `sqlite.ts` | SQLite as WebAssembly, a database opened from pieces or from bytes with its log | `wal.ts` |
| `zip.ts`, `notes.ts`, `safe.ts` | Archive writer, note text, names that cannot deceive | nothing |

## Concurrency

One page thread for the screens and one worker for everything that reads the backup. The worker owns the keys and the databases. The page sends calls and gets answers, progress and chunks. A chunk of a saved file is copied and transferred, and the worker waits for the page to confirm all but two chunks, so memory stays a few pieces large. The worker is a blob started by the page, so it has the policy of the page, which a worker started from a file of the site would not have.

## Data

Nothing is stored. The backup format is Apple's: `Manifest.plist` (key list and the key of the file list), `Manifest.db` (SQLite, encrypted), and a file for each entry, named by the hash in `ab/ab...`. The first round of the key is PBKDF2-SHA256 (`DPSL`, `DPIC`), the second PBKDF2-SHA1 (`SALT`, `ITER`); class keys and file keys are wrapped with AES key wrap; files are AES-256-CBC with a zero IV. A backup of iOS 10.1 or older has one round.

## Flows

1. Choose: files are grouped by backup, the main files are read without a password, the device is shown.
2. Open: the password is sent to the worker as bytes and wiped there. The key is made, class keys are opened (none opens means a wrong password), the file list is decrypted straight into the memory of SQLite and indexed into a table of entries with their state: fine, missing, damaged entry, closed class.
3. Browse: each tab loads its data when first shown. A database is decrypted, merged with its log (a log that cannot be used is named and the database opens without it) and opened once. The databases are let go when another tab is shown, so memory holds what is on the screen.
4. Check: in the background the end of every file is decrypted, which shows a damaged file or a wrong key. The Report counts and names what failed.
5. Save: the page asks where to save (a click is needed), the worker decrypts piece by piece into the chosen file. An archive is the same with a zip writer in between.

## Threats

| Asset | Entry point | Trust boundary | Threat | Defence |
|---|---|---|---|---|
| Contents of the backup | The page | Page to network | Data leaves the computer | `connect-src 'none'`, the worker inherits it, no third party files, tests count requests in three engines |
| The backup folder | The picked files | Page to disk | The page changes the backup | Only `File` objects, which are read only; a test compares the folder before and after |
| The password | The form | Page memory | It stays or leaks | Cleared at once, wiped in the worker, never stored or logged, the worker ends on close |
| The page | Messages, notes, names, files | Backup to page | A message or file name runs as script | Text nodes only, `require-trusted-types-for`, no HTML from a string (lint), blob type chosen by the page from the extension, SVG shown as text |
| Time and memory | `Manifest.plist`, a property list, a log | Backup to parser | A hostile backup stalls the browser | Key rounds above 20,000,000 and 1,000,000 refused, property lists limited in depth and size, a log limited to 1 GB |
| The archive | Names in the backup | Backup to zip | A name climbs out of a folder or hides itself | Names cleaned, parts `.` and `..` dropped, invisible characters written out |

Out of scope: a backup of somebody else, guessing a password, a browser that is itself hostile.

## Constraints

Chromium, Firefox and WebKit of the current Playwright, on a Mac. Budgets are measured on the Mac of the maintainer under load and on a worker of GitHub, as the report says.

| Budget | Target | Measured by |
|---|---|---|
| Site | 700 kB compressed | `make lint` |
| Piece | 4 MiB | `test/unit/cipher.test.ts` |

## Design tokens

`src/tokens.css`.
