/** Minimal RFC 4180 reader: quoted fields, doubled quotes, commas and line breaks inside quotes. */
export function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((c) => c.trim() !== '')) out.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c.trim() !== '')) out.push(row);
  return out;
}

export const IMPORT_COLUMNS = [
  'admission_no',
  'first_name',
  'last_name',
  'other_names',
  'date_of_birth',
  'gender',
  'class',
  'house',
  'guardian_name',
  'guardian_phone',
  'guardian_email',
  'guardian_relationship',
  'card_uid',
] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];

/** Turns the sheet into one record per row keyed by the known column names; unknown columns are ignored. */
export function toRecords(table: string[][]): { records: Record<ImportColumn, string>[]; missingColumns: string[] } {
  const header = (table[0] ?? []).map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  const index = new Map<ImportColumn, number>();
  for (const col of IMPORT_COLUMNS) {
    const at = header.indexOf(col);
    if (at >= 0) index.set(col, at);
  }
  const required: ImportColumn[] = ['first_name', 'last_name', 'date_of_birth', 'gender', 'class'];
  const missingColumns = required.filter((c) => !index.has(c));
  const records = table.slice(1).map((cells) => {
    const rec = {} as Record<ImportColumn, string>;
    for (const col of IMPORT_COLUMNS) rec[col] = (index.has(col) ? (cells[index.get(col)!] ?? '') : '').trim();
    return rec;
  });
  return { records, missingColumns };
}
