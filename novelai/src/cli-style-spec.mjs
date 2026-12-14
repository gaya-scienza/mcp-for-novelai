/**
 * The `nai style` commands: their paths, positionals, options and help, in the shape of src/cli-spec.mjs COMMANDS
 * (spread into it). Pure and import-free, so the parser stays offline; src/cli-style.mjs runs them.
 *
 * A style is named by its exact id or its exact name (a name two presets share is refused); never a fuzzy match.
 */
const style = { name: 'style', required: true };
const expectedRevision = { type: 'int', value: '<n>', help: 'Refuse the update unless the preset is still at this revision (default: the revision just read).' };

export const styleCommands = Object.freeze([
  { path: ['style', 'list'], summary: 'List style presets (id, name, revision), marking the CLI default.', tools: 'asset_library',
    options: { query: { type: 'string', alias: 'q', value: '<text>', help: 'The library\'s text search.' }, archived: { type: 'flag', help: 'Include archived presets.' } } },
  { path: ['style', 'show'], positionals: [style], summary: 'Read one style preset in full, by exact id or exact name.', tools: 'asset_library' },
  { path: ['style', 'create'], summary: 'Create a style preset from a JSON patch file (the shape nai style export writes; name is required).', tools: 'asset_library',
    options: { file: { type: 'string', alias: 'f', required: true, value: '<patch.json>', help: 'The preset fields (- for stdin).' } },
    notes: 'Every run makes another preset: do not repeat it to be sure; nai style list shows what exists.' },
  { path: ['style', 'update'], positionals: [style], summary: 'Update a style preset from a JSON patch file; each field given replaces the stored value as a whole.', tools: 'asset_library',
    options: { file: { type: 'string', alias: 'f', required: true, value: '<patch.json>', help: 'The fields to replace (- for stdin).' }, 'expected-revision': expectedRevision } },
  { path: ['style', 'export'], positionals: [style], summary: 'Write a style preset as a JSON patch file that nai style create / update take.', tools: 'asset_library',
    options: { output: { type: 'string', alias: 'o', required: true, value: '<file.json>', help: 'The file to write (folders are created, an existing file is replaced).' } } },
  { path: ['style', 'default'], summary: 'Show the CLI\'s default style preset (kept by nai only, not in the app\'s settings).', tools: 'asset_library' },
  { path: ['style', 'default', 'set'], positionals: [style], summary: 'Make a style preset the CLI default (stored by id).', tools: 'asset_library' },
  { path: ['style', 'default', 'clear'], summary: 'Forget the CLI default style preset. Calls nothing.' },
]);
