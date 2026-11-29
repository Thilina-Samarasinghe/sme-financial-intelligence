'use client';

import { useEffect, useState } from 'react';
import type { DashboardSummary } from '@finsight/shared';
import { api } from './api';
import { monthEnd, todayIso } from './dates';

/**
 * The end of the latest month with posted activity (or today). Reports default
 * to periods around it, so a business whose books stop last month does not open on an empty page.
 */
export function useActivityAnchor(businessId: string): string | null {
  const [anchor, setAnchor] = useState<string | null>(null);
  useEffect(() => {
    api<DashboardSummary>(`/businesses/${businessId}/dashboard`)
      .then((d) =>
        setAnchor(d.latestActivityMonth ? monthEnd(`${d.latestActivityMonth}-01`) : todayIso()),
      )
      .catch(() => setAnchor(todayIso()));
  }, [businessId]);
  return anchor;
}
