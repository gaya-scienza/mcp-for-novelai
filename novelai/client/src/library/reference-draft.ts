import { createStore } from 'zustand';
import type { AssetItem } from '../asset-library/types';
import type { LibraryApi } from './api';
import { ensureReferenceGroup } from './data';
import { referenceParamsOf, referenceParamsPatch, type ReferenceParams } from './reference-params';

export interface ReferenceDraft { name: string; group: string; notes: string; params: ReferenceParams }
export function draftOf(item: AssetItem): ReferenceDraft {
  return { name: String(item.payload?.name ?? item.name ?? ''), group: String(item.payload?.group ?? ''), notes: String(item.payload?.notes ?? ''), params: referenceParamsOf(item.payload) };
}

/** The revision is the one at the start of editing, not the most recent background refresh. */
export function referenceUpdate(item: AssetItem, draft: ReferenceDraft) {
  const before = draftOf(item), patch: Record<string, unknown> = {};
  if (draft.name.trim() !== before.name) patch.name = draft.name.trim();
  if (draft.group.trim() !== before.group) patch.group = draft.group.trim();
  if (draft.notes !== before.notes) patch.notes = draft.notes;
  if (JSON.stringify(draft.params) !== JSON.stringify(before.params)) Object.assign(patch, referenceParamsPatch(draft.params));
  return { action: 'mutate', command: 'update', items: [{ kind: 'reference_preset', id: item.id, expectedRevision: item.revision }], patch };
}

interface Edit { base: AssetItem; draft: ReferenceDraft; saving: boolean }
function createDrafts(api: LibraryApi) {
  const store = createStore<ReadonlyMap<string, Edit>>(() => new Map());
  const put = (id: string, edit?: Edit) => {
    const next = new Map(store.getState());
    if (edit) next.set(id, edit); else next.delete(id);
    store.setState(next, true);
  };
  return {
    store,
    change(item: AssetItem, draft: ReferenceDraft) {
      const base = store.getState().get(item.id)?.base ?? item;
      put(item.id, JSON.stringify(draft) === JSON.stringify(draftOf(base)) ? undefined : { base, draft, saving: false });
    },
    discard(id: string) { put(id); },
    /** Also used by every send-to-canvas action. Send the committed item, never the pre-edit snapshot. */
    async save(item: AssetItem, groups: readonly string[]): Promise<AssetItem> {
      const edit = store.getState().get(item.id);
      if (!edit) return item;
      const { base, draft } = edit;
      const update = referenceUpdate(base, draft);
      if (!Object.keys(update.patch).length) { put(item.id); return item; }
      put(item.id, { ...edit, saving: true });
      try {
        await ensureReferenceGroup(api, draft.group, groups);
        const { items: [saved] } = await api.assetLibrary(update) as { items: AssetItem[] };
        put(item.id);
        return saved;
      } catch (failure) {
        put(item.id, edit);
        throw failure;
      }
    },
  };
}

// A drawer can disappear mid-save. Keep outstanding edits across paging and closing, scoped to this host only.
const sessions = new WeakMap<LibraryApi, ReturnType<typeof createDrafts>>();
export function referenceDrafts(api: LibraryApi) {
  let drafts = sessions.get(api);
  if (!drafts) { drafts = createDrafts(api); sessions.set(api, drafts); }
  return drafts;
}
