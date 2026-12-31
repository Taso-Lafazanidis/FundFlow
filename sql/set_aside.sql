-- $1 batch. Rows that could not be read, with their header so each value can be labeled.
SELECT s.side, l.line, l.problems, r.fields,
    (SELECT fields FROM raw_row h WHERE h.source_id = s.id ORDER BY line LIMIT 1) AS header
FROM batch b
JOIN source_file s ON s.id IN (b.internal_id,b.administrator_id)
JOIN ledger_row l ON l.source_id = s.id AND l.rules = b.rules
JOIN raw_row r ON r.source_id = l.source_id AND r.line = l.line
WHERE b.id = $1 AND l.problems <> '{}'
ORDER BY s.side DESC, l.line
