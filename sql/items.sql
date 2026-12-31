-- $1 batch. Every result with its latest review. A review carries over to a later batch
-- only while the result is exactly the same, so new facts always need a new decision.
SELECT c.fund_key, c.reference_key, c.fund, c.reference, c.status,
    c.internal_cents::text AS internal, c.administrator_cents::text AS administrator,
    c.internal_lines, c.administrator_lines,
    coalesce(e.action = 'resolved', false) AS resolved, e.note
FROM comparison c
LEFT JOIN (
    SELECT DISTINCT ON (r.fund_key, r.reference_key, old.status, old.internal_cents, old.administrator_cents)
        r.fund_key, r.reference_key, r.action, r.note, old.status, old.internal_cents, old.administrator_cents
    FROM review_event r
    JOIN comparison old USING (batch_id,fund_key,reference_key)
    WHERE r.batch_id <= $1
    ORDER BY r.fund_key, r.reference_key, old.status, old.internal_cents, old.administrator_cents, r.id DESC
) e USING (fund_key,reference_key,status,internal_cents,administrator_cents)
WHERE c.batch_id = $1
ORDER BY c.fund_key, c.reference_key
