import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { naira, type MyPayslip } from '@sms/shared';
import { Card, Chip, PageHeader } from '@sms/ui';
import { api } from '../api';
import { SlipBreakdown } from './Payroll';

/** A staff member's own payslips, visible once the principal approves the month's run. */
export function MyPayslips() {
  const slips = useQuery({ queryKey: ['myPayslips'], queryFn: () => api<MyPayslip[]>('/my/payslips') });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <PageHeader title="My payslips" />
      {slips.data?.length === 0 && <p className="muted">No payslips yet. They appear here once a month's run is approved.</p>}
      <div className="stack">
        {(slips.data ?? []).map((p) => (
          <Card key={p.month} title={`${p.month} · ${p.schoolName}`} actions={<Chip tone="ok">{p.status === 'approved' ? 'Approved' : p.status === 'paid' ? 'Paid' : 'Remitted'}</Chip>}>
            <div className="stack">
              <div className="row" style={{ gap: 16 }}>
                <strong style={{ fontSize: 20 }}>{naira(p.slip.netKobo)} net</strong>
                <span className="muted">gross {naira(p.slip.grossKobo)} · PAYE {naira(p.slip.payeKobo)} · pension {naira(p.slip.pensionEmployeeKobo)}</span>
                <button type="button" className="btn-link" onClick={() => setOpen(open === p.month ? null : p.month)}>{open === p.month ? 'Hide breakdown' : 'Breakdown'}</button>
              </div>
              {open === p.month && <SlipBreakdown slip={p.slip} />}
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}
