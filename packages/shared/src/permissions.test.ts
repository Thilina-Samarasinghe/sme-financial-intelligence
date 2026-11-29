import { describe, expect, it } from 'vitest';
import { can, permissionsFor } from './permissions';

describe('permissions', () => {
  it('owner can do everything', () => {
    expect(permissionsFor('OWNER').length).toBeGreaterThan(10);
    expect(can('OWNER', 'members.manage')).toBe(true);
  });

  it('only owners and accountants can post to the ledger', () => {
    expect(can('ACCOUNTANT', 'ledger.post')).toBe(true);
    expect(can('STAFF', 'ledger.post')).toBe(false);
    expect(can('VIEWER', 'ledger.post')).toBe(false);
  });

  it('viewers are read-only', () => {
    const writes = permissionsFor('VIEWER').filter((p) => /manage|post|create|run/.test(p));
    expect(writes).toEqual([]);
  });

  it('only owners manage members', () => {
    expect(can('ACCOUNTANT', 'members.manage')).toBe(false);
  });
});
