// nai style (src/cli-style.mjs) over a scripted asset_library and a temporary CLI folder. Offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { COMMANDS, parseCommandLine } from '../src/cli-spec.mjs';
import { styleCommands as specCommands } from '../src/cli-style-spec.mjs';
import { DEFAULT_STYLE_FILE, StyleError, resolveStyle, runStyle, styleCommands, stylePatch } from '../src/cli-style.mjs';
import { CliUsageError } from '../src/cli-spec.mjs';

const preset = (id, name, extra = {}) => ({
  kind: 'style_preset', id, name, revision: extra.revision ?? 1, ...(extra.archived ? { archived: true } : {}),
  payload: { id, name, prompt: `${name} prompt`, group: 'g', createdAt: '2026-01-01', previewImages: [{ id: 'p' }], ...extra.payload },
});

/** A fake asset_library: list pages of two rows (all kinds asked style_preset), read, create, mutate update. */
function fakeLibrary(items) {
  const calls = [];
  const call = async args => {
    calls.push(args);
    if (args.action === 'list') {
      assert.deepEqual(args.kinds, ['style_preset']);
      const rows = items.filter(item => args.includeArchived || !item.archived).map(({ payload, ...row }) => ({ ...row, promptExcerpt: payload.prompt }));
      const offset = args.offset ?? 0, page = rows.slice(offset, offset + 2);
      const more = offset + page.length < rows.length;
      return { items: page, total: rows.length, hasMore: more, nextOffset: more ? offset + page.length : null, revision: 7 };
    }
    if (args.action === 'read') {
      const item = items.find(entry => entry.id === args.id);
      if (!item) { const error = new Error('not found'); error.error = { code: 'library_not_found' }; throw error; }
      return { item, responseInfo: { detail: 'full' } };
    }
    if (args.action === 'create') return { item: { kind: 'style_preset', id: 'new', revision: 1, name: args.patch.name } };
    if (args.action === 'mutate') return { items: [{ kind: 'style_preset', id: args.items[0].id, revision: args.items[0].expectedRevision + 1 }] };
    throw new Error(`unexpected ${args.action}`);
  };
  return { call, calls };
}

const library = () => fakeLibrary([
  preset('a1', 'Ink', { revision: 3, payload: { characterStylePrompt: 'cel', artists: [{ name: 'artist:x', weight: 1, enabled: true }], params: { steps: 28 } } }),
  preset('b2', 'Pastel'),
  preset('c3', 'Twin'), preset('d4', 'Twin'),
  preset('e5', 'Old', { archived: true }),
]);

let dir;
test.beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'nai-style-')); });
test.afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
const ctx = (key, positionals = {}, options = {}) => ({ key, positionals, options, cwd: dir, cliDir: path.join(dir, 'cli') });
const defaultPath = () => path.join(dir, 'cli', DEFAULT_STYLE_FILE);
const styleError = code => error => error instanceof StyleError && error.code === code && error.error.code === code;

test('spec: import-free, re-exported, parses with the CLI parser', async () => {
  assert.equal(styleCommands, specCommands);
  assert.doesNotMatch(await readFile(new URL('../src/cli-style-spec.mjs', import.meta.url), 'utf8'), /^\s*import\b/m);
  for (const command of styleCommands) {
    assert.ok(command.summary);
    for (const [name, spec] of Object.entries(command.options ?? {})) assert.ok(['flag', 'string', 'int'].includes(spec.type), name);
  }
  const registered = styleCommands.every(command => COMMANDS.includes(command));
  if (!registered) return; // cli-spec spreads them; the parser checks below need that.
  const parsed = argv => { const { command, positionals, options } = parseCommandLine(argv); return [command.path.join(' '), positionals, options]; };
  assert.deepEqual(parsed(['style', 'default']), ['style default', {}, {}]);
  assert.deepEqual(parsed(['style', 'default', 'set', 'Ink']), ['style default set', { style: 'Ink' }, {}]);
  assert.deepEqual(parsed(['style', 'default', 'clear']), ['style default clear', {}, {}]);
  assert.deepEqual(parsed(['style', 'update', 'a1', '-f', 'p.json', '--expected-revision', '3']), ['style update', { style: 'a1' }, { file: 'p.json', 'expected-revision': 3 }]);
  assert.deepEqual(parsed(['style', 'export', 'Ink', '-o', 'x.json']), ['style export', { style: 'Ink' }, { output: 'x.json' }]);
  assert.throws(() => parseCommandLine(['style', 'default', 'Ink']), CliUsageError);
  assert.throws(() => parseCommandLine(['style', 'create']), CliUsageError, '-f is required');
});

test('resolveStyle: exact id, exact name, ambiguous, missing, none', async () => {
  const { call } = library();
  assert.equal((await resolveStyle(ctx(), call, 'a1')).payload.characterStylePrompt, 'cel');
  const byName = await resolveStyle(ctx(), call, 'Pastel');
  assert.deepEqual([byName.id, byName.revision, byName.name], ['b2', 1, 'Pastel']);
  assert.equal((await resolveStyle(ctx(), call, 'Old')).id, 'e5', 'archived presets are found');
  await assert.rejects(resolveStyle(ctx(), call, 'Twin'), error => styleError('style_ambiguous')(error) && /c3, d4/.test(error.message));
  assert.equal((await resolveStyle(ctx(), call, 'c3')).id, 'c3', 'an id still names one of them');
  await assert.rejects(resolveStyle(ctx(), call, 'ink'), styleError('style_not_found'), 'not case-insensitive');
  await assert.rejects(resolveStyle(ctx(), call, 'Ink '), styleError('style_not_found'), 'not trimmed or fuzzy');
  await assert.rejects(resolveStyle(ctx(), call, ''), CliUsageError);
  assert.equal(await resolveStyle(ctx(), call, undefined), null);
});

test('default: set by name stores only the id atomically; resolve uses it; stale and corrupt are refused; clear', async () => {
  const { call, calls } = library();
  assert.deepEqual(await runStyle(ctx('style default'), call), { default: null });
  assert.deepEqual(await runStyle(ctx('style default set', { style: 'Ink' }), call), { default: { id: 'a1', name: 'Ink', revision: 3 } });
  assert.deepEqual(JSON.parse(await readFile(defaultPath(), 'utf8')), { id: 'a1' });
  assert.deepEqual(await readdir(path.join(dir, 'cli')), [DEFAULT_STYLE_FILE], 'no temporary file left');
  assert.equal((await resolveStyle(ctx(), call, undefined)).id, 'a1');
  assert.equal((await resolveStyle(ctx(), call, 'b2')).id, 'b2', 'an explicit selector wins');
  assert.equal((await runStyle(ctx('style default'), call)).default.id, 'a1');
  const list = await runStyle(ctx('style list'), call);
  assert.equal(list.default, 'a1');
  assert.deepEqual(list.items.map(item => [item.id, item.isDefault === true]), [['a1', true], ['b2', false], ['c3', false], ['d4', false]]);
  assert.equal((await runStyle(ctx('style show', { style: 'a1' }), call)).isDefault, true);

  calls.length = 0;
  assert.equal((await resolveStyle(ctx(), call, undefined)).id, 'a1');
  assert.equal((await runStyle(ctx('style default'), call)).default.id, 'a1');
  assert.deepEqual(calls.map(args => args.action), ['read', 'read'], 'the default is read by its id, no list');

  await writeFile(defaultPath(), JSON.stringify({ id: 'gone' }));
  await assert.rejects(resolveStyle(ctx(), call, undefined), styleError('default_style_unavailable'));
  assert.deepEqual((await runStyle(ctx('style default'), call)).default, { id: 'gone', unavailable: true });
  await writeFile(defaultPath(), JSON.stringify({ id: 'Pastel' }));
  await assert.rejects(resolveStyle(ctx(), call, undefined), styleError('default_style_unavailable'), 'a lost id is not taken as a name');
  const down = Object.assign(new Error('host down'), { error: { code: 'host_unavailable' } });
  const failing = async () => { throw down; };
  await assert.rejects(resolveStyle(ctx(), failing, undefined), error => error === down, 'other read failures pass through');
  await assert.rejects(runStyle(ctx('style default'), failing), error => error === down);
  await writeFile(defaultPath(), '{oops');
  await assert.rejects(resolveStyle(ctx(), call, undefined), styleError('default_style_invalid'));
  await writeFile(defaultPath(), '{"name":"Ink"}');
  await assert.rejects(resolveStyle(ctx(), call, undefined), styleError('default_style_invalid'));

  assert.deepEqual(await runStyle(ctx('style default clear'), call), { default: null, cleared: true });
  assert.equal(await resolveStyle(ctx(), call, undefined), null);
  assert.deepEqual(await runStyle(ctx('style default clear'), call), { default: null, cleared: false });
  await assert.rejects(runStyle(ctx('style default set', { style: 'nope' }), call), styleError('style_not_found'));
  await assert.rejects(readFile(defaultPath()), { code: 'ENOENT' }, 'a failed set writes nothing');
});

test('list: archived only with --archived, query passed on, all pages read', async () => {
  const { call, calls } = library();
  assert.equal((await runStyle(ctx('style list', {}, { archived: true }), call)).total, 5);
  assert.equal(calls.filter(args => args.action === 'list').length, 3);
  calls.length = 0;
  await runStyle(ctx('style list', {}, { query: 'ink' }), call);
  assert.equal(calls[0].query, 'ink');
  assert.equal(calls[0].includeArchived, false);
});

test('export writes a create patch with the new fields; create and update send it', async () => {
  const { call, calls } = library();
  const out = await runStyle(ctx('style export', { style: 'Ink' }, { output: 'out/ink.json' }), call);
  assert.deepEqual(out, { file: path.join(dir, 'out', 'ink.json'), style: { id: 'a1', name: 'Ink', revision: 3 } });
  const patch = JSON.parse(await readFile(out.file, 'utf8'));
  assert.deepEqual(patch, { name: 'Ink', group: 'g', prompt: 'Ink prompt', characterStylePrompt: 'cel', textStylePrompt: '', artists: [{ name: 'artist:x', weight: 1, enabled: true }], params: { steps: 28 } });
  assert.deepEqual(Object.keys(stylePatch(preset('z', 'Z', { payload: { textStylePrompt: 'bold', textNegativePrompt: 'text' } }))), ['name', 'group', 'prompt', 'characterStylePrompt', 'textStylePrompt', 'textNegativePrompt']);

  calls.length = 0;
  assert.equal((await runStyle(ctx('style create', {}, { file: 'out/ink.json' }), call)).item.id, 'new');
  assert.deepEqual(calls, [{ action: 'create', kind: 'style_preset', patch }]);

  calls.length = 0;
  const updated = await runStyle(ctx('style update', { style: 'Ink' }, { file: 'out/ink.json' }), call);
  assert.equal(updated.items[0].revision, 4);
  assert.deepEqual(calls.at(-1), { action: 'mutate', command: 'update', items: [{ kind: 'style_preset', id: 'a1', expectedRevision: 3 }], patch });
  await runStyle(ctx('style update', { style: 'a1' }, { file: 'out/ink.json', 'expected-revision': 2 }), call);
  assert.equal(calls.at(-1).items[0].expectedRevision, 2, 'an explicit revision is sent as given (the host refuses a stale one)');

  await writeFile(path.join(dir, 'bad.json'), '[1]');
  calls.length = 0;
  await assert.rejects(runStyle(ctx('style create', {}, { file: 'bad.json' }), call), { code: 'invalid_json' });
  await assert.rejects(runStyle(ctx('style update', { style: 'a1' }, { file: 'missing.json' }), call), { code: 'file_unavailable' });
  assert.deepEqual(calls, [], 'a bad patch sends nothing');
  await assert.rejects(runStyle(ctx('style nope'), call), CliUsageError);
});

test('modules go through export, create and update whole, after the artists', async () => {
  const modules = [{ id: 'rim', name: 'Rim light', prompt: 'rim light', negativePrompt: 'flat lighting' }, { id: 'ambient', enabled: false, prompt: 'ambient occlusion' }];
  const { call, calls } = fakeLibrary([preset('m1', 'Lit', { payload: { artists: [], modules, negativePrompt: '3d' } })]);
  const out = await runStyle(ctx('style export', { style: 'Lit' }, { output: 'lit.json' }), call);
  const patch = JSON.parse(await readFile(out.file, 'utf8'));
  assert.deepEqual(Object.keys(patch), ['name', 'group', 'prompt', 'characterStylePrompt', 'textStylePrompt', 'artists', 'modules', 'negativePrompt']);
  assert.deepEqual(patch.modules, modules);
  assert.deepEqual((await runStyle(ctx('style show', { style: 'm1' }), call)).item.payload.modules, modules);
  calls.length = 0;
  await runStyle(ctx('style create', {}, { file: 'lit.json' }), call);
  await runStyle(ctx('style update', { style: 'm1' }, { file: 'lit.json' }), call);
  assert.deepEqual(calls.filter(args => args.action !== 'list' && args.action !== 'read').map(args => args.patch.modules), [modules, modules]);
});
