import { BUSINESS_TYPES } from '@finsight/shared';
import { chartTemplateFor } from './chart-templates';

describe('chart of accounts templates', () => {
  it.each(BUSINESS_TYPES)('%s template has unique codes', (type) => {
    const codes = chartTemplateFor(type).map((a) => a.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it.each(BUSINESS_TYPES)('%s template has the system accounts posting rules rely on', (type) => {
    const system = new Set(
      chartTemplateFor(type)
        .filter((a) => a.system)
        .map((a) => a.subtype),
    );
    for (const s of [
      'CASH',
      'BANK',
      'AR',
      'AP',
      'VAT_PAYABLE',
      'SALES',
      'COGS',
      'RETAINED_EARNINGS',
      'OPENING_BALANCE',
    ]) {
      expect(system).toContain(s);
    }
  });

  it.each(BUSINESS_TYPES)('%s template codes follow the type numbering', (type) => {
    const prefix = {
      ASSET: '1',
      LIABILITY: '2',
      EQUITY: '3',
      REVENUE: '4',
      EXPENSE: ['5', '6'],
    } as const;
    for (const a of chartTemplateFor(type)) {
      expect([prefix[a.type]].flat()).toContain(a.code[0]);
    }
  });
});
