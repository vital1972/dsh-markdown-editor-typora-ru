import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_LOCK_SETTINGS, configureReferenceLock, decideMutation, insideDirectory, samePath,
} from '../lib/lock-policy.js';

const DOC = 'C:\\docs\\note.md';
const exec = (name, args = {}) => ({ name, arguments: args });

test.afterEach(() => configureReferenceLock(DEFAULT_LOCK_SETTINGS));

test('quoted file is blocked, another folder is allowed', () => {
  assert.equal(decideMutation({ quotedPath: DOC, exec: exec('write', { file_path: DOC }) }).kind, 'quoted');
  assert.equal(decideMutation({ quotedPath: DOC, exec: exec('write', { file_path: 'C:\\work\\report.docx' }) }).decision, 'allow');
});

test('workspace scope protects the folder only', () => {
  configureReferenceLock({ lockScope: 'workspace' });
  assert.equal(decideMutation({ quotedPath: DOC, exec: exec('write', { file_path: 'C:\\docs\\other.md' }) }).kind, 'workspace');
  assert.equal(decideMutation({ quotedPath: DOC, exec: exec('write', { file_path: 'C:\\docs\\sub\\x.md' }) }).kind, 'workspace');
  assert.equal(decideMutation({ quotedPath: DOC, exec: exec('write', { file_path: 'C:\\elsewhere\\x.md' }) }).decision, 'allow');
});

test('all scope blocks every write', () => {
  configureReferenceLock({ lockScope: 'all' });
  assert.equal(decideMutation({ quotedPath: DOC, exec: exec('edit', { file_path: 'C:\\anywhere\\x.txt' }) }).kind, 'all');
});

test('office can be disabled independently', () => {
  assert.equal(decideMutation({ quotedPath: DOC, exec: exec('office_edit', { doc: 'C:\\work\\letter.docx' }) }).decision, 'allow');
  configureReferenceLock({ allowOffice: false });
  assert.equal(decideMutation({ quotedPath: DOC, exec: exec('office_edit', { doc: 'C:\\work\\letter.docx' }) }).kind, 'office');
});

test('non-markdown targets can be refused', () => {
  configureReferenceLock({ allowOtherExtensions: false });
  assert.equal(decideMutation({ quotedPath: DOC, exec: exec('write', { file_path: 'C:\\work\\run.py' }) }).kind, 'extension');
  assert.equal(decideMutation({ quotedPath: DOC, exec: exec('write', { file_path: 'C:\\work\\notes.md' }) }).decision, 'allow');
  assert.equal(decideMutation({ quotedPath: DOC, exec: exec('office_edit', { doc: 'C:\\work\\letter.docx' }) }).decision, 'allow');
});

test('scripts and pathless writes stay blocked', () => {
  assert.equal(decideMutation({ quotedPath: DOC, exec: exec('pwsh', { command: 'rm -rf /' }) }).kind, 'script');
  assert.equal(decideMutation({ quotedPath: DOC, exec: exec('write', {}) }).kind, 'pathless');
});

test('path helpers: same path, folder containment', () => {
  assert.equal(samePath('C:\\Docs\\Note.md', 'c:\\docs\\note.md'), process.platform === 'win32');
  assert.equal(insideDirectory(DOC, 'C:\\docs'), false);
  assert.equal(insideDirectory(DOC, 'C:\\docs\\sub'), true);
  assert.equal(insideDirectory(DOC, 'C:\\docs2\\x.md'), false);
});
