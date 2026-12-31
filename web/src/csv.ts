export type Line = [line: number, fields: string[]];

/** Split CSV like the Python version does. Both pass tests/fixtures/csv_cases.json. */
export function split(side: string, bytes: Uint8Array): Line[] {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); // also drops a byte order mark
  } catch {
    throw new Error(`${side}: save this file as UTF-8 CSV`);
  }
  if (text.includes('\0')) throw new Error(`${side}: this is not a text CSV file`);

  const rows: Line[] = [];
  let fields: string[] = [];
  let field = '';
  let state: 'start' | 'plain' | 'quoted' | 'closed' = 'start';
  let line = 1;
  let first = 1;

  const endRow = () => {
    fields.push(field);
    if (fields.some(f => f.trim())) rows.push([first, fields]);
    fields = [];
    field = '';
    state = 'start';
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const newline = c === '\n' || c === '\r';
    if (newline && c === '\r' && text[i + 1] === '\n') {
      if (state === 'quoted') field += '\r';
      i++;
    }
    if (newline) line++;
    if (state === 'quoted') {
      if (c !== '"') field += newline ? text[i] : c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else state = 'closed';
    } else if (newline) {
      endRow();
      first = line;
    } else if (c === ',') {
      fields.push(field);
      field = '';
      state = 'start';
    } else if (state === 'closed') {
      throw new Error(`${side} line ${first}: unexpected text after a closing quote`);
    } else if (c === '"' && state === 'start') {
      state = 'quoted';
    } else {
      field += c;
      state = 'plain';
    }
  }
  if (state === 'quoted') throw new Error(`${side} line ${first}: a quote is never closed`);
  if (fields.length || field || state === 'closed') endRow();
  return rows;
}
