import type { Role } from './schemas/business';

/**
 * Single source of truth for role-based access. The API guard and the web UI
 * both use this map, so the UI never offers an action the API would refuse.
 */
export const ROLE_PERMISSIONS = {
  'business.view': ['OWNER', 'ACCOUNTANT', 'STAFF', 'VIEWER'],
  'business.manage': ['OWNER'],
  'members.view': ['OWNER', 'ACCOUNTANT'],
  'members.manage': ['OWNER'],
  'accounts.view': ['OWNER', 'ACCOUNTANT', 'STAFF', 'VIEWER'],
  'accounts.manage': ['OWNER', 'ACCOUNTANT'],
  'ledger.view': ['OWNER', 'ACCOUNTANT', 'STAFF', 'VIEWER'],
  'ledger.post': ['OWNER', 'ACCOUNTANT'],
  'transactions.create': ['OWNER', 'ACCOUNTANT', 'STAFF'],
  'reports.view': ['OWNER', 'ACCOUNTANT', 'STAFF', 'VIEWER'],
  'intelligence.view': ['OWNER', 'ACCOUNTANT', 'VIEWER'],
  'intelligence.run': ['OWNER', 'ACCOUNTANT'],
  'audit.view': ['OWNER', 'ACCOUNTANT'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof ROLE_PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  return (ROLE_PERMISSIONS[permission] as readonly Role[]).includes(role);
}

export function permissionsFor(role: Role): Permission[] {
  return (Object.keys(ROLE_PERMISSIONS) as Permission[]).filter((p) => can(role, p));
}
