'use client';

import { useEffect, useState } from 'react';
import { api } from './api';

export interface AccountOption {
  id: string;
  code: string;
  name: string;
  type: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
  subtype: string | null;
}

/** Active chart of accounts for pickers. */
export function useAccounts(businessId: string): AccountOption[] {
  const [accounts, setAccounts] = useState<AccountOption[]>([]);
  useEffect(() => {
    api<AccountOption[]>(`/businesses/${businessId}/accounts`)
      .then(setAccounts)
      .catch(() => setAccounts([]));
  }, [businessId]);
  return accounts;
}

export const isCashAccount = (a: AccountOption) =>
  a.type === 'ASSET' && (a.subtype === 'CASH' || a.subtype === 'BANK');
