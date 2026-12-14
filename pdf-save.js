// Writes a corrected PDF back into the file it was loaded from, using the
// File System Access API: a dropped file (from Finder / Explorer) or one picked
// with showOpenFilePicker comes with a handle that can be written to once the
// user allows it in Chrome's own prompt. Files from a plain <input type=file>
// have no handle, so they cannot be saved.
//
// Chrome only lets a page rename a file inside a folder the user has allowed;
// access to the file alone is not enough. The folder is asked for on the first
// edit of a file from a new folder (the picker opens in that file's folder).
//
// Loaded as a content script before content.js; exposes `IvacPdfSave`.
(function (root) {
    'use strict';

    const PDF_TYPES = [{ description: 'PDF', accept: { 'application/pdf': ['.pdf'] } }];
    const READ_WRITE = { mode: 'readwrite' };

    const canPick = () => typeof root.showOpenFilePicker === 'function';

    /**
     * The handle of the file dropped in `event`, or null. Must be called
     * synchronously inside the drop handler: the browser empties the drag data
     * as soon as the handler yields.
     * @returns {Promise<FileSystemFileHandle|null>}
     */
    function handleFromDrop(event) {
        const item = [...(event.dataTransfer?.items || [])].find((i) => i.kind === 'file');
        if (!item || typeof item.getAsFileSystemHandle !== 'function') return Promise.resolve(null);
        return item.getAsFileSystemHandle().then((h) => (h && h.kind === 'file' ? h : null), () => null);
    }

    /**
     * Opens Chrome's file picker for one PDF. Rejects with an AbortError when
     * the user cancels.
     * @returns {Promise<{ file: File, handle: FileSystemFileHandle }>}
     */
    async function pickPdf() {
        const [handle] = await root.showOpenFilePicker({ types: PDF_TYPES, multiple: false });
        return { file: await handle.getFile(), handle };
    }

    /**
     * Whether the page may write to `handle`, asking the user if it has not
     * been allowed yet. Must run while the click that started it is still
     * fresh, i.e. before any slow work.
     */
    async function canWrite(handle) {
        if (await handle.queryPermission(READ_WRITE) === 'granted') return true;
        return (await handle.requestPermission(READ_WRITE)) === 'granted';
    }

    const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

    /**
     * Replaces the file's contents with `bytes`, then reads it back to confirm.
     * Refuses when the file changed on disk since `expectedLastModified`, so a
     * newer version saved by someone else is never overwritten. Chrome writes
     * to a temporary file and swaps it in on close, so a failure part-way
     * leaves the old file whole.
     * @returns {Promise<number>} the file's new lastModified
     */
    async function writeBack(handle, bytes, expectedLastModified) {
        const before = await handle.getFile();
        if (before.lastModified !== expectedLastModified) {
            throw new Error(`${before.name} changed on disk after it was loaded; drop it again.`);
        }
        const writable = await handle.createWritable();
        try {
            await writable.write(bytes);
            await writable.close();
        } catch (e) {
            await writable.abort().catch(() => { });
            throw e;
        }
        const after = await handle.getFile();
        if (!sameBytes(new Uint8Array(await after.arrayBuffer()), bytes)) {
            throw new Error(`${after.name} did not read back as written; check the file.`);
        }
        return after.lastModified;
    }

    // ─── Primary mark (old-bgd-finder's "Make Primary") ──────────────────
    // A corrected file is renamed to carry a mark such as "--pp", so it is
    // easy to tell apart: at the end, before the extension ("X.pdf" ->
    // "X--pp.pdf"), or at the start ("--ppX.pdf").

    const DEFAULT_PRIMARY_MARK = '--pp';
    const PRIMARY_MARK_MAX_LENGTH = 20;
    const MARK_POSITIONS = ['end', 'start'];

    /** Why `mark` cannot be used in a file name, or '' when it is fine (old-bgd-finder's rule). */
    function primaryMarkProblem(mark) {
        if (!mark) return 'Enter a mark, e.g. --pp.';
        if (mark !== mark.trim()) return 'No spaces at the start or end.';
        if (mark.length > PRIMARY_MARK_MAX_LENGTH) return `Use at most ${PRIMARY_MARK_MAX_LENGTH} characters.`;
        if (/[\\/:*?"<>|\x00-\x1f]/.test(mark)) return 'File names cannot contain \\ / : * ? " < > |';
        if (/^\.+$/.test(mark)) return 'Use something other than only dots.';
        return '';
    }

    /** Whether `name` already carries the mark, anywhere and in any case. */
    const hasPrimaryMark = (name, mark) => String(name).toLowerCase().includes(String(mark).toLowerCase());

    /** `name` with the mark added at `position` ('end' = before the extension, 'start' = first). */
    function primaryName(name, mark, position) {
        if (position === 'start') return `${mark}${name}`;
        return name.replace(/(\.[^.]+)?$/, (ext) => `${mark}${ext}`);
    }

    /**
     * Renames the file in its folder. The handle keeps pointing at it under
     * the new name. NOTE: Chrome replaces a file that already has `newName`.
     * @returns {Promise<number>} the file's lastModified after the rename
     */
    // Given a file handle, Chrome opens the folder picker in that file's own folder.
    const pickFolder = (startIn) => root.showDirectoryPicker({ mode: 'readwrite', startIn });

    /**
     * The folder directly holding `fileHandle`, found inside the allowed `folder`
     * (at any depth), or null when the file is not inside it.
     * @returns {Promise<FileSystemDirectoryHandle|null>}
     */
    async function parentFolder(folder, fileHandle) {
        const path = await folder.resolve(fileHandle);
        if (!path) return null;
        let dir = folder;
        for (const name of path.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
        return dir;
    }

    async function hasFile(dir, name) {
        try {
            await dir.getFileHandle(name);
            return true;
        } catch (e) {
            if (e?.name === 'NotFoundError') return false;
            throw e;
        }
    }

    // Writes `handle`'s contents to a new file `newName` in `parent`, then removes the old name.
    async function copyThenRemove(handle, parent, newName) {
        const file = await handle.getFile();
        const copy = await parent.getFileHandle(newName, { create: true });
        const writable = await copy.createWritable();
        try {
            await writable.write(await file.arrayBuffer());
            await writable.close();
        } catch (e) {
            await writable.abort().catch(() => { });
            await parent.removeEntry(newName).catch(() => { });
            throw e;
        }
        await parent.removeEntry(file.name);
        return copy;
    }

    /**
     * Renames the file to `newName` within `parent`, the folder holding it. Never
     * replaces another file. Returns the renamed file's handle and lastModified.
     * @returns {Promise<{handle: FileSystemFileHandle, lastModified: number}>}
     */
    async function rename(handle, parent, newName) {
        if (await hasFile(parent, newName)) throw new Error(`a file named ${newName} is already in that folder`);
        let renamed = handle;
        try {
            await handle.move(parent, newName);
        } catch (e) {
            if (e?.name !== 'NotAllowedError' && e?.name !== 'NotSupportedError') throw e;
            renamed = await copyThenRemove(handle, parent, newName);
        }
        const file = await renamed.getFile();
        if (file.name !== newName) throw new Error(`the file is still called ${file.name}`);
        return { handle: renamed, lastModified: file.lastModified };
    }

    const api = {
        canPick, handleFromDrop, pickPdf, canWrite, writeBack,
        DEFAULT_PRIMARY_MARK, MARK_POSITIONS, primaryMarkProblem, hasPrimaryMark, primaryName, pickFolder, parentFolder, rename,
    };
    root.IvacPdfSave = api;
    if (typeof module === 'object' && module.exports) module.exports = api;
})(globalThis);
