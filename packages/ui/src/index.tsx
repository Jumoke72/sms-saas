import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';

/* Small, unstyled-logic components that carry the prototype's look. Pages compose these; they hold no data logic. */

type Variant = 'primary' | 'secondary' | 'quiet' | 'danger';

export function Button({ variant = 'primary', large, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; large?: boolean }) {
  return <button type="button" {...rest} className={`btn btn-${variant}${large ? ' btn-lg' : ''} ${className}`} />;
}

export function Chip({ tone = 'neutral', children }: { tone?: 'ok' | 'warn' | 'danger' | 'neutral'; children: ReactNode }) {
  return <span className={`chip chip-${tone}`}>{children}</span>;
}

export function Card({ title, actions, children, pad = true }: { title?: string; actions?: ReactNode; children: ReactNode; pad?: boolean }) {
  return (
    <section className="card">
      {title && (
        <div className="card-head">
          <h2>{title}</h2>
          {actions}
        </div>
      )}
      <div className={pad ? 'card-pad' : undefined} style={pad && title ? { paddingTop: 0 } : undefined}>
        {children}
      </div>
    </section>
  );
}

export function Stat({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="card card-pad">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {note && <div className="muted" style={{ marginTop: 4, fontSize: 13 }}>{note}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="row spread" style={{ alignItems: 'flex-end' }}>
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="muted" style={{ marginTop: 6 }}>{subtitle}</p>}
      </div>
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}

interface FieldBase {
  label: string;
  hint?: string;
  error?: string;
}

export function Field({ label, hint, error, ...input }: FieldBase & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="field">
      {label}
      <input {...input} aria-invalid={error ? true : undefined} />
      {hint && !error && <span className="hint">{hint}</span>}
      {error && <span className="error">{error}</span>}
    </label>
  );
}

export function SelectField({ label, hint, error, children, ...select }: FieldBase & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <label className="field">
      {label}
      <select {...select}>{children}</select>
      {hint && !error && <span className="hint">{hint}</span>}
      {error && <span className="error">{error}</span>}
    </label>
  );
}

export function Alert({ tone = 'danger', children }: { tone?: 'danger' | 'warn' | 'ok'; children: ReactNode }) {
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={`alert alert-${tone}`}>
      {children}
    </div>
  );
}

export interface Column<T> {
  header: string;
  width?: string;
  cell: (row: T) => ReactNode;
  rowHeader?: boolean;
}

/** The list pattern's table: plain markup, scrolls sideways on narrow screens. */
export function DataTable<T>({ columns, rows, rowKey, empty }: { columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string; empty: string }) {
  if (rows.length === 0) return <p className="muted card-pad">{empty}</p>;
  return (
    <div className="table-wrap">
      <table className="table" style={{ minWidth: 560 }}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.header} scope="col" style={{ width: c.width }}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)}>
              {columns.map((c) => (c.rowHeader ? <th key={c.header} scope="row">{c.cell(row)}</th> : <td key={c.header}>{c.cell(row)}</td>))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
