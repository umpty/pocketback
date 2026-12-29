<img src=".github/logo.svg" width="72" height="72" alt="">

# pocketback

Open your own encrypted iPhone backup in the browser and read or save what is in it, without installing anything and without sending anything.

Not released yet. The page says so at the top, and its answers are not to be relied on yet.

## Install and update

Open <https://umpty.org/pocketback/>. A reload is the update.

To host it yourself, unpack `pocketback-v<version>.tar.gz` from the [latest release](https://github.com/umpty/pocketback/releases/latest) and serve the directory in it with any web server. Replace the directory to update.

## Usage

1. Choose the folder of the backup. It is the folder that holds `Manifest.plist`, or a folder that holds several such folders, of which the page then lists device and date. The page says where backups are on a Mac and on Windows and to copy the folder first when the browser refuses it. The browser will ask whether to upload the files: nothing is uploaded, and the page makes no request at all.
2. The page shows the name of the device, its iOS version and the date, without the password. Enter the password you set for the backup and press Open. Opening makes the key from the password, which takes some seconds for a backup of a recent iOS.
3. Read what is in it in the tabs: Photos by month, Messages (every message of a group with its sender, names from the contacts), Contacts, Notes, Voice, All files and Report. Each of Photos, Messages and Contacts says how many are shown, how many are in the backup but not readable, and how many only live in iCloud as far as the databases tell it.
4. Open a file to see it (pictures, text, audio), Save to keep it, or tick files and press Save as archive for one zip file.
5. Close backup ends the worker that holds the keys and clears the page.

A wrong password, an incomplete folder, a backup of an unknown version and a backup that is not encrypted each give a message, and no lists. Every file that is damaged, missing or protected with a key that the password does not open is named and counted in the Report. The Report also says how many files are not checked yet, because the page reads the end of every file in the background.

### The folder where Finder and iTunes keep backups

Seen in a virtual Mac (macOS 27.3, user admin, Safari) with a made-up backup in `~/Library/Application Support/MobileSync/Backup/` where Finder puts it, and a copy on the desktop. The pictures of each step were kept with the review notes and are not in this repository.

- Safari opens the folder in place. After Choose backup folder the window "Choose Files to Upload" appears. The Library folder is hidden, so press Shift-Command-G, type `~/Library/Application Support/MobileSync/Backup`, press Return, and the folders of the backups are there (the picture shows MobileSync in the list of Application Support). Choose the folder of the backup and press Upload. The page then showed the device, the iOS version and the date. macOS asked no question and nothing had to be switched on in System Settings. That virtual Mac is one where permissions can be given by hand and the first screen of a normal Mac may differ, so a real Mac was not seen.
- The copy on the desktop works the same way: Desktop in the sidebar, the folder, Upload.
- Firefox was installed in the virtual Mac, but the way I drove it hung and nothing was seen. Chromium and Chrome were not tried. On Windows the places are `%APPDATA%\Apple Computer\MobileSync\Backup` and, for the Microsoft Store version, `%USERPROFILE%\Apple\MobileSync\Backup` by the documentation; not tried.
- What the Open step does with the files after the picker (the password and the tabs) was not repeated in the virtual Mac; the end to end tests cover it in a WebKit that is not Safari.

### What is promised, and how it is tested

- The page sends and loads nothing after it has loaded. Its Content Security Policy forbids every connection, and the worker that reads the backup is started from the page so that it inherits the policy. The end to end tests run in Chromium, Firefox and WebKit, and fail when any request leaves the page after loading.
- The backup is only read. The page gets the files read only from the browser and has no way to write to the folder. A test compares the folder, with the dates of its files, before and after.
- The password lives in memory only. It is cleared from the field when it is sent, wiped in the worker after the key is made, and not stored anywhere. Closing the backup ends the worker. The browser can keep a copy of the text in its own memory until it is cleaned up, which the page cannot control.
- Contents of messages, notes and file names are shown as text. A message, a file name, a note and a picture file with script in them run nothing, which is tested.
- A key count above 20,000,000 (first round) or 1,000,000 (second round) is refused before any work is done.

### Memory

Measured with a generated backup of 100,000 files and 50,000 messages, driven by Playwright on a Mac. The browser itself holds the list of the files before the page does anything: about 2.2 GB in Chromium and 2.7 GB in Firefox, all processes together. What the page and its worker add is about 130 to 400 MB (the renderer of Chromium peaked at 902 MB, the content process of Firefox at 1.35 GB). WebKit was not measured. The page warns before a backup of more than 50,000 files that a computer with enough free memory is needed. A real picker may cost less than the test tool; that was not measured.

### Limits

- Files are decrypted piece by piece, 4 MiB at a time. A browser that can write to a file (Chromium) saves a large file the same way. Other browsers collect the pieces and offer one download, and refuse a file above 1 GB with a message.
- A database (messages, contacts, notes, the file list) is held in memory once, and one above 1 GB is refused with a message.
- Messages in the newer form (a typed stream) are read for their text only. Edits, mentions and formatting are not read, and a message whose text cannot be read is marked as such and counted.
- HEIC photos are shown where the browser can show them (Safari) and otherwise named, and videos can only be saved. Dates of photos come from the photo library of the backup, and from the file when the library cannot be read, which the Report says.
- Not in it: changing or restoring a backup, finding a lost password, WhatsApp, health data, iCloud backups.

## Development

```sh
make setup
make dev
make check
```

Vite builds the site. See [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/architecture.md](docs/architecture.md).

## License

[MIT](LICENSE)
