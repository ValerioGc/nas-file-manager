# nas-file-manager

External application for the NAS launcher: it browses files and folders, searches, manages files and creates shortcuts to folders on the NAS desktop. Every repository stands on its own and produces an archive the launcher can install.

## Local start

Requires Node.js 24, pnpm and Rust/Cargo.

```bash
pnpm install
pnpm run build
pnpm run backend:dev
```

In a second terminal:

```bash
pnpm run dev
```

Vite serves the UI on `http://127.0.0.1:1420/` and forwards `api/...` to the backend over a Unix socket. `NAS_APP_SOCKET` changes the path of the socket. The main APIs are GET `api/files`, GET `api/search`, GET `api/launcher/search` and the file operations of the Explorer backend.

Explorer is a web application only, with one interface for every screen. The bar at the top shows the path and, before it, goes back to the place shown before in the window (folders, favourites, shared folders and trash, up to 50 steps), up to the folder above and home to the drives. The trash has no path and shows no bar, and the side menu leads out of it. The settings are at the bottom of the side menu. On a phone the side menu comes in from the left with the button of the header, a tap opens folders and archives, and the details of a file, in a window, carry its actions. Settings and favourites are kept by the backend, in a SQLite database of the app (never the launcher's): they apply to every browser that opens the NAS. The database uses `NAS_DB_PATH` when set, otherwise `$STATE_DIRECTORY/file-manager.sqlite3`; in development it is created in `backend/data/`. Only the language and the open or closed side panels stay in the browser. In development, `FS_EXPLORER_ROOT` points to the test directory. On the NAS the manifest asks for `/srv/storage` and the launcher, granting it, sets `NAS_STORAGE_ROOT` and `NAS_STORAGE_REGISTRY`, which take precedence: the backend shows only the authorized volumes, with stable logical paths based on UUIDs. An empty registry produces an empty root, never the directory of the system.

**Images.** A double click on an image opens it in Picture Manager (`nas-picture-manager`) when it is installed on the NAS. The formats are png, jpg, jpeg, webp, gif, bmp, tif, tiff and ico. On a window narrower than 1100 pixels, where the details cover the list, they appear only once a double click is no longer possible.

**Text files.** A double click on a text file, such as txt, md, log, csv, json, xml, yaml, ini or a source file, opens it in Text Editor (`nas-text-editor`) when it is installed on the NAS.

**Audio files.** A double click on an audio file plays it in Music Library (`nas-music-library`) when it is installed on the NAS. The formats are mp3, flac, m4a, ogg and wav.

**PDF documents.** A double click on a PDF opens it in Docs Reader (`nas-docs-reader`) when it is installed on the NAS.

**Folders in sync.** A folder kept in sync with a computer by NAS Sync Manager has a blue badge with two arrows at the lower right of its icon, beside the badge of the network sharing when it has both. The badge goes away when the sync is removed. The favourites keep a folder as it was when it was added, without the badge.

**Network sharing.** From the menu of a folder, _Share on the network_ makes it visible to the computers of the local network with Samba (SMB): from Windows `\\nas-address\name`, from Linux `smb://nas-address/name`. The window chooses the permissions (read only, or read and write) and whether to protect it with the password of the account: the password goes to the gateway (`PUT /auth/account/share-password`), which checks it and passes it to Samba, and the app never sees it. The list is in the database of the app (`GET`/`PUT`/`DELETE api/shares`) and goes to the launcher at every change and at start (`PUT /api/apps/self/shares` on `NAS_LAUNCHER_SOCKET`), which configures Samba and opens port 445 to the local network only while a share exists. Renaming, moving or deleting a shared folder carries the share with it. The manifest asks for `permissions.shares` and the Debian package `samba`. In development, without the launcher, the entry does not show.

**Encryption.** Once the encryption engine is installed and active from the Security Center, an encrypted file has a lock at the lower right of its icon, read from its header and not from the extension. The menu offers _Encrypt_ on files not yet encrypted and on folders, and _Decrypt_ on encrypted files and on folders, for one item or a selection. Encrypting asks who opens the files, the default password or a password of their own of at least 14 characters, entered twice. The encrypted file keeps its name with `.gpg` added (`photo.jpg.gpg`), and the original is removed once the copy has been verified. The saved previews of the images are removed first. Decrypting and opening ask the password and say whether the file uses the default one or its own. When a selection holds files with different passwords, the password opens the files it fits and is asked again for the others. The _Remember for 5 minutes_ box, off by default, lets the engine keep it in memory. A double click on an encrypted image or text file of up to 100 MB opens it in memory, and nothing is written in clear on the disk. The progress also shows among the NAS operations of the launcher, where it can be stopped. The page sends the paths it shows to the backend (`api/cipher`, `api/cipher/inspect`, `api/cipher/jobs`, `api/cipher/jobs/{id}`, `api/cipher/preview`), which turns them into paths on disk and asks the launcher on its socket. The manifest asks for `permissions.cipher`. In development, without the launcher, the entries do not show.

**Cloud disks.** While a cloud disk is connected in nas-disk-manager, the side menu has a _Cloud disks_ entry that opens its folders, read only. The selected files and folders are restored to a folder of the NAS, one restore at a time, keeping their date and never replacing a file already there, since a taken name gets a number. With the encryption engine active, the window that chooses the folder offers to decrypt the encrypted copies, and the password is asked once the restore ends. Otherwise they come back encrypted and open with _Decrypt_. The files of a cloud disk are not in the search, in the previews or among the favourites.

For structure, tests and checks see [DEVELOPMENT.md](DEVELOPMENT.md). The contract for installation, search and communication with the launcher is in [APPS.md](APPS.md); packaging and release are in [NAS.md](NAS.md).

Explorer also exposes the NAS `file-picker`: the launcher opens it with `nasPicker`, `multiple`,
optional comma-separated `extensions` and an initial `directory`. The simplified view offers
browsing, search and confirmation without operations that change files. The result holds logical
paths and relative download URLs `api/...`.
