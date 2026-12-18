import { createContext } from 'react';

export type UserRole = 'Admin' | 'Technician' | null;

export interface AuthRoleContextType {
  role: UserRole;
  groups: string[];
  userEmail: string | null;
  userSub: string | null;
  organizationId: string | null;
  organizationName: string | null;
  orgStatus: string | null;
  needsOnboarding: boolean;
  isLoading: boolean;
  error: string | null;
  isAdmin: boolean;
  isTechnician: boolean;
  setRole: (role: UserRole) => void;
  refreshRole: () => Promise<UserRole>;
  logout: () => Promise<void>;
}

export const AuthRoleContext = createContext<AuthRoleContextType | undefined>(undefined);
