-- $1 earlier batch, $2 later batch. What happened to each result that was or is a problem.
SELECT coalesce(b.fund,a.fund) AS fund, coalesce(b.reference,a.reference) AS reference,
    fund_key, reference_key,
    CASE WHEN a.status IS DISTINCT FROM 'matched' AND a.status IS NOT NULL
              AND (b.status IS NULL OR b.status = 'matched') THEN 'closed'
         WHEN a.status IS NULL OR a.status = 'matched' THEN 'new'
         WHEN (a.status,a.internal_cents,a.administrator_cents) = (b.status,b.internal_cents,b.administrator_cents) THEN 'open'
         ELSE 'changed' END AS change
FROM (SELECT * FROM comparison WHERE batch_id = $1) a
FULL JOIN (SELECT * FROM comparison WHERE batch_id = $2) b USING (fund_key,reference_key)
WHERE coalesce(a.status,'matched') <> 'matched' OR coalesce(b.status,'matched') <> 'matched'
ORDER BY fund_key, reference_key
