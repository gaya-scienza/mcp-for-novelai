/** Offline options for the reference image library. */
const types = ['character', 'style', 'character_style', 'outfit'];
const ref = { name: 'ref', required: true };
const group = { type: 'string', value: '<group>' };
const limit = { type: 'int', value: '<n>', help: '1–100 per page.' };
const offset = { type: 'int', value: '<n>', help: 'Rows to skip.' };
const thumb = { type: 'flag', help: 'Save the ≤384 px thumbnail instead of the original.' };
const fields = {
  name: { type: 'string', value: '<name>' }, group,
  type: { type: 'enum', values: types, value: types.join('|') },
  'same-outfit': { type: 'flag', help: 'Prefer the same outfit (character or character_style on V5).' },
  'no-same-outfit': { type: 'flag' },
  strength: { type: 'number', value: '<0–5>', help: 'Default 1. V4.5 and Vibe: at most 1.' },
  fidelity: { type: 'number', value: '<0–1>', help: 'V4.5 only.' },
  vibe: { type: 'flag', help: 'Vibe Transfer preset (not supported in the queue).' },
  'info-extracted': { type: 'number', value: '<0–1>' }, notes: { type: 'string', value: '<text>' },
  'source-url': { type: 'string', value: '<url>' }, 'source-author': { type: 'string', value: '<name>' },
};
const command = (action, summary, options, positionals = [ref]) => ({ path: ['ref', action], summary, options, positionals, tools: 'asset_library' });
export const refCommands = Object.freeze([
  command('add', 'Save one local image, a history original or a captured history input as a reusable reference.', {
    ...fields, 'from-history': { type: 'string', value: '<historyId>' }, 'from-input': { type: 'string', value: '<historyId>' },
    slot: { type: 'string', value: 'source|reference[:index]', help: 'With --from-input. Reference indices start at 0.' },
  }, [{ name: 'file' }]),
  command('list', 'Search reference images, optionally within a group.', {
    query: { type: 'string', alias: 'q', value: '<text>' }, group,
    type: { type: 'enum', values: [...types, 'vibe'], value: [...types, 'vibe'].join('|') },
    archived: { type: 'flag', help: 'Include archived references.' }, offset, limit, all: { type: 'flag', help: 'Fetch every remaining page.' },
  }, []),
  command('show', 'Read a reference by exact name or ID, with notes and history use count.', { group }),
  command('save', 'Save the original reference image or a thumbnail.', {
    group, thumb, original: { type: 'flag', help: 'Original bytes (default).' }, out: { type: 'string', alias: 'o', value: '<file>', required: true },
  }),
  command('set', 'Edit or archive a reference at its current revision.', {
    ...fields, 'in-group': { ...group, help: 'Select by current group; --group sets the new group.' },
    precise: { type: 'flag' }, archive: { type: 'flag' }, unarchive: { type: 'flag' },
  }),
  command('rm', 'Move a reference to Recently Deleted or preview its impact.', { group, preview: { type: 'flag' } }),
  command('uses', 'List history images that used this reference.', { group, offset, limit, archived: { type: 'flag' } }),
]);
