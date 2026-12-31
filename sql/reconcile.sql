-- $1 batch. Aggregate before matching. Two rows on each side must never become four pairs.
-- Set-aside rows are grouped too, so a row whose partner could not be read is not called missing.
WITH entry AS (
    SELECT s.side, l.*, l.problems = '{}' AS usable
    FROM batch b
    JOIN source_file s ON s.id IN (b.internal_id,b.administrator_id)
    JOIN ledger_row l ON l.source_id = s.id AND l.rules = b.rules
    WHERE b.id = $1
), side_group AS (
    SELECT side, fund_key, reference_key,
        count(*) FILTER (WHERE usable) AS n,
        min(fund) FILTER (WHERE usable) AS fund, min(reference) FILTER (WHERE usable) AS reference,
        array_agg(line ORDER BY line) FILTER (WHERE usable) AS lines,
        sum(cents) FILTER (WHERE usable) AS cents,
        array_agg(DISTINCT event) FILTER (WHERE usable) AS events,
        array_agg(DISTINCT effective) FILTER (WHERE usable) AS dates,
        count(*) FILTER (WHERE usable) > count(DISTINCT (effective,event,cents)) FILTER (WHERE usable) AS repeats,
        -- A set-aside row with no readable fund could belong to any fund with this reference.
        bool_or(bool_or(fund_key IS NULL AND side='internal')) OVER same_reference AS i_unknown,
        bool_or(bool_or(fund_key IS NULL AND side='administrator')) OVER same_reference AS a_unknown
    FROM entry WHERE reference_key IS NOT NULL
    GROUP BY side, fund_key, reference_key
    WINDOW same_reference AS (PARTITION BY reference_key)
), paired AS (
    SELECT fund_key, reference_key, i, a, coalesce((i).n,0) AS i_rows, coalesce((a).n,0) AS a_rows,
        (i).side IS NOT NULL OR (a).i_unknown AS i_present, (a).side IS NOT NULL OR (i).a_unknown AS a_present
    FROM (SELECT * FROM side_group WHERE side='internal' AND fund_key IS NOT NULL) i
    FULL JOIN (SELECT * FROM side_group WHERE side='administrator' AND fund_key IS NOT NULL) a
        USING (fund_key,reference_key)
)
INSERT INTO comparison
SELECT $1, fund_key, reference_key,
    coalesce((i).fund,(a).fund), coalesce((i).reference,(a).reference),
    CASE
        WHEN i_rows = 0 AND i_present OR a_rows = 0 AND a_present THEN 'other side set aside'
        WHEN a_rows = 0 AND (i).repeats OR i_rows = 0 AND (a).repeats THEN 'duplicate'
        WHEN i_rows = 0 THEN 'administrator only'
        WHEN a_rows = 0 THEN 'internal only'
        -- One payment on one side, recorded in parts that add up to it on the other.
        WHEN i_rows + a_rows > 2 AND least(i_rows,a_rows) = 1
             AND (i).cents = (a).cents AND (i).events = (a).events THEN 'split payment'
        WHEN (i).repeats OR (a).repeats THEN 'duplicate'
        WHEN i_rows + a_rows > 2 THEN 'several rows share this reference'
        ELSE coalesce(nullif(concat_ws(' + ',
            CASE WHEN abs((i).cents) <> abs((a).cents) THEN 'amount mismatch' END,
            CASE WHEN (i).events <> (a).events THEN 'type mismatch' END,
            CASE WHEN (i).dates <> (a).dates THEN 'date mismatch' END),''),'matched')
    END,
    coalesce((i).cents,0), coalesce((a).cents,0), coalesce((i).lines,'{}'), coalesce((a).lines,'{}')
FROM paired
WHERE i_rows > 0 OR a_rows > 0
