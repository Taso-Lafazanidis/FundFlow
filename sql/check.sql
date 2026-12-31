-- $1 batch. Recount from the source rows. Anything returned means the result must not be published.
WITH entry AS (
    SELECT s.side, l.*
    FROM batch b
    JOIN source_file s ON s.id IN (b.internal_id,b.administrator_id)
    JOIN ledger_row l ON l.source_id = s.id AND l.rules = b.rules
    WHERE b.id = $1
), used AS (
    SELECT side, line, fund_key, reference_key
    FROM comparison c, LATERAL (
        SELECT 'internal' AS side, unnest(c.internal_lines) AS line
        UNION ALL SELECT 'administrator', unnest(c.administrator_lines)) u
    WHERE batch_id = $1
)
SELECT 'row used other than exactly once' AS failure
FROM (SELECT side, line FROM entry WHERE problems = '{}') e
FULL JOIN (SELECT side, line, count(*) AS n FROM used GROUP BY side, line) u USING (side,line)
WHERE e.side IS NULL OR u.n IS DISTINCT FROM 1
UNION ALL
SELECT 'row in the wrong group' FROM used u JOIN entry e USING (side,line)
WHERE (u.fund_key,u.reference_key) IS DISTINCT FROM (e.fund_key,e.reference_key)
UNION ALL
SELECT 'amounts do not add up'
FROM (SELECT * FROM comparison WHERE batch_id = $1) c
LEFT JOIN (
    SELECT fund_key, reference_key,
        coalesce(sum(cents) FILTER (WHERE side='internal'),0) AS i,
        coalesce(sum(cents) FILTER (WHERE side='administrator'),0) AS a
    FROM entry WHERE problems = '{}' GROUP BY fund_key, reference_key
) e USING (fund_key,reference_key)
WHERE c.internal_cents IS DISTINCT FROM e.i OR c.administrator_cents IS DISTINCT FROM e.a
UNION ALL
-- Ledger rows are unique and must point at a raw line, so equal counts mean none is missing.
SELECT 'raw line missing'
WHERE (SELECT count(*) FROM entry) + 2 <> (  -- one header per file
    SELECT count(*) FROM raw_row
    WHERE source_id IN (SELECT internal_id FROM batch WHERE id = $1
                        UNION ALL SELECT administrator_id FROM batch WHERE id = $1))
LIMIT 1
