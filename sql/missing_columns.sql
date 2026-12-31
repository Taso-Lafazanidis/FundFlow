-- $1 source. Required headers this file does not have.
SELECT c.header
FROM source_file s
JOIN column_name c USING (side)
WHERE s.id = $1 AND NOT EXISTS (
    SELECT 1
    FROM (SELECT fields FROM raw_row WHERE source_id = $1 ORDER BY line LIMIT 1) h,
         unnest(h.fields) AS name
    WHERE lower(clean(name)) = lower(c.header))
ORDER BY c.header
