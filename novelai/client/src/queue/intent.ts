import { create } from 'zustand';
import { navigate } from '../shell/route';

/**
 * A jump to one batch of the queue page (the gallery reader's 「在队列中查看」). Each request carries its own sequence
 * number, so jumping twice to the same batch works, a remount never replays an old jump, and an older effect can't
 * consume a newer one. The page selects the batch as soon as its list has it (switching the filter and widening the
 * ended window when needed), asks the queue for one fresh list when it doesn't, and gives up after that read.
 */
export interface QueueIntent { seq: number; batchId: string }
export const useQueueIntent = create<{ intent: QueueIntent | null }>(() => ({ intent: null }));
let sequence = 0;

/** Opens the queue page on `batchId` (the full id). */
export function openQueueBatch(batchId: string) {
  const id = typeof batchId === 'string' ? batchId.trim() : '';
  if (!id) return;
  useQueueIntent.setState({ intent: { seq: ++sequence, batchId: id } });
  navigate('queue');
}

/** Clears the request `seq` once it is handled; false when a newer request took its place. */
export function consumeQueueIntent(seq: number) {
  if (useQueueIntent.getState().intent?.seq !== seq) return false;
  useQueueIntent.setState({ intent: null });
  return true;
}
