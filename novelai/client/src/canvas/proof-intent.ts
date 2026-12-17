import { createContext, useContext } from 'react';
import { create } from 'zustand';
import type { LibraryApi } from '../library/api';
import { navigate } from '../shell/route';
import { windowQueueMonitor, type QueueMonitor } from '../workspace/queue-monitor';

type ProofData = { api: LibraryApi; monitor: QueueMonitor | null; active: boolean };
export const ProofDataContext = createContext<ProofData | null>(null);
export function useProofData(): ProofData {
  return useContext(ProofDataContext) ?? { api: window.naiDesktop, monitor: windowQueueMonitor(), active: true };
}

type ProofIntent = { seq: number; batchId?: string; historyId: string };
export const useProofIntent = create<{ intent: ProofIntent | null; returnToWork: number }>(() => ({ intent: null, returnToWork: 0 }));
let sequence = 0;
export function openProofInCanvas(target: Omit<ProofIntent, 'seq'>) {
  useProofIntent.setState({ intent: { ...target, seq: ++sequence } });
  navigate('canvas');
}
/** A remount must not replay a jump or clear the next one. */
export function consumeProofIntent(seq: number) {
  if (useProofIntent.getState().intent?.seq !== seq) return false;
  useProofIntent.setState({ intent: null });
  return true;
}

/** Only a new user action dismisses the proof, not a render or a change of prompt text. */
export function returnToCanvas() {
  useProofIntent.setState({ intent: null, returnToWork: ++sequence });
}
