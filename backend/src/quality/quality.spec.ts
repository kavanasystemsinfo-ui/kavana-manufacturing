import { describe, expect, it, vi, beforeEach } from 'vitest';
import { QualityService } from './quality.service.js';
import { tenantQuery } from '../db/tenant-query.js';
import * as tenantContext from '../auth/tenant-context.storage.js';

vi.mock('../db/tenant-query.js', () => ({
  tenantQuery: vi.fn(),
}));

vi.mock('../auth/tenant-context.storage.js', () => ({
  getTenantContext: vi.fn(),
}));

describe('QualityService', () => {
  let service: QualityService;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(tenantContext, 'getTenantContext').mockReturnValue({
      tenantId: 1n,
      userId: 'inspector-1',
      role: 'supervisor',
    });
    service = new QualityService();
  });

  it('getSummary calculates pass rate correctly', async () => {
    (tenantQuery as any).mockResolvedValue({
      rows: [{
        total_checks: 10,
        passed: 8,
        failed: 1,
        conditional: 1,
        total_defects: 3,
      }],
    });

    const result = await service.getSummary('order-1');
    expect(result.pass_rate).toBe(80);
    expect(result.total_defects).toBe(3);
  });
});
