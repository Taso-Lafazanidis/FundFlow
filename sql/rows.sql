-- $1 batch, $2 fund key, $3 reference key. The source rows behind one result,
-- including set-aside rows that may belong to it.
SELECT s.side, l.line, r.fields, l.fund, l.reference, l.effective::text AS effective,
    l.event, l.cents::text AS cents, l.problems
FROM batch b
JOIN source_file s ON s.id IN (b.internal_id,b.administrator_id)
JOIN ledger_row l ON l.source_id = s.id AND l.rules = b.rules
JOIN raw_row r ON r.source_id = l.source_id AND r.line = l.line
WHERE b.id = $1 AND l.reference_key = $3
  AND (l.fund_key = $2 OR l.fund_key IS NULL AND l.problems <> '{}')
ORDER BY s.side DESC, l.line
