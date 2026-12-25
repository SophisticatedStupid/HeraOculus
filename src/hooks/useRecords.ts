import { useSyncExternalStore } from 'react';
import { getRecords, subscribeRecords } from '../services/results';

export const useRecords = () => useSyncExternalStore(subscribeRecords, getRecords);
