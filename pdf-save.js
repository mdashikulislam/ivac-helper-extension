// Writes a corrected PDF back into the file it was loaded from, using the
// File System Access API: a dropped file (from Finder / Explorer) or one picked
// with showOpenFilePicker comes with a handle that can be written to once the
// user allows it in Chrome's own prompt. Files from a plain <input type=file>
// have no handle; the caller downloads a copy for those.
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

    root.IvacPdfSave = { canPick, handleFromDrop, pickPdf, canWrite, writeBack };
})(globalThis);
