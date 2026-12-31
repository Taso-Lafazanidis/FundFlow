-- $1 source, $2 rule version. Turn raw lines into ledger rows, keeping every problem found.
WITH header AS (
    SELECT line, fields FROM raw_row WHERE source_id = $1 ORDER BY line LIMIT 1
), place AS (
    SELECT min(n) FILTER (WHERE c.field='fund')::int AS fund,
           min(n) FILTER (WHERE c.field='reference')::int AS reference,
           min(n) FILTER (WHERE c.field='date')::int AS date,
           min(n) FILTER (WHERE c.field='event')::int AS event,
           min(n) FILTER (WHERE c.field='currency')::int AS currency,
           min(n) FILTER (WHERE c.field='amount')::int AS amount
    FROM source_file s
    JOIN column_name c USING (side), header h, unnest(h.fields) WITH ORDINALITY AS t(name,n)
    WHERE s.id = $1 AND lower(clean(name)) = lower(c.header)
), split AS (
    -- With the wrong number of columns, no value can be trusted to be in its place.
    SELECT r.line, cardinality(r.fields) = cardinality(h.fields) AS complete,
        cardinality(r.fields) AS found, cardinality(h.fields) AS wanted,
        clean(r.fields[p.fund]) AS fund, clean(r.fields[p.reference]) AS reference,
        clean(r.fields[p.date]) AS date, lower(clean(r.fields[p.event])) AS event,
        upper(clean(r.fields[p.currency])) AS currency, clean(r.fields[p.amount]) AS amount
    FROM raw_row r, header h, place p
    WHERE r.source_id = $1 AND r.line > h.line
), typed AS (
    SELECT *,
        CASE WHEN event IN ('call','capital call') THEN 'CALL' WHEN event = 'distribution' THEN 'DISTRIBUTION' END AS kind,
        CASE WHEN date ~ '^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}$' THEN date
             WHEN date ~ '^[0-9]{1,2}/[0-9]{1,2}/[0-9]{4}$'
             THEN split_part(date,'/',3)||'-'||split_part(date,'/',1)||'-'||split_part(date,'/',2) END AS iso,
        CASE WHEN amount ~ '^[$]?([0-9]{1,15}|[0-9]{1,3}(,[0-9]{3}){1,4})([.][0-9]{1,2})?$'
             THEN (translate(amount,'$,','')::numeric * 100)::bigint END AS size
    FROM split
), checked AS (
    SELECT *, CASE WHEN pg_input_is_valid(iso,'date') THEN iso::date END AS day,
        coalesce(length(fund) > 200 OR length(reference) > 100, false) AS too_long
    FROM typed
)
INSERT INTO ledger_row
SELECT $1, $2, line,
    CASE WHEN complete THEN fund END, CASE WHEN complete THEN fund_key(fund) END,
    CASE WHEN complete THEN reference END, CASE WHEN complete THEN reference_key(reference) END,
    CASE WHEN complete THEN day END, CASE WHEN complete THEN kind END,
    CASE WHEN complete AND size > 0 THEN CASE kind WHEN 'CALL' THEN size WHEN 'DISTRIBUTION' THEN -size END END,
    CASE WHEN NOT complete THEN ARRAY[format('has %s columns, expected %s',found,wanted)]
    ELSE array_remove(ARRAY[
        CASE WHEN fund_key(fund) IS NULL THEN 'missing fund' END,
        CASE WHEN reference IS NULL THEN 'missing reference' END,
        CASE WHEN too_long THEN 'fund or reference is too long' END,
        CASE WHEN date IS NULL THEN 'missing date' WHEN day IS NULL THEN 'unreadable date' END,
        CASE WHEN event IS NULL THEN 'missing activity' WHEN kind IS NULL THEN 'unknown activity' END,
        CASE WHEN currency IS NULL THEN 'missing currency' WHEN currency <> 'USD' THEN 'not in USD' END,
        CASE WHEN amount IS NULL THEN 'missing amount' WHEN size IS NULL THEN 'unreadable amount'
             WHEN size = 0 THEN 'zero amount' END
    ],NULL) END
FROM checked
