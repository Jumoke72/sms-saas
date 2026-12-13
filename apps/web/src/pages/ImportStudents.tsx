import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { ImportReport } from '@sms/shared';
import { Alert, Button, Card, DataTable, PageHeader } from '@sms/ui';
import { api } from '../api';
import { errorText, useSchool } from '../school';

const TEMPLATE =
  'admission_no,first_name,last_name,other_names,date_of_birth,gender,class,house,guardian_name,guardian_phone,guardian_email,guardian_relationship,card_uid\n' +
  ',Adaeze,Okonkwo,,2014-05-03,female,JSS 1A,Blue,Ngozi Okonkwo,08035550142,,Mother,\n';

/** Onboarding import: check the whole sheet first, fix what is flagged, then bring everything in at once. */
export function ImportStudents() {
  const { school } = useSchool();
  const queryClient = useQueryClient();
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [createMissing, setCreateMissing] = useState(true);
  const [report, setReport] = useState<ImportReport | null>(null);

  const run = useMutation({
    mutationFn: (dryRun: boolean) => api<ImportReport>(`/schools/${school.id}/students/import`, { method: 'POST', body: { csv, dryRun, createMissing } }),
    onSuccess: (res) => {
      setReport(res);
      if (res.committed) void queryClient.invalidateQueries();
    },
  });

  const templateUrl = `data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE)}`;
  const clean = report && report.errors.length === 0;

  return (
    <>
      <Link to="/students" style={{ textDecoration: 'none' }}>← Students</Link>
      <PageHeader title="Import students" subtitle="Bring in your student list from a spreadsheet saved as CSV. Up to 2,000 rows at a time." actions={<a className="btn btn-secondary" href={templateUrl} download="students-template.csv">Download template</a>} />
      <Card title="1. Choose the file">
        <div className="stack">
          <label className="field">
            CSV file
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                setFileName(file.name);
                setCsv(await file.text());
                setReport(null);
              }}
            />
            <span className="hint">Columns: first_name, last_name, date_of_birth, gender and class are required. Dates as 2014-05-03 or 03/05/2014.</span>
          </label>
          <label className="row" style={{ gap: 10 }}>
            <input type="checkbox" checked={createMissing} onChange={(e) => setCreateMissing(e.target.checked)} style={{ width: 20, height: 20 }} />
            Create classes and houses that do not exist yet
          </label>
          <div><Button disabled={!csv || run.isPending} onClick={() => run.mutate(true)}>Check the file</Button></div>
        </div>
      </Card>
      {run.error && <Alert>{errorText(run.error)}</Alert>}
      {report && !report.committed && (
        <Card title="2. Review">
          <div className="stack">
            <p>
              <strong>{fileName}</strong>: {report.rows} rows, {report.valid} ready, {report.rows - report.valid} with problems.
              {report.missing.classes.length > 0 && ` New classes: ${report.missing.classes.join(', ')}.`}
              {report.missing.houses.length > 0 && ` New houses: ${report.missing.houses.join(', ')}.`}
            </p>
            {clean ? (
              <>
                <Alert tone="ok">Every row is ready. Nothing has been saved yet.</Alert>
                <div><Button disabled={run.isPending} onClick={() => run.mutate(false)}>Import {report.rows} students</Button></div>
              </>
            ) : (
              <>
                <Alert tone="warn">Fix these in your spreadsheet, save it again and re-check. Nothing is imported until every row is ready.</Alert>
                <DataTable
                  rows={report.errors}
                  rowKey={(e) => `${e.row}:${e.field}:${e.message}`}
                  empty=""
                  columns={[
                    { header: 'Row', width: '12%', rowHeader: true, cell: (e) => e.row },
                    { header: 'Column', width: '28%', cell: (e) => e.field },
                    { header: 'Problem', width: '60%', cell: (e) => e.message },
                  ]}
                />
              </>
            )}
          </div>
        </Card>
      )}
      {report?.committed && (
        <Alert tone="ok">
          Imported {report.imported} students. <Link to="/students">View the student list</Link>
        </Alert>
      )}
    </>
  );
}
