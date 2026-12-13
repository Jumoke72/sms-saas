import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  PAYROLL_STATUSES,
  naira,
  payrollRulesSchema,
  type LeaveRow,
  type PayrollStaffRow,
  type PayslipView,
  type RulesetView,
  type RunDetail,
  type RunRow,
} from '@sms/shared';
import { Alert, Button, Card, Chip, DataTable, Field, PageHeader, SelectField, Stat } from '@sms/ui';
import { api } from '../api';
import { useAuth } from '../auth';
import { errorText, useSchool } from '../school';

const STATUS_LABEL: Record<string, string> = { draft: 'Draft', computed: 'Computed', approved: 'Approved', paid: 'Paid', remitted: 'Remitted' };
const WHO: Record<string, string> = { draft: 'Accountant', computed: 'Background check', approved: 'Principal', paid: 'Accountant', remitted: 'Accountant' };

/** Prototype screen 5: the payroll run, with rules, staff pay set-up and leave around it. */
export function Payroll() {
  const { can } = useAuth();
  const { school } = useSchool();
  const runs = useQuery({ queryKey: ['payrollRuns', school.id], queryFn: () => api<RunRow[]>(`/schools/${school.id}/payroll/runs`), retry: false });
  const [openRun, setOpenRun] = useState<string | null>(null);
  const current = openRun ?? runs.data?.[0]?.id ?? null;
  const mayManage = can('payroll.manage', school.id);

  return (
    <>
      <PageHeader title="Payroll" subtitle="Rules are this school's own, versioned and approved before any run uses them." />
      {runs.error && <Alert tone="warn">{errorText(runs.error)}</Alert>}
      <Rules />
      {mayManage && <StaffPay />}
      {mayManage && <Leave />}
      <RunsCard runs={runs.data ?? []} onOpen={setOpenRun} current={current} />
      {current && <RunView runId={current} />}
    </>
  );
}

function Rules() {
  const { can } = useAuth();
  const { school } = useSchool();
  const queryClient = useQueryClient();
  const rules = useQuery({ queryKey: ['payrollRules', school.id], queryFn: () => api<RulesetView>(`/schools/${school.id}/payroll/rules`), retry: false });
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const mayManage = can('payroll.manage', school.id);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['payrollRules', school.id] });
  const save = useMutation({
    mutationFn: (body: unknown) => api<RulesetView>(`/schools/${school.id}/payroll/rules`, { method: 'PUT', body }),
    onSuccess: () => {
      setEditing(false);
      setError(null);
      refresh();
    },
    onError: (err) => setError(errorText(err)),
  });
  const approve = useMutation({
    mutationFn: () => api(`/schools/${school.id}/payroll/rules/approve`, { method: 'POST' }),
    onSuccess: refresh,
    onError: (err) => setError(errorText(err)),
  });

  const r = rules.data;
  if (!r) return null;
  const bands = r.rules.payeBands.map((b) => `${b.upToNaira ? `to ₦${b.upToNaira.toLocaleString()}` : 'above'} at ${Math.round(b.rate * 100)}%`).join(' · ');

  return (
    <Card
      title={`Statutory rules · version ${r.version}`}
      actions={
        mayManage ? (
          <div className="row" style={{ gap: 8 }}>
            {r.status === 'draft' && <Button onClick={() => approve.mutate()} disabled={approve.isPending}>Approve as this school's accountant</Button>}
            <Button variant="secondary" onClick={() => { setDraft(JSON.stringify(r.rules, null, 2)); setEditing((v) => !v); }}>{editing ? 'Close editor' : 'Edit rules'}</Button>
          </div>
        ) : undefined
      }
    >
      <div className="stack">
        {error && <Alert>{error}</Alert>}
        <div className="row" style={{ gap: 8 }}>
          {r.status === 'approved' ? <Chip tone="ok">Approved{r.approvedBy ? ` by ${r.approvedBy}` : ''}</Chip> : <Chip tone="warn">Draft · approve before the first run</Chip>}
          <Chip tone={r.templateDiffers ? 'neutral' : 'ok'}>{r.templateDiffers ? 'Adapted from the template' : `Matches template ${r.templateVersion}`}</Chip>
        </div>
        {r.status === 'draft' && (
          <Alert tone="warn">These rates start from the Nigerian template and are this school's responsibility. Have your accountant confirm every rate, then approve.</Alert>
        )}
        <p className="muted">PAYE (annual): {bands}. Pension: {r.rules.pension.enabled ? `${r.rules.pension.employeeRate * 100}% employee, ${r.rules.pension.employerRate * 100}% employer, from ${r.rules.pension.minStaff} staff` : 'off'}. Rent relief {r.rules.rentRelief.rate * 100}% capped at ₦{r.rules.rentRelief.capNaira.toLocaleString()}. {r.rules.workingDaysPerMonth} working days a month.</p>
        {editing && (
          <>
            <label className="field">
              Rules as JSON (a change becomes a new draft version; runs keep the version they used)
              <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={14} style={{ font: '13px ui-monospace, monospace', padding: 12, border: '1px solid var(--line-strong)', borderRadius: 8 }} />
            </label>
            <div>
              <Button
                onClick={() => {
                  try {
                    const parsed = payrollRulesSchema.safeParse(JSON.parse(draft));
                    if (!parsed.success) return setError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
                    save.mutate(parsed.data);
                  } catch {
                    setError('That is not valid JSON');
                  }
                }}
                disabled={save.isPending}
              >
                Save as version {r.version + 1}
              </Button>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

function StaffPay() {
  const { school } = useSchool();
  const queryClient = useQueryClient();
  const staff = useQuery({ queryKey: ['payrollStaff', school.id], queryFn: () => api<PayrollStaffRow[]>(`/schools/${school.id}/payroll/staff`), retry: false });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card title="Staff pay" pad={false}>
      <DataTable
        rows={staff.data ?? []}
        rowKey={(s) => s.userId}
        empty={staff.isLoading ? 'Loading…' : 'Add staff under Staff first.'}
        columns={[
          { header: 'Staff', width: '28%', rowHeader: true, cell: (s) => s.fullName },
          { header: 'Monthly gross', width: '18%', cell: (s) => (s.grossKobo ? naira(s.grossKobo) : <Chip tone="warn">No pay set</Chip>) },
          { header: 'Bank', width: '28%', cell: (s) => (s.bankName ? `${s.bankName} · ${s.bankAccount ?? ''}` : '—') },
          { header: 'Rent declared', width: '14%', cell: (s) => (s.annualRentKobo ? `${naira(s.annualRentKobo)}/yr` : '—') },
          { header: '', width: '12%', cell: (s) => <button type="button" className="btn-link" style={{ minHeight: 32 }} onClick={() => setOpen(open === s.userId ? null : s.userId)}>{open === s.userId ? 'Close' : 'Set pay'}</button> },
        ]}
      />
      {open && (
        <div className="card-pad" style={{ borderTop: '1px solid var(--line)' }}>
          <PayEditor
            key={open}
            row={(staff.data ?? []).find((s) => s.userId === open)!}
            onDone={() => {
              setOpen(null);
              void queryClient.invalidateQueries({ queryKey: ['payrollStaff', school.id] });
            }}
          />
        </div>
      )}
    </Card>
  );
}

const KINDS = [
  { kind: 'basic', label: 'Basic salary' },
  { kind: 'housing', label: 'Housing' },
  { kind: 'transport', label: 'Transport' },
  { kind: 'allowance', label: 'Other allowances' },
] as const;

function PayEditor({ row, onDone }: { row: PayrollStaffRow; onDone: () => void }) {
  const { school } = useSchool();
  const amount = (kind: string) => String((row.components.filter((c) => c.kind === kind).reduce((s, c) => s + c.amountKobo, 0) || 0) / 100 || '');
  const [f, setF] = useState({
    basic: amount('basic'), housing: amount('housing'), transport: amount('transport'), allowance: amount('allowance'),
    bankName: row.bankName ?? '', bankAccount: row.bankAccount ?? '', rent: String(row.annualRentKobo / 100 || ''),
  });
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      api(`/schools/${school.id}/payroll/staff/${row.userId}`, {
        method: 'PUT',
        body: {
          components: KINDS.filter((k) => Number(f[k.kind])).map((k) => ({ kind: k.kind, name: k.label, amountNaira: Number(f[k.kind]) })),
          bankName: f.bankName || undefined,
          bankAccount: f.bankAccount || undefined,
          annualRentNaira: Number(f.rent) || 0,
        },
      }),
    onSuccess: onDone,
    onError: (err) => setError(errorText(err)),
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((v) => ({ ...v, [k]: e.target.value }));
  return (
    <div className="stack">
      <strong>{row.fullName}</strong>
      {error && <Alert>{error}</Alert>}
      <div className="form-grid">
        {KINDS.map((k) => (
          <Field key={k.kind} label={`${k.label} (₦/month)`} inputMode="numeric" value={f[k.kind]} onChange={set(k.kind)} />
        ))}
        <Field label="Bank" value={f.bankName} onChange={set('bankName')} />
        <Field label="Account number" inputMode="numeric" value={f.bankAccount} onChange={set('bankAccount')} />
        <Field label="Annual rent declared (₦)" hint="For rent relief in PAYE" inputMode="numeric" value={f.rent} onChange={set('rent')} />
      </div>
      <div className="row">
        <Button onClick={() => save.mutate()} disabled={save.isPending}>Save pay structure</Button>
        <Button variant="quiet" onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}

function Leave() {
  const { school } = useSchool();
  const queryClient = useQueryClient();
  const staff = useQuery({ queryKey: ['payrollStaff', school.id], queryFn: () => api<PayrollStaffRow[]>(`/schools/${school.id}/payroll/staff`), retry: false });
  const leave = useQuery({ queryKey: ['leave', school.id], queryFn: () => api<LeaveRow[]>(`/schools/${school.id}/leave`), retry: false });
  const [f, setF] = useState({ userId: '', kind: 'annual', fromDate: '', days: '1' });
  const [error, setError] = useState<string | null>(null);
  const record = useMutation({
    mutationFn: () => api(`/schools/${school.id}/leave`, { method: 'POST', body: { userId: f.userId || staff.data?.[0]?.userId, kind: f.kind, fromDate: f.fromDate, days: Number(f.days) } }),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ['leave', school.id] });
    },
    onError: (err) => setError(errorText(err)),
  });
  return (
    <Card title="Leave">
      <div className="stack">
        {error && <Alert>{error}</Alert>}
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 180px' }}>
            <SelectField label="Staff" value={f.userId || staff.data?.[0]?.userId || ''} onChange={(e) => setF({ ...f, userId: e.target.value })}>
              {(staff.data ?? []).map((s) => <option key={s.userId} value={s.userId}>{s.fullName}</option>)}
            </SelectField>
          </div>
          <div style={{ flex: '0 1 140px' }}>
            <SelectField label="Kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
              <option value="annual">Annual</option>
              <option value="sick">Sick</option>
              <option value="unpaid">Unpaid</option>
            </SelectField>
          </div>
          <div style={{ flex: '0 1 160px' }}><Field label="From" type="date" value={f.fromDate} onChange={(e) => setF({ ...f, fromDate: e.target.value })} /></div>
          <div style={{ flex: '0 1 100px' }}><Field label="Days" inputMode="numeric" value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })} /></div>
          <Button variant="secondary" disabled={!f.fromDate || record.isPending} onClick={() => record.mutate()} style={{ minHeight: 44 }}>Record leave</Button>
        </div>
        {!!leave.data?.length && (
          <p className="muted">
            Recent: {leave.data.slice(0, 6).map((l) => `${l.staffName} · ${l.kind} · ${l.days}d from ${l.fromDate}`).join('  ·  ')}
          </p>
        )}
        <p className="muted">Unpaid leave in a run's month reduces that month's pay pro rata; annual and sick leave do not.</p>
      </div>
    </Card>
  );
}

function RunsCard({ runs, current, onOpen }: { runs: RunRow[]; current: string | null; onOpen: (id: string) => void }) {
  const { can } = useAuth();
  const { school } = useSchool();
  const queryClient = useQueryClient();
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api<RunRow>(`/schools/${school.id}/payroll/runs`, { method: 'POST', body: { month } }),
    onSuccess: (run) => {
      setError(null);
      onOpen(run.id);
      void queryClient.invalidateQueries({ queryKey: ['payrollRuns', school.id] });
    },
    onError: (err) => setError(errorText(err)),
  });
  return (
    <Card
      title="Monthly runs"
      actions={
        can('payroll.manage', school.id) ? (
          <div className="row" style={{ gap: 8 }}>
            <label className="field" style={{ margin: 0 }}>
              <span className="sr-only">Month</span>
              <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} style={{ minHeight: 40 }} />
            </label>
            <Button onClick={() => create.mutate()} disabled={create.isPending}>Start run</Button>
          </div>
        ) : undefined
      }
      pad={false}
    >
      {error && <div className="card-pad"><Alert>{error}</Alert></div>}
      <DataTable
        rows={runs}
        rowKey={(r) => r.id}
        empty="No runs yet. Approve the rules, set staff pay, then start the month's run."
        columns={[
          { header: 'Month', width: '16%', rowHeader: true, cell: (r) => <button type="button" className="btn-link" onClick={() => onOpen(r.id)} style={{ fontWeight: r.id === current ? 700 : 600 }}>{r.month}</button> },
          { header: 'Staff', width: '10%', cell: (r) => r.staff },
          { header: 'Gross', width: '18%', cell: (r) => naira(r.grossKobo) },
          { header: 'PAYE', width: '16%', cell: (r) => naira(r.payeKobo) },
          { header: 'Net pay', width: '18%', cell: (r) => naira(r.netKobo) },
          { header: 'Status', width: '14%', cell: (r) => <Chip tone={r.status === 'remitted' || r.status === 'paid' ? 'ok' : 'warn'}>{STATUS_LABEL[r.status]}</Chip> },
          { header: 'Rules', width: '8%', cell: (r) => `v${r.rulesetVersion}` },
        ]}
      />
    </Card>
  );
}

function RunView({ runId }: { runId: string }) {
  const { can } = useAuth();
  const { school } = useSchool();
  const queryClient = useQueryClient();
  const run = useQuery({ queryKey: ['payrollRun', runId], queryFn: () => api<RunDetail>(`/payroll/runs/${runId}`) });
  const [error, setError] = useState<string | null>(null);
  const [openSlip, setOpenSlip] = useState<string | null>(null);
  const [adj, setAdj] = useState({ userId: '', name: '', amount: '' });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['payrollRun', runId] });
    void queryClient.invalidateQueries({ queryKey: ['payrollRuns', school.id] });
  };
  const act = useMutation({
    mutationFn: (path: string) => api(`/payroll/runs/${runId}/${path}`, { method: 'POST' }),
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: (err) => setError(errorText(err)),
  });
  const addAdj = useMutation({
    mutationFn: () => api(`/payroll/runs/${runId}/adjustments`, { method: 'POST', body: { userId: adj.userId, name: adj.name, amountNaira: Number(adj.amount) } }),
    onSuccess: () => {
      setAdj({ userId: '', name: '', amount: '' });
      refresh();
    },
    onError: (err) => setError(errorText(err)),
  });
  const download = async (kind: string) => {
    const blob = await api<Blob>(`/payroll/runs/${runId}/schedule/${kind}`, { raw: true });
    const url = URL.createObjectURL(blob);
    Object.assign(document.createElement('a'), { href: url, download: `${kind}-schedule-${run.data?.month}.csv` }).click();
    URL.revokeObjectURL(url);
  };

  const r = run.data;
  if (!r) return null;
  const at = PAYROLL_STATUSES.indexOf(r.status);
  const editable = r.status === 'draft' || r.status === 'computed';
  const mayManage = can('payroll.manage', school.id);

  return (
    <Card
      title={`Run · ${r.month}`}
      actions={
        <div className="row" style={{ gap: 8 }}>
          {mayManage && editable && <Button variant="secondary" disabled={act.isPending} onClick={() => act.mutate('compute')}>{r.status === 'draft' ? 'Compute run' : 'Recompute'}</Button>}
          {can('payroll.approve', school.id) && r.status === 'computed' && <Button disabled={act.isPending} onClick={() => act.mutate('approve')}>Approve run</Button>}
          {mayManage && r.status === 'approved' && <Button disabled={act.isPending} onClick={() => act.mutate('mark-paid')}>Mark as paid</Button>}
          {mayManage && r.status === 'paid' && <Button disabled={act.isPending} onClick={() => act.mutate('remit')}>Record remittance</Button>}
        </div>
      }
    >
      <div className="stack">
        {error && <Alert>{error}</Alert>}
        <ol aria-label="Run states" style={{ margin: 0, padding: 0, listStyle: 'none' }} className="row">
          {PAYROLL_STATUSES.map((s, i) => (
            <li key={s} className="card" style={{ flex: '1 1 110px', padding: '8px 12px', borderColor: i === at ? 'var(--accent)' : undefined, background: i === at ? 'var(--accent-tint)' : undefined }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: i <= at ? 'var(--accent-dark)' : 'var(--muted)' }}>{i < at ? 'Done' : i === at ? 'Current' : 'Not yet'}</div>
              <div style={{ fontWeight: 600 }}>{STATUS_LABEL[s]}</div>
              <div className="muted" style={{ fontSize: 12 }}>{WHO[s]}</div>
            </li>
          ))}
        </ol>
        {r.status !== 'draft' && (
          <div className="grid-stats">
            <Stat label="Gross pay" value={naira(r.grossKobo)} />
            <Stat label="PAYE" value={naira(r.payeKobo)} />
            <Stat label="Pension (employee + employer)" value={naira(r.pensionEmployeeKobo + r.pensionEmployerKobo)} />
            <Stat label="Net pay to staff" value={naira(r.netKobo)} />
          </div>
        )}
        <div className="table-wrap">
          <table className="table" style={{ minWidth: 720 }}>
            <thead>
              <tr>
                <th scope="col" style={{ width: '24%' }}>Staff</th>
                <th scope="col" style={{ width: '14%', textAlign: 'right' }}>Gross</th>
                <th scope="col" style={{ width: '13%', textAlign: 'right' }}>PAYE</th>
                <th scope="col" style={{ width: '13%', textAlign: 'right' }}>Pension</th>
                <th scope="col" style={{ width: '16%', textAlign: 'right' }}>Other deductions</th>
                <th scope="col" style={{ width: '14%', textAlign: 'right' }}>Net pay</th>
                <th scope="col" style={{ width: '6%' }}></th>
              </tr>
            </thead>
            <tbody>
              {r.slips.map((s) => (
                <SlipRow key={s.userId} slip={s} open={openSlip === s.userId} onToggle={() => setOpenSlip(openSlip === s.userId ? null : s.userId)} />
              ))}
            </tbody>
          </table>
        </div>
        {r.slips.length === 0 && <p className="muted">No payslips yet: set staff pay above, then compute.</p>}
        {mayManage && editable && (
          <div className="row" style={{ alignItems: 'flex-end', paddingTop: 8, borderTop: '1px solid var(--line)' }}>
            <div style={{ flex: '1 1 160px' }}>
              <SelectField label="Adjustment for" value={adj.userId} onChange={(e) => setAdj({ ...adj, userId: e.target.value })}>
                <option value="">Choose staff</option>
                {r.slips.map((s) => <option key={s.userId} value={s.userId}>{s.staffName}</option>)}
              </SelectField>
            </div>
            <div style={{ flex: '1 1 180px' }}><Field label="Name" placeholder="Staff loan repayment" value={adj.name} onChange={(e) => setAdj({ ...adj, name: e.target.value })} /></div>
            <div style={{ flex: '0 1 160px' }}><Field label="Amount (₦, negative deducts)" inputMode="numeric" value={adj.amount} onChange={(e) => setAdj({ ...adj, amount: e.target.value })} /></div>
            <Button variant="secondary" disabled={!adj.userId || !adj.name || !Number(adj.amount) || addAdj.isPending} onClick={() => addAdj.mutate()} style={{ minHeight: 44 }}>Add adjustment</Button>
          </div>
        )}
        {r.status !== 'draft' && (
          <div className="row">
            <Button variant="quiet" onClick={() => void download('bank')}>Bank schedule</Button>
            <Button variant="quiet" onClick={() => void download('paye')}>PAYE schedule</Button>
            <Button variant="quiet" onClick={() => void download('pension')}>Pension schedule</Button>
            <span className="muted">A paid run is never edited; corrections go into next month as adjustments.</span>
          </div>
        )}
      </div>
    </Card>
  );
}

function SlipRow({ slip, open, onToggle }: { slip: PayslipView; open: boolean; onToggle: () => void }) {
  const right = { textAlign: 'right' as const };
  return (
    <>
      <tr>
        <th scope="row">{slip.staffName}<div className="muted" style={{ fontWeight: 400, fontSize: 12 }}>{slip.bankName ? `${slip.bankName} · ${slip.bankAccount}` : 'No bank details'}</div></th>
        <td style={right}>{naira(slip.grossKobo)}</td>
        <td style={right}>{naira(slip.payeKobo)}</td>
        <td style={right}>{naira(slip.pensionEmployeeKobo)}</td>
        <td style={right}>{naira(slip.otherDeductionsKobo)}</td>
        <td style={{ ...right, fontWeight: 600 }}>{naira(slip.netKobo)}</td>
        <td><button type="button" className="btn-link" style={{ minHeight: 32 }} onClick={onToggle}>{open ? 'Hide' : 'Slip'}</button></td>
      </tr>
      {open && (
        <tr>
          <td colSpan={7} style={{ background: 'var(--ground)' }}>
            <SlipBreakdown slip={slip} />
          </td>
        </tr>
      )}
    </>
  );
}

export function SlipBreakdown({ slip }: { slip: Pick<PayslipView, 'earnings' | 'deductions' | 'pensionEmployerKobo' | 'netKobo' | 'annualTaxableKobo'> }) {
  return (
    <div className="row" style={{ alignItems: 'flex-start', gap: 32 }}>
      <div style={{ flex: '1 1 220px' }}>
        <strong>Earnings</strong>
        {slip.earnings.map((l) => (
          <div key={l.label} className="row spread" style={{ fontSize: 14 }}><span>{l.label}</span><span>{naira(l.amountKobo)}</span></div>
        ))}
      </div>
      <div style={{ flex: '1 1 220px' }}>
        <strong>Deductions</strong>
        {slip.deductions.map((l) => (
          <div key={l.label} className="row spread" style={{ fontSize: 14 }}><span>{l.label}</span><span>{naira(l.amountKobo)}</span></div>
        ))}
        {slip.deductions.length === 0 && <div className="muted">None</div>}
      </div>
      <div style={{ flex: '1 1 200px' }} className="muted">
        <div>Employer pension (not deducted): {naira(slip.pensionEmployerKobo)}</div>
        <div>Annual taxable income: {naira(slip.annualTaxableKobo)}</div>
        <div style={{ marginTop: 6, fontWeight: 600, color: 'var(--ink)' }}>Net pay: {naira(slip.netKobo)}</div>
      </div>
    </div>
  );
}
