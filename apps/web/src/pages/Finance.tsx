import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { naira, type FeeItemRow, type FinanceSummary, type InvoiceDetail, type InvoiceRow, type Page, type SchoolSetup } from '@sms/shared';
import { Alert, Button, Card, Chip, DataTable, Field, PageHeader, SelectField, Stat } from '@sms/ui';
import { api } from '../api';
import { useAuth } from '../auth';
import { errorText, useSchool } from '../school';

const STATUS: Record<InvoiceRow['status'], { label: string; tone: 'ok' | 'warn' | 'danger' }> = {
  paid: { label: 'Paid', tone: 'ok' },
  part_paid: { label: 'Part paid', tone: 'warn' },
  unpaid: { label: 'Unpaid', tone: 'danger' },
};

/** Prototype's finance module: fee set-up, invoice run, collections and the day's numbers. */
export function Finance() {
  const { can } = useAuth();
  const { school } = useSchool();
  const mayManage = can('fee.manage', school.id);
  const summary = useQuery({ queryKey: ['finance', school.id], queryFn: () => api<FinanceSummary>(`/schools/${school.id}/finance/summary`), retry: false });
  const collected = summary.data ? Math.round((summary.data.collectedKobo / Math.max(1, summary.data.invoicedKobo)) * 100) : 0;

  return (
    <>
      <PageHeader title="Finance" subtitle={summary.data ? `${summary.data.termName} fee collection` : undefined} />
      {summary.error && <Alert tone="warn">{errorText(summary.error)}</Alert>}
      {summary.data && (
        <div className="grid-stats">
          <Stat label="Invoiced this term" value={naira(summary.data.invoicedKobo)} note={`${summary.data.invoices} invoices`} />
          <Stat label="Collected" value={naira(summary.data.collectedKobo)} note={`${collected}% of invoiced · ${summary.data.paidInvoices} fully paid`} />
          <Stat label="Outstanding" value={naira(summary.data.outstandingKobo)} note={`${summary.data.overdueInvoices} overdue`} />
        </div>
      )}
      {mayManage && <FeeItems />}
      <Invoices />
      {summary.data && summary.data.byClass.length > 0 && (
        <div className="row" style={{ alignItems: 'flex-start', gap: 24 }}>
          <div style={{ flex: '1 1 340px', minWidth: 0 }}>
            <Card title="Collection by class" pad={false}>
              <DataTable
                rows={summary.data.byClass}
                rowKey={(c) => c.className}
                empty=""
                columns={[
                  { header: 'Class', width: '34%', rowHeader: true, cell: (c) => c.className },
                  { header: 'Invoiced', width: '22%', cell: (c) => naira(c.invoicedKobo) },
                  { header: 'Collected', width: '22%', cell: (c) => naira(c.collectedKobo) },
                  { header: 'Rate', width: '22%', cell: (c) => `${Math.round((c.collectedKobo / Math.max(1, c.invoicedKobo)) * 100)}%` },
                ]}
              />
            </Card>
          </div>
          <div style={{ flex: '1 1 340px', minWidth: 0 }}>
            <Card title="Recent payments" pad={false}>
              <DataTable
                rows={summary.data.recentPayments}
                rowKey={(p) => `${p.receiptNumber}:${p.paidAt}`}
                empty="No payments yet."
                columns={[
                  { header: 'Student', width: '34%', rowHeader: true, cell: (p) => p.studentName },
                  { header: 'Amount', width: '24%', cell: (p) => naira(p.amountKobo) },
                  { header: 'How', width: '18%', cell: (p) => p.method },
                  { header: 'Receipt', width: '24%', cell: (p) => p.receiptNumber ?? '—' },
                ]}
              />
            </Card>
          </div>
        </div>
      )}
    </>
  );
}

function FeeItems() {
  const { school } = useSchool();
  const queryClient = useQueryClient();
  const items = useQuery({ queryKey: ['feeItems', school.id], queryFn: () => api<FeeItemRow[]>(`/schools/${school.id}/fees/items`) });
  const setup = useQuery({ queryKey: ['setup', school.id], queryFn: () => api<SchoolSetup>(`/schools/${school.id}/setup`) });
  const terms = (setup.data?.sessions ?? []).filter((s) => s.isCurrent).flatMap((s) => s.terms);
  const [f, setF] = useState({ name: '', amount: '', termId: '', classId: '' });
  const [error, setError] = useState<string | null>(null);
  const [genDue, setGenDue] = useState('');
  const [report, setReport] = useState<string | null>(null);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['feeItems', school.id] });
    void queryClient.invalidateQueries({ queryKey: ['finance', school.id] });
    void queryClient.invalidateQueries({ queryKey: ['invoices', school.id] });
  };
  const add = useMutation({
    mutationFn: () =>
      api(`/schools/${school.id}/fees/items`, {
        method: 'POST',
        body: { name: f.name, amountNaira: Number(f.amount), termId: f.termId || null, classId: f.classId || null },
      }),
    onSuccess: () => {
      setF({ name: '', amount: '', termId: f.termId, classId: '' });
      setError(null);
      refresh();
    },
    onError: (err) => setError(errorText(err)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/schools/${school.id}/fees/items/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  const generate = useMutation({
    mutationFn: () => {
      const term = terms.find((t) => t.isCurrent) ?? terms[0];
      return api<{ created: number; skipped: number; totalKobo: number }>(`/schools/${school.id}/fees/generate`, {
        method: 'POST',
        body: { termId: term?.id, dueOn: genDue },
      });
    },
    onSuccess: (r) => {
      setReport(`Created ${r.created} invoices worth ${naira(r.totalKobo)}; ${r.skipped} students already had one.`);
      setError(null);
      refresh();
    },
    onError: (err) => setError(errorText(err)),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    add.mutate();
  }

  return (
    <Card title="Fee structure">
      <div className="stack">
        {error && <Alert>{error}</Alert>}
        {report && <Alert tone="ok">{report}</Alert>}
        <DataTable
          rows={items.data ?? []}
          rowKey={(i) => i.id}
          empty="No fee items yet. Add tuition first."
          columns={[
            { header: 'Item', width: '30%', rowHeader: true, cell: (i) => i.name },
            { header: 'Amount', width: '18%', cell: (i) => naira(i.amountKobo) },
            { header: 'Applies to', width: '22%', cell: (i) => i.className ?? 'All classes' },
            { header: 'When', width: '20%', cell: (i) => i.termName ?? `Every term of ${i.sessionName}` },
            { header: '', width: '10%', cell: (i) => <button type="button" className="btn-link" style={{ color: 'var(--danger)', minHeight: 32 }} onClick={() => remove.mutate(i.id)}>Remove</button> },
          ]}
        />
        <form className="row" style={{ alignItems: 'flex-end' }} onSubmit={submit}>
          <div style={{ flex: '2 1 180px' }}><Field label="Item" placeholder="Tuition" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></div>
          <div style={{ flex: '1 1 120px' }}><Field label="Amount (₦)" inputMode="numeric" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required /></div>
          <div style={{ flex: '1 1 150px' }}>
            <SelectField label="When" value={f.termId} onChange={(e) => setF({ ...f, termId: e.target.value })}>
              <option value="">Every term</option>
              {terms.map((t) => <option key={t.id} value={t.id}>{t.name} only</option>)}
            </SelectField>
          </div>
          <div style={{ flex: '1 1 150px' }}>
            <SelectField label="Class" value={f.classId} onChange={(e) => setF({ ...f, classId: e.target.value })}>
              <option value="">All classes</option>
              {(setup.data?.classes ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </SelectField>
          </div>
          <Button type="submit" variant="secondary" disabled={!f.name || !Number(f.amount) || add.isPending} style={{ minHeight: 44 }}>Add item</Button>
        </form>
        <div className="row" style={{ alignItems: 'flex-end', paddingTop: 8, borderTop: '1px solid var(--line)' }}>
          <div style={{ flex: '0 1 180px' }}><Field label="Due date" type="date" value={genDue} onChange={(e) => setGenDue(e.target.value)} /></div>
          <Button disabled={!genDue || generate.isPending} onClick={() => generate.mutate()} style={{ minHeight: 44 }}>Generate this term's invoices</Button>
          <p className="muted" style={{ flex: '1 1 240px' }}>One invoice per student for the current term. Students who already have one are skipped, so it is safe to run again after late admissions.</p>
        </div>
      </div>
    </Card>
  );
}

function Invoices() {
  const { can } = useAuth();
  const { school } = useSchool();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const params = new URLSearchParams({ page: String(page), ...(status ? { status } : {}), ...(q ? { q } : {}) });
  const list = useQuery({
    queryKey: ['invoices', school.id, params.toString()],
    queryFn: () => api<Page<InvoiceRow>>(`/schools/${school.id}/invoices?${params}`),
    placeholderData: (prev) => prev,
  });
  const remind = useMutation({
    mutationFn: () => api<{ reminders: number }>(`/schools/${school.id}/fees/remind`, { method: 'POST' }),
  });
  const data = list.data;
  const last = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <Card
      title="Invoices"
      actions={
        can('fee.manage', school.id) ? (
          <div className="row" style={{ gap: 8 }}>
            {remind.data && <span className="muted">{remind.data.reminders} reminders queued</span>}
            <Button variant="secondary" disabled={remind.isPending} onClick={() => remind.mutate()}>Send fee reminders</Button>
          </div>
        ) : undefined
      }
      pad={false}
    >
      <div className="row card-pad" style={{ alignItems: 'flex-end', paddingBottom: 12 }}>
        <div style={{ flex: '2 1 220px' }}><Field label="Search" type="search" placeholder="Student or invoice number" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
        <div style={{ flex: '1 1 150px' }}>
          <SelectField label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All</option>
            <option value="unpaid">Unpaid</option>
            <option value="part_paid">Part paid</option>
            <option value="paid">Paid</option>
            <option value="overdue">Overdue</option>
          </SelectField>
        </div>
      </div>
      <DataTable
        rows={data?.items ?? []}
        rowKey={(i) => i.id}
        empty={list.isLoading ? 'Loading…' : 'No invoices match.'}
        columns={[
          { header: 'Invoice', width: '14%', rowHeader: true, cell: (i) => i.number },
          { header: 'Student', width: '24%', cell: (i) => `${i.studentName}${i.className ? ` · ${i.className}` : ''}` },
          { header: 'Total', width: '14%', cell: (i) => naira(i.totalKobo) },
          { header: 'Outstanding', width: '16%', cell: (i) => naira(i.totalKobo - i.paidKobo) },
          { header: 'Due', width: '12%', cell: (i) => i.dueOn },
          { header: 'Status', width: '12%', cell: (i) => <Chip tone={i.overdue ? 'danger' : STATUS[i.status].tone}>{i.overdue ? 'Overdue' : STATUS[i.status].label}</Chip> },
          {
            header: '',
            width: '8%',
            cell: (i) =>
              can('fee.record', school.id) && i.status !== 'paid' ? (
                <button type="button" className="btn-link" style={{ minHeight: 32 }} onClick={() => setOpen(open === i.id ? null : i.id)}>Record payment</button>
              ) : null,
          },
        ]}
      />
      {open && (
        <div className="card-pad" style={{ borderTop: '1px solid var(--line)' }}>
          <RecordPayment
            invoiceId={open}
            onDone={() => {
              setOpen(null);
              void queryClient.invalidateQueries({ queryKey: ['invoices', school.id] });
              void queryClient.invalidateQueries({ queryKey: ['finance', school.id] });
            }}
          />
        </div>
      )}
      {data && data.total > 0 && (
        <div className="row spread card-pad" style={{ borderTop: '1px solid var(--line)' }}>
          <span className="muted">Showing {(data.page - 1) * data.pageSize + 1} to {Math.min(data.page * data.pageSize, data.total)} of {data.total}</span>
          <div className="row" style={{ gap: 8 }}>
            <Button variant="quiet" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
            <Button variant="quiet" disabled={page >= last} onClick={() => setPage(page + 1)}>Next</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function RecordPayment({ invoiceId, onDone }: { invoiceId: string; onDone: () => void }) {
  const detail = useQuery({ queryKey: ['invoice', invoiceId], queryFn: () => api<InvoiceDetail>(`/invoices/${invoiceId}`) });
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('cash');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const record = useMutation({
    mutationFn: () => api(`/invoices/${invoiceId}/payments`, { method: 'POST', body: { amountNaira: Number(amount), method, reference: reference || undefined } }),
    onSuccess: onDone,
    onError: (err) => setError(errorText(err)),
  });
  const d = detail.data;
  if (!d) return <p className="muted">Loading…</p>;
  return (
    <div className="stack">
      <strong>{d.number} · {d.studentName} · {naira(d.totalKobo - d.paidKobo)} outstanding</strong>
      {error && <Alert>{error}</Alert>}
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <div style={{ flex: '0 1 160px' }}><Field label="Amount received (₦)" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
        <div style={{ flex: '0 1 150px' }}>
          <SelectField label="How" value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="cash">Cash at the bursary</option>
            <option value="transfer">Bank transfer seen</option>
            <option value="pos">POS</option>
          </SelectField>
        </div>
        <div style={{ flex: '1 1 180px' }}><Field label="Reference (optional)" value={reference} onChange={(e) => setReference(e.target.value)} /></div>
        <Button disabled={!Number(amount) || record.isPending} onClick={() => record.mutate()} style={{ minHeight: 44 }}>Record and issue receipt</Button>
      </div>
    </div>
  );
}
