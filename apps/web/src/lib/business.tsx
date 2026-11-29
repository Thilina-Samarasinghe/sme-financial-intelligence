'use client';

import { createContext, useContext } from 'react';

export interface BusinessInfo {
  id: string;
  name: string;
  type: string;
  baseCurrency: string;
  fiscalYearStartMonth: number;
  timezone: string;
  vatNo: string | null;
  role: string;
}

export const BusinessContext = createContext<BusinessInfo | null>(null);

export function useBusiness(): BusinessInfo {
  const b = useContext(BusinessContext);
  if (!b) throw new Error('useBusiness outside a business layout');
  return b;
}
