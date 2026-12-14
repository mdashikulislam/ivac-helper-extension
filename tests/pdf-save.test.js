'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    DEFAULT_PRIMARY_MARK, primaryMarkProblem, hasPrimaryMark, primaryName, parentFolder, rename, writeBack,
} = require('../pdf-save.js');

/** An in-memory stand-in for a FileSystemFileHandle in a folder of `files` (name -> bytes). */
function fakeHandle(files, name) {
    let current = name;
    let clock = 1000;
    const stamps = new Map([[name, clock]]);
    return {
        kind: 'file',
        async getFile() {
            return new File([files.get(current)], current, { lastModified: stamps.get(current) });
        },
        async createWritable() {
            const chunks = [];
            return {
                write: async (b) => { chunks.push(b); },
                close: async () => { files.set(current, Buffer.concat(chunks.map((c) => Buffer.from(c)))); stamps.set(current, ++clock); },
                abort: async () => { },
            };
        },
        async move(newName) { // like Chrome: replaces a file that already has the name
            files.set(newName, files.get(current));
            stamps.set(newName, stamps.get(current));
            files.delete(current);
            current = newName;
        },
        touch() { stamps.set(current, ++clock); },
    };
}

const bytes = (s) => new Uint8Array(Buffer.from(s));

test('puts the mark before the extension at the end, or first at the start', () => {
    assert.equal(primaryName('Rahim.pdf', '--pp', 'end'), 'Rahim--pp.pdf');
    assert.equal(primaryName('BGDDW8A1 RAHIM.PDF', '--pp', 'end'), 'BGDDW8A1 RAHIM--pp.PDF');
    assert.equal(primaryName('Rahim.pdf', '--pp', 'start'), '--ppRahim.pdf');
    assert.equal(primaryName('no extension', '_P', 'end'), 'no extension_P');
});

test('knows a name that already carries the mark, in any case or place', () => {
    assert.equal(hasPrimaryMark('Rahim--pp.pdf', '--pp'), true);
    assert.equal(hasPrimaryMark('--PPRahim.pdf', '--pp'), true);
    assert.equal(hasPrimaryMark('Rahim.pdf', '--pp'), false);
});

test('accepts the default mark and refuses ones a file name cannot hold', () => {
    assert.equal(primaryMarkProblem(DEFAULT_PRIMARY_MARK), '');
    assert.match(primaryMarkProblem(''), /Enter a mark/);
    assert.match(primaryMarkProblem(' --pp'), /No spaces/);
    assert.match(primaryMarkProblem('a/b'), /cannot contain/);
    assert.match(primaryMarkProblem('x'.repeat(21)), /at most 20/);
    assert.match(primaryMarkProblem('..'), /only dots/);
});

/** A fake folder (name -> bytes) with one subfolder, enough for parentFolder() and rename(). */
function fakeFolder({ moveRefused = false } = {}) {
    const files = new Map();
    const sub = {
        kind: 'directory', name: 'Set-04',
        async getFileHandle(name, opts = {}) {
            if (!files.has(name)) {
                if (!opts.create) throw new DOMException('missing', 'NotFoundError');
                files.set(name, new Uint8Array());
            }
            return fileIn(name);
        },
        async removeEntry(name) { files.delete(name); },
    };
    function fileIn(startName) {
        let current = startName;
        return {
            kind: 'file', folder: sub,
            async getFile() { return new File([files.get(current)], current, { lastModified: 5 }); },
            async createWritable() {
                const chunks = [];
                return { write: async (b) => { chunks.push(Buffer.from(b)); }, close: async () => { files.set(current, Buffer.concat(chunks)); }, abort: async () => { } };
            },
            async move(dir, newName) {
                if (moveRefused) throw new DOMException('not allowed', 'NotAllowedError');
                files.set(newName, files.get(current)); files.delete(current); current = newName;
            },
        };
    }
    const top = {
        kind: 'directory', name: 'FIle',
        async resolve(h) { return h?.folder === sub ? ['Set-04', 'x.pdf'] : null; },
        async getDirectoryHandle(name) { if (name !== 'Set-04') throw new DOMException('missing', 'NotFoundError'); return sub; },
    };
    return { files, sub, top, add(name, data) { files.set(name, data); return fileIn(name); } };
}

test('finds the subfolder holding the file inside the allowed folder', async () => {
    const f = fakeFolder();
    const handle = f.add('Rahim.pdf', bytes('pdf'));

    assert.equal(await parentFolder(f.top, handle), f.sub);
    assert.equal(await parentFolder(f.top, { kind: 'file' }), null);
});

test('renames the file within its folder', async () => {
    const f = fakeFolder();
    const handle = f.add('Rahim.pdf', bytes('pdf'));

    const result = await rename(handle, f.sub, 'Rahim--pp.pdf');

    assert.deepEqual([...f.files.keys()], ['Rahim--pp.pdf']);
    assert.equal((await result.handle.getFile()).name, 'Rahim--pp.pdf');
});

test('when Chrome refuses the rename, saves under the new name and removes the old one', async () => {
    const f = fakeFolder({ moveRefused: true });
    const handle = f.add('Rahim.pdf', bytes('the pdf'));

    const result = await rename(handle, f.sub, 'Rahim--pp.pdf');

    assert.deepEqual([...f.files.keys()], ['Rahim--pp.pdf']);
    assert.equal(Buffer.from(f.files.get('Rahim--pp.pdf')).toString(), 'the pdf');
    assert.equal((await result.handle.getFile()).name, 'Rahim--pp.pdf');
});

test('never replaces a file that already has the new name', async () => {
    const f = fakeFolder();
    const handle = f.add('Rahim.pdf', bytes('new'));
    f.add('Rahim--pp.pdf', bytes('older primary'));

    await assert.rejects(rename(handle, f.sub, 'Rahim--pp.pdf'), /already in that folder/);
    assert.equal(Buffer.from(f.files.get('Rahim--pp.pdf')).toString(), 'older primary');
    assert.equal(Buffer.from(f.files.get('Rahim.pdf')).toString(), 'new');
});

test('writes the file and reads it back', async () => {
    const files = new Map([['Rahim.pdf', bytes('old')]]);
    const handle = fakeHandle(files, 'Rahim.pdf');
    const loaded = (await handle.getFile()).lastModified;

    await writeBack(handle, bytes('new contents'), loaded);

    assert.equal(Buffer.from(files.get('Rahim.pdf')).toString(), 'new contents');
});

test('refuses to overwrite a file changed on disk since it was loaded', async () => {
    const files = new Map([['Rahim.pdf', bytes('old')]]);
    const handle = fakeHandle(files, 'Rahim.pdf');
    const loaded = (await handle.getFile()).lastModified;
    handle.touch();

    await assert.rejects(writeBack(handle, bytes('new'), loaded), /changed on disk/);
    assert.equal(Buffer.from(files.get('Rahim.pdf')).toString(), 'old');
});
