import { useSyncExternalStore } from 'react';
import { getRecorderSnapshot, subscribeRecorder, type RecorderSnapshot } from './recorder';

export function useRecorder(): RecorderSnapshot {
  return useSyncExternalStore(subscribeRecorder, getRecorderSnapshot, getRecorderSnapshot);
}
