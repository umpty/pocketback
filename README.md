<img src=".github/logo.svg" width="72" height="72" alt="">

# pocketback

Open your own encrypted iPhone backup in the browser and read or save what is in it, without installing anything and without sending anything.

## Install and update

Open <https://umpty.org/pocketback/>. A reload is the update.

To host it yourself, unpack `pocketback-v<version>.tar.gz` from the [latest release](https://github.com/umpty/pocketback/releases/latest) and serve the directory in it with any web server. Replace the directory to update.

## Usage

1. Choose the folder of the backup. It is the folder that holds `Manifest.plist`, or a folder that holds several such folders, of which the page then lists device and date. The page says before you choose where backups are on your system. The browser may ask whether to upload the files: nothing is uploaded, and the page makes no request at all.
2. The page shows the name of the device, its iOS version and the date, without the password. Enter the password you set for the backup and press Open. Opening makes the key from the password, which takes some seconds for a backup of a recent iOS.
3. Read what is in it in the tabs: Photos by month, Messages (every message of a group with its sender), Contacts, Notes (those in Recently Deleted are marked), Voice, All files and Report. Photos says how many are shown, how many are in the backup but not readable, and how many only live in iCloud as far as the photo library tells it. Messages says how many are shown, how many are not readable, and how many attachments are not in the backup.

   A name from the contacts stands beside a number only when one contact fits, and the full number stays beside the name. A contact saved without a country code is matched by the rest of the number. A number saved without its area code gets no name.
4. Open a file to see it (pictures, text, audio), Save to keep it, or tick files and press Save as archive for one zip file.
5. Close backup ends the worker that holds the keys and clears the page.

A wrong password, an incomplete folder, a backup of an unknown version and a backup that is not encrypted each give a message, and no lists. Every file that is damaged, missing or protected with a key that the password does not open is named and counted in the Report. The Report also says how many files are not checked yet, because the page reads the end of every file in the background.

### The folder where Finder and iTunes keep backups

On a Mac the folder is `~/Library/Application Support/MobileSync/Backup`. macOS hides it and keeps programs out of it, but choosing it yourself in the window of the browser hands it to the page. Safari, Chrome and Firefox open it there, without a copy and without changing anything in System Settings:

1. Press Choose backup folder.
2. In the window that opens, press Shift-Command-G, type `~/Library/Application Support/MobileSync/Backup` and press Return.
3. Press Upload. When Chrome or Firefox then ask about uploading the files, choose Upload: nothing leaves the computer. Their first choice is Cancel.

When that folder holds several backups, the page lists them with device and date.

On Windows the folder is `%APPDATA%\Apple Computer\MobileSync\Backup` or, for the Microsoft Store version, `%USERPROFILE%\Apple\MobileSync\Backup`. When the browser refuses a folder, copy it first and open the copy.

### Privacy

- The page sends and loads nothing after it has loaded. Its Content Security Policy forbids every connection, and the worker that reads the backup is started from the page so that it inherits the policy.
- The backup is only read. The page gets the files read only from the browser and has no way to write to the folder.
- The password field is not one that the password store of the browser offers to keep.
- The password lives in memory only. It is cleared from the field when it is sent, wiped in the worker after the key is made, and not stored anywhere. Closing the backup ends the worker. The browser can keep a copy of the text in its own memory until it is cleaned up, which the page cannot control.
- Contents of messages, notes and file names are shown as text. A message, a file name, a note and a picture file with script in them run nothing.
- A key count above 20,000,000 (first round) or 1,000,000 (second round) is refused before any work is done.

### Memory

A large backup needs a computer with enough free memory. With 100,000 files and 50,000 messages the browser uses about 2.6 GB (Chromium) to 2.8 GB (Firefox), most of it for the list of files before the backup is opened. The page says so before the password when a backup has more than 50,000 files.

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
