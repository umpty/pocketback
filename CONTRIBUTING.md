# Contributing

This project follows the [umpty handbook](https://github.com/umpty/handbook). Read `process.md` there before the first change.

```sh
make check
```

runs the lint, tests and audit of CI. `make fmt` formats, `make dev` serves the site and reloads it on every change. A change is ready when `make check` passes.

## Requirements

- Node 26
- make and jq
- `make setup` installs the rest, with Chromium, Firefox and WebKit in the cache of Playwright. On Linux the browsers also need system libraries: `sudo npx playwright install-deps`

## Where this project differs

- `vite.config.ts`, `html-validate.config.ts` and `test/e2e/site.ts` are taken out of `.github/managed`. `vite.config.ts` starts SQLite from bytes in the page (the page may not fetch its program) and removes two files of SQLite that nothing loads. `html-validate.config.ts` allows `blob:` in `worker-src` and nothing more: the worker is started from a blob so that it has the Content Security Policy of the page, which a worker started from a file of the site would not have. `test/e2e/site.ts` lets `blob:` addresses pass, because the worker is started from one, and a warning that WebKit logs on every use of AES-CBC, which is the format of the backup.
- `BUDGET` is 700, because SQLite as WebAssembly is 420 kB compressed.
- `COVERAGE` is 80. The screens are driven in Chromium by `test/unit/ui.test.ts` with the real worker, but the worker file itself runs in another thread, which the coverage of this tool does not see, and branches of error handling in the screens are covered by the end to end tests of three engines.
- Test backups are made by `test/support/maker.ts`, which follows the public description of the format with invented contents and 1,000 key rounds. `test/reference/check.py` opens them with `iphone_backup_decrypt` in a container, and `test/reference/sizes.json` is what it found.
- A real backup is never committed, and never used in a test.
