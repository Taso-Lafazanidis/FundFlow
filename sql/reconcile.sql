-- Aggregate before matching. Two rows on each side must never become four pairs.
WITH grouped AS (
    SELECT b.id, f.fund, f.reference,
        array_agg(f.line ORDER BY f.line) FILTER (WHERE s.side='internal') AS il,
        array_agg(f.line ORDER BY f.line) FILTER (WHERE s.side='administrator') AS al,
        sum(f.cents) FILTER (WHERE s.side='internal') AS ic,
        sum(f.cents) FILTER (WHERE s.side='administrator') AS ac,
        count(DISTINCT f.event)>1 AS type_diff,
        count(DISTINCT f.effective)>1 AS date_diff
    FROM batch b
    JOIN source_file s ON s.id IN (b.internal_id,b.administrator_id)
    JOIN cash_flow f ON f.source_id=s.id
    WHERE b.id=%s
    GROUP BY b.id,f.fund,f.reference
)
INSERT INTO result
SELECT id,fund,reference,
    CASE WHEN cardinality(il)>1 OR cardinality(al)>1 THEN 'duplicate'
         WHEN il IS NULL THEN 'administrator only'
         WHEN al IS NULL THEN 'internal only'
         ELSE coalesce(nullif(concat_ws(' + ',
              CASE WHEN ic<>ac THEN 'amount mismatch' END,
              CASE WHEN type_diff THEN 'type mismatch' END,
              CASE WHEN date_diff THEN 'date mismatch' END),''),'matched')
    END,
    coalesce(ic,0),coalesce(ac,0),coalesce(il,'{}'),coalesce(al,'{}')
FROM grouped;
