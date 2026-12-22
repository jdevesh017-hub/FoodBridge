import { createContext, useContext, useEffect, useReducer } from 'react';
import type { IBackendProvider, RefreshReason } from '../backend/types';
import type { UserRole } from '../types';

const initial = { gps: 0, workspace: 0, account: 0, analytics: 0, impact: 0 };
export const RefreshContext = createContext(initial);
export const useRefreshRevision = (view: keyof typeof initial) => useContext(RefreshContext)[view];

export function useRealtimeRefresh(
  provider: IBackendProvider | null,
  id: string | undefined,
  role: UserRole,
  showImpact: boolean
) {
  const [revisions, refresh] = useReducer((state: typeof initial, reason: RefreshReason) => {
    switch (reason) {
      case 'gps': return { ...state, gps: state.gps + 1 };
      case 'impact': return { ...state, impact: state.impact + 1 };
      case 'pool': return { ...state, workspace: state.workspace + 1 };
      case 'demand': return { ...state, analytics: state.analytics + 1 };
      case 'account': return {
        ...state,
        account: state.account + 1,
        workspace: state.workspace + 1,
        analytics: state.analytics + 1,
      };
    }
  }, initial);

  useEffect(() => {
    if (id && role !== 'public') return provider?.subscribeRefresh?.({ id, role }, refresh);
  }, [provider, id, role]);

  useEffect(() => {
    if (showImpact) return provider?.subscribeRefresh?.('impact', refresh);
  }, [provider, showImpact]);

  return revisions;
}
