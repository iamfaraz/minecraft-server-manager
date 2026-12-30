import { createContext, useContext } from 'react';

/** Who is signed in and what they may do (from /api/auth/status). The owner may do everything. */
export interface Me {
  user: string;
  owner: boolean;
  role: string;
  scopes: string[];
  /** Set when the account only sees some servers. */
  servers?: string[] | null;
}

export const MeContext = createContext<Me>({ user: '', owner: false, role: 'viewer', scopes: [] });

export function useMe(): Me {
  return useContext(MeContext);
}

/** Whether the signed-in account holds a permission (the owner always does). */
export function useCan(): (scope: string) => boolean {
  const me = useMe();
  return (scope) => me.owner || me.scopes.includes(scope);
}
