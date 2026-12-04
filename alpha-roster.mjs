const collator = new Intl.Collator('ja', { numeric: true });
const quoteEnds = new Map([['"', '"'], ['“', '”'], ['＂', '＂']]);
const numberHeaders = new Set(['出席番号', '番号', 'no', 'no.', 'number', 'roster no']);
const nameHeaders = new Set(['氏名', '名前', '姓名', '児童名', '生徒名', 'name', '漢字', '氏名(漢字)', '名前(漢字)']);
const kanaHeaders = new Set(['なまえ', 'よみがな', 'よみ', 'ふりがな', 'フリガナ', 'カナ', 'かな', 'かな名', 'kana', 'namekana',
  '氏名(かな)', '氏名(カナ)', '氏名(ふりがな)', '名前(かな)', '名前(ふりがな)']);

function cellText(raw = '') {
  const text = raw.trim();
  const end = quoteEnds.get(text[0]);
  return end && text.length > 1 && text.endsWith(end)
    ? text.slice(1, -1).replaceAll(end + end, end).trim()
    : text;
}

function splitRosterRow(line) {
  const fields = [];
  let delimiter;
  let closing;
  let start = 0;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (closing) {
      if (character === closing) {
        if (line[index + 1] === closing) index += 1;
        else closing = undefined;
      }
    } else if ((character === ',' || character === '\t') && (!delimiter || character === delimiter)) {
      delimiter = character;
      fields.push(line.slice(start, index));
      start = index + 1;
    } else if (quoteEnds.has(character) && !line.slice(start, index).trim()) {
      closing = quoteEnds.get(character);
    }
  }
  fields.push(line.slice(start));
  return { delimiter, fields };
}

function kanaReading(value) {
  const normalized = value.normalize('NFKC');
  return /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(normalized)
    && /^[\p{Script=Hiragana}\p{Script=Katakana}\p{Mark}\sー・]+$/u.test(normalized);
}

function recognizedHeaders(fields) {
  const names = fields.map((field) => cellText(field).normalize('NFKC').toLowerCase());
  const numberIndex = names.findIndex((name) => numberHeaders.has(name));
  if (numberIndex < 0 || names.length < 2) return null;
  let nameIndex = names.findIndex((name) => nameHeaders.has(name));
  let kanaIndex = names.findIndex((name) => kanaHeaders.has(name));
  if (nameIndex < 0) {
    nameIndex = names.findIndex((_, index) => index !== numberIndex && index !== kanaIndex);
    if (nameIndex < 0) {
      nameIndex = kanaIndex;
      kanaIndex = -1;
    }
  }
  return { numberIndex, nameIndex, kanaIndex, columnCount: names.length };
}

function unlabelledName(fields, delimiter) {
  const [rawName, rawKana] = fields;
  const nameKana = cellText(rawKana);
  if (fields.length === 2 && (!nameKana || kanaReading(nameKana))) return { name: cellText(rawName), nameKana };
  return { name: cellText(fields.join(delimiter)) };
}

export function parseRoster(raw) {
  const seen = new Set();
  const entries = [];
  let headers;
  for (const [index, line] of String(raw).replace(/^\uFEFF/, '').split(/\r\n?|\n/).entries()) {
    if (!line.trim()) continue;
    const { delimiter, fields } = splitRosterRow(line);
    if (!headers && !entries.length) {
      headers = recognizedHeaders(fields);
      if (headers) continue;
    }

    const rawNo = cellText(fields[headers?.numberIndex ?? 0]).normalize('NFKC');
    const exactColumns = headers && (headers.kanaIndex !== -1 || headers.columnCount > 2 || headers.numberIndex !== 0);
    const values = exactColumns ? {
      name: cellText(fields[headers.nameIndex]),
      ...(headers.kanaIndex === -1 ? {} : { nameKana: cellText(fields[headers.kanaIndex]) }),
    } : unlabelledName(fields.slice(1), delimiter);
    const number = Number(rawNo);
    if (!/^\d+$/.test(rawNo) || !Number.isSafeInteger(number) || number < 1 || !values.name) {
      throw new Error('名簿の'+(index+1)+'行目を「出席番号、氏名、なまえ」の形式で入力してください。');
    }
    const no = String(number);
    if (seen.has(no)) throw new Error('出席番号 '+no+' が重複しています。');
    seen.add(no);
    entries.push({ no, ...values });
  }
  return entries.sort((a, b) => collator.compare(a.no, b.no));
}

function rosterCell(value) {
  const text = String(value ?? '');
  return /[\t,"]|^[“＂]/u.test(text) ? '"'+text.replaceAll('"', '""')+'"' : text;
}

export function formatRoster(students) {
  if (!students.length) return '';
  return ['出席番号\t氏名\tなまえ', ...students.map(({ no, name, nameKana }) =>
    [no, name, nameKana].map(rosterCell).join('\t'))].join('\n');
}

function combinedName(value) {
  const { fields } = splitRosterRow(value);
  if (fields.length === 2) {
    const [name, nameKana] = fields.map(cellText);
    if (name && kanaReading(nameKana)) return { name, nameKana };
  }
  // The old CSV path stripped quotes at the ends of the whole name, leaving quotes at the separator.
  const damaged = /^(.+?)(?:"[,\t]"?|[,\t]")([^,\t"]+)$/u.exec(value);
  if (damaged) {
    const name = cellText(damaged[1]);
    const nameKana = cellText(damaged[2]);
    if (name && kanaReading(nameKana)) return { name, nameKana };
  }
  return null;
}

function normalizeStudent(student) {
  if (typeof student?.name !== 'string' || typeof student.nameKana === 'string') return student;
  const separated = combinedName(student.name);
  return separated ? { ...student, ...separated } : student;
}

function mapChanged(records, update) {
  const next = records.map(update);
  return next.some((record, index) => record !== records[index]) ? next : records;
}

function mapSessionRosterRows(sessions, updateCohort) {
  return mapChanged(sessions, (session) => {
    const cohorts = mapChanged(session.cohorts, (cohort) => {
      const rows = updateCohort(cohort);
      return rows === cohort.rows ? cohort : { ...cohort, rows };
    });
    return cohorts === session.cohorts ? session : { ...session, cohorts };
  });
}

export function preserveRosterReading(entry, previous) {
  const { nameKana, ...student } = entry;
  const reading = nameKana ?? previous?.nameKana;
  return reading || typeof previous?.nameKana === 'string' || combinedName(student.name)
    ? { ...student, nameKana: reading ?? '' }
    : student;
}

export function normalizeRosterState(state) {
  const classes = mapChanged(state.classes, (schoolClass) => {
    const students = mapChanged(schoolClass.students, normalizeStudent);
    return students === schoolClass.students ? schoolClass : { ...schoolClass, students };
  });
  const readers = new Map(classes.map((schoolClass) =>
    [schoolClass.id, new Map(schoolClass.students.filter((student) => student?.id != null).map((student) => [student.id, student]))]));
  const sessions = mapSessionRosterRows(state.sessions, (cohort) => mapChanged(cohort.rows, (row) => {
    if (typeof row.nameKana === 'string') return row;
    const current = readers.get(cohort.classId)?.get(row.studentId);
    if (current?.name === row.name && typeof current?.nameKana === 'string') {
      return current.nameKana ? { ...row, nameKana: current.nameKana } : row;
    }
    const migrated = normalizeStudent(row);
    if (!migrated.nameKana && current?.nameKana && current.name === migrated.name) return { ...migrated, nameKana: current.nameKana };
    return migrated;
  }));
  return classes === state.classes && sessions === state.sessions ? state : { ...state, classes, sessions };
}

export function updateRosterReadings(sessions, schoolClass) {
  const readers = new Map(schoolClass.students.map((student) => [student.id, student]));
  return mapSessionRosterRows(sessions, (cohort) => cohort.classId !== schoolClass.id ? cohort.rows
    : mapChanged(cohort.rows, (row) => {
      const student = readers.get(row.studentId);
      if (!student || student.name !== row.name || row.nameKana === student.nameKana) return row;
      return { ...row, nameKana: student.nameKana };
    }));
}
