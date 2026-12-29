# Brief

| Field | Value |
|---|---|
| Size | application |
| Blueprint | [web-app.md](https://github.com/umpty/handbook/blob/main/blueprints/web-app.md), without a server |
| Stack | web |
| Owner | ssl |

## Problem

An encrypted iPhone backup on a computer is a folder of 100,000 files with names that mean nothing. The owner who lost the phone, wants an old photo or a message thread, or wants to know what a backup holds has two kinds of tool. Programs that must be installed and are mostly closed, paid or limited to one system, and libraries or command line tools that need Python or Rust. Nothing opens such a backup without installing something, and nothing lets the owner see that nothing leaves the computer.

## Users

People with an encrypted backup of their own iPhone and its password, on a Mac or a Windows PC, who want to read or save a part of it. They do not need a terminal. Not for people who lost the password, for backups of others or for guessing passwords.

## Prior art

Run in a container on backups that this project generates (invented contents, 1,000 key rounds), or read. A real backup was never used.

| Tool | Used or read | Gets right | Gets wrong | We take |
|---|---|---|---|---|
| iphone_backup_decrypt 0.12.0 | Used, in a container, as the independent decoder: all 13 files of the generated backup decode to the sizes this page shows, and a wrong password is named | Small, careful: limits the key rounds, checks paths, reads the manifest in pieces | A library, needs Python. Reads a whole file into memory. A backup of an old iOS (no second key round) fails with a key error instead of a message | The limits on key rounds (20 million, 1 million), the format as the reference |
| imessage-exporter 5.0.1 | Used, built in a container and run on the generated backup with the password: it exported the two conversations with the same texts and dates as this page, including the date in seconds of an old message. It refused the first generated backup because Manifest.plist lacked the keys Lockdown and Applications, which the generator now writes as a real backup has them | The best at messages, reads an encrypted backup | Messages only, command line, binaries for macOS and Windows, otherwise built from source | The checks on dates (nanoseconds and seconds), and its demand for a complete Manifest.plist as a test of the generator |
| iTunes Backup Explorer 1.7 | Read: README and issues 28 and 80 | Tree of files, search, saves | Java. Files only. Issue 80 (no longer opens with the right password) and issue 28 (wrong dates of photos) | Take the date of a photo from the photo library, not from the file |
| BackupLens 1.0.0 | Read: README and issue 9 | Categories in one file | Python. Issue 9: saving encrypted files fails silently | A save that fails says so |
| iPhone Backup Explorer 1.4.4 | Read: its page | Messages, photos, contacts | macOS only | Photos, messages and contacts in one place |

## What makes this one worth using

1. Nothing to install, and the claim that nothing leaves the computer is checked, not promised: the page forbids every connection in its Content Security Policy, also for the worker that reads the backup, and the tests run every flow in three browser engines with a listener as the only network and count zero requests after loading.
2. The backup is only read. The browser hands out the files read only, the page has no way to write to the folder, and a test compares the folder before and after.
3. Something that cannot be read is said, never shown as an empty list: a damaged file, a missing file, a file with a protection class that stays closed, a log that cannot be used, a part that is not in the backup.

## Stack

Web (TypeScript, Vite): it runs in the browser from files the user picks, with no server ([stack.md](https://github.com/umpty/handbook/blob/main/stack.md), step 1). SQLite runs as WebAssembly (`@sqlite.org/sqlite-wasm`). Keys and ciphers are the WebCrypto of the browser. Ruled out: a native program (installs), Python (installs, and slower to reach people).

## Scope

- Choose the folder (the backup folder or a folder that holds backups), see device, iOS version and date, enter the password, open.
- Photos by month with previews, messages as text, contacts, notes (text), voice recordings, all files with a filter, a report of everything that could not be read.
- Open a file (image, text, audio), save a file, save a selection as a zip archive.

## Non goals

- Changing or restoring a backup, finding a lost password, guessing passwords.
- WhatsApp, health data, iCloud backups, unencrypted backups.
- Messages whose text only exists in the typed stream form (they are counted and marked), attachments of messages, voice titles from the voice memos database, notes from before iOS 9.
- Files in the folder that are not part of the format.

## Updates

A reload is the update. Nothing is stored: not the password, not the keys, not contents, not settings.

## Budgets

| Budget | Target | Measured by |
|---|---|---|
| Site size | 700 kB compressed (SQLite is 420 kB of it) | `make lint` |
| Memory for a file | One piece of 4 MiB, however large the file | `test/unit/cipher.test.ts` |
| Memory for the file list | The decrypted `Manifest.db` once, in the memory of SQLite | the report |
| Key rounds | Refuse above 20,000,000 and 1,000,000 | `test/unit/keybag.test.ts` |
| Time to open | See the report for measured numbers | the report |

## Entry points

See [architecture.md](architecture.md#threats).

## Deviations

- `vite.config.ts` and `test/e2e/site.ts` belong to the project: the first starts SQLite from bytes in the page and drops two files of SQLite that the page never loads, the second lets blob addresses and the AES-CBC warning of WebKit pass. Both are taken out of `.github/managed`.
- Coverage floor 80, not 90: see `CONTRIBUTING.md`.

## Done

- The password opens the generated backup and a wrong one is named, in three engines.
- Zero requests after loading, in three engines, and the worker cannot connect either.
- A damaged, a missing and a closed file are named and counted.
- The folder is the same before and after, byte for byte and in dates.
- A message, a file name and an SVG with script in it run nothing.
- A count above 20 million is refused.
