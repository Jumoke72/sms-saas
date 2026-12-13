import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { bookSchema, naira, type BookRow, type LoanRow } from '@sms/shared';
import { Alert, Button, Card, Chip, DataTable, Field, PageHeader, SelectField } from '@sms/ui';
import { api } from '../api';
import { errorText, fieldErrors, useSchool } from '../school';
import { StudentPicker, fmtDate, inDays, useStudents } from './addons.js';

const BLANK_BOOK = { title: '', author: '', isbn: '', category: '', copies: '1' };

/** The library: catalogue on the left, loans on the right, fines land on the term invoice. */
export function Library() {
  const { school } = useSchool();
  const queryClient = useQueryClient();
  const [q, setQ] = useState('');
  const [openOnly, setOpenOnly] = useState(true);
  const books = useQuery({ queryKey: ['books', school.id, q], queryFn: () => api<BookRow[]>(`/schools/${school.id}/library/books${q ? `?q=${encodeURIComponent(q)}` : ''}`) });
  const loans = useQuery({ queryKey: ['loans', school.id, openOnly], queryFn: () => api<LoanRow[]>(`/schools/${school.id}/library/loans${openOnly ? '?open=1' : ''}`) });
  const students = useStudents(school.id);

  const [bookForm, setBookForm] = useState(BLANK_BOOK);
  const [bookErrors, setBookErrors] = useState<Record<string, string>>({});
  const [issueForm, setIssueForm] = useState({ bookId: '', studentId: '', dueOn: inDays(14) });
  const [fine, setFine] = useState<Record<string, string>>({});
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['books', school.id] });
    void queryClient.invalidateQueries({ queryKey: ['loans', school.id] });
  };

  const addBook = useMutation({
    mutationFn: (body: unknown) => api(`/schools/${school.id}/library/books`, { method: 'POST', body }),
    onSuccess: () => {
      setBookForm(BLANK_BOOK);
      refresh();
    },
    onError: (err) => setBookErrors(fieldErrors(err)),
  });
  const issue = useMutation({
    mutationFn: (body: unknown) => api(`/schools/${school.id}/library/loans`, { method: 'POST', body }),
    onSuccess: () => {
      setIssueForm({ bookId: '', studentId: '', dueOn: inDays(14) });
      refresh();
    },
  });
  const giveBack = useMutation({
    mutationFn: ({ loanId, fineNaira }: { loanId: string; fineNaira: number }) =>
      api(`/schools/${school.id}/library/loans/${loanId}/return`, { method: 'POST', body: { fineNaira } }),
    onSuccess: refresh,
  });

  function submitBook(e: FormEvent) {
    e.preventDefault();
    const parsed = bookSchema.safeParse({
      title: bookForm.title,
      author: bookForm.author || undefined,
      isbn: bookForm.isbn || undefined,
      category: bookForm.category || undefined,
      copies: Number(bookForm.copies) || 1,
    });
    if (!parsed.success) return setBookErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
    setBookErrors({});
    addBook.mutate(parsed.data);
  }

  return (
    <>
      <PageHeader title="Library" subtitle="The catalogue, who has what, and fines that post straight onto the term invoice." />
      {(addBook.isError || issue.isError || giveBack.isError) && (
        <Alert>{errorText(addBook.error ?? issue.error ?? giveBack.error)}</Alert>
      )}
      <div className="two-col">
        <Card title="Catalogue">
          <Field label="Search" placeholder="Title, author or ISBN" value={q} onChange={(e) => setQ(e.target.value)} />
          <DataTable<BookRow>
            columns={[
              { header: 'Title', cell: (b) => <>{b.title}{b.author ? <span className="muted"> — {b.author}</span> : null}</> },
              { header: 'Copies', cell: (b) => `${b.copies - b.onLoan} of ${b.copies} in` },
            ]}
            rows={books.data ?? []}
            rowKey={(b) => b.id}
            empty="No books yet. Add the first one below."
          />
          <form onSubmit={submitBook} className="stack" style={{ marginTop: 12 }}>
            <Field label="Title" value={bookForm.title} onChange={(e) => setBookForm((v) => ({ ...v, title: e.target.value }))} error={bookErrors.title} />
            <div className="grid-2">
              <Field label="Author" value={bookForm.author} onChange={(e) => setBookForm((v) => ({ ...v, author: e.target.value }))} />
              <Field label="ISBN" value={bookForm.isbn} onChange={(e) => setBookForm((v) => ({ ...v, isbn: e.target.value }))} error={bookErrors.isbn} />
            </div>
            <div className="grid-2">
              <Field label="Category" value={bookForm.category} onChange={(e) => setBookForm((v) => ({ ...v, category: e.target.value }))} />
              <Field label="Copies" type="number" min={1} value={bookForm.copies} onChange={(e) => setBookForm((v) => ({ ...v, copies: e.target.value }))} error={bookErrors.copies} />
            </div>
            <Button type="submit" disabled={addBook.isPending}>Add book</Button>
          </form>
        </Card>
        <Card title="Loans" actions={<Button variant="quiet" onClick={() => setOpenOnly((v) => !v)}>{openOnly ? 'Show all' : 'Show open only'}</Button>}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (issueForm.bookId && issueForm.studentId) issue.mutate(issueForm);
            }}
          >
            <SelectField label="Book" value={issueForm.bookId} onChange={(e) => setIssueForm((v) => ({ ...v, bookId: e.target.value }))}>
              <option value="">Choose…</option>
              {(books.data ?? []).filter((b) => b.onLoan < b.copies).map((b) => (
                <option key={b.id} value={b.id}>{b.title}</option>
              ))}
            </SelectField>
            <StudentPicker label="Student" students={students} value={issueForm.studentId} onChange={(id) => setIssueForm((v) => ({ ...v, studentId: id }))} />
            <div className="grid-2">
              <Field label="Due back" type="date" value={issueForm.dueOn} onChange={(e) => setIssueForm((v) => ({ ...v, dueOn: e.target.value }))} />
              <div style={{ alignSelf: 'end' }}><Button type="submit" disabled={issue.isPending || !issueForm.bookId || !issueForm.studentId}>Issue</Button></div>
            </div>
          </form>
          <DataTable<LoanRow>
            columns={[
              { header: 'Book', cell: (l) => l.bookTitle },
              { header: 'Student', cell: (l) => l.studentName },
              { header: 'Due', cell: (l) => <>{fmtDate(l.dueOn)} {l.overdue && <Chip tone="danger">Overdue</Chip>}{l.returnedOn && <Chip tone="ok">Back {fmtDate(l.returnedOn)}</Chip>}{l.fineKobo > 0 && <Chip tone="warn">{naira(l.fineKobo)} fine</Chip>}</> },
              {
                header: '',
                cell: (l) =>
                  l.returnedOn ? null : (
                    <span className="row-actions">
                      <input
                        className="input"
                        style={{ width: 90 }}
                        type="number"
                        min={0}
                        placeholder="Fine ₦"
                        value={fine[l.id] ?? ''}
                        onChange={(e) => setFine((v) => ({ ...v, [l.id]: e.target.value }))}
                      />
                      <Button variant="quiet" disabled={giveBack.isPending} onClick={() => giveBack.mutate({ loanId: l.id, fineNaira: Number(fine[l.id]) || 0 })}>
                        Return
                      </Button>
                    </span>
                  ),
              },
            ]}
            rows={loans.data ?? []}
            rowKey={(l) => l.id}
            empty="No loans yet."
          />
        </Card>
      </div>
    </>
  );
}
