CREATE TABLE IF NOT EXISTS source_file (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    side text NOT NULL CHECK (side IN ('internal','administrator')),
    filename text NOT NULL,
    digest text NOT NULL,
    payload bytea NOT NULL,
    loaded_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (side, digest)
);
-- Every line exactly as it was split from the CSV, header included.
CREATE TABLE IF NOT EXISTS raw_row (
    source_id bigint NOT NULL REFERENCES source_file,
    line integer NOT NULL CHECK (line >= 1),
    fields text[] NOT NULL,
    PRIMARY KEY (source_id,line)
);
-- One cleaned row per raw line and rule version. A row with problems is set aside, never dropped.
-- Cents are net cash for the fund: calls are positive, distributions are negative.
CREATE TABLE IF NOT EXISTS ledger_row (
    source_id bigint NOT NULL,
    rules integer NOT NULL,
    line integer NOT NULL,
    fund text,
    fund_key text,
    reference text,
    reference_key text,
    effective date,
    event text CHECK (event IN ('CALL','DISTRIBUTION')),
    cents bigint CHECK (cents <> 0),
    problems text[] NOT NULL,
    PRIMARY KEY (source_id,rules,line),
    FOREIGN KEY (source_id,line) REFERENCES raw_row,
    CHECK (problems <> '{}' OR num_nulls(fund_key,reference_key,effective,event,cents) = 0)
);
CREATE TABLE IF NOT EXISTS batch (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    internal_id bigint NOT NULL REFERENCES source_file,
    administrator_id bigint NOT NULL REFERENCES source_file,
    rules integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (internal_id,administrator_id,rules)
);
CREATE TABLE IF NOT EXISTS comparison (
    batch_id bigint NOT NULL REFERENCES batch,
    fund_key text NOT NULL,
    reference_key text NOT NULL,
    fund text NOT NULL,
    reference text NOT NULL,
    status text NOT NULL,
    internal_cents numeric(30,0) NOT NULL,
    administrator_cents numeric(30,0) NOT NULL,
    internal_lines integer[] NOT NULL,
    administrator_lines integer[] NOT NULL,
    PRIMARY KEY (batch_id,fund_key,reference_key)
);

-- Header names, matched without regard to case or order. Extra columns are ignored.
CREATE OR REPLACE VIEW column_name(side,field,header) AS VALUES
    ('internal','fund','fund_id'), ('internal','reference','reference'), ('internal','date','trade_date'),
    ('internal','event','event'), ('internal','currency','currency'), ('internal','amount','amount'),
    ('administrator','fund','Portfolio'), ('administrator','reference','Transaction'),
    ('administrator','date','EffectiveDate'), ('administrator','event','Activity'),
    ('administrator','currency','CCY'), ('administrator','amount','Value');

-- Trim and collapse whitespace, including non-breaking spaces. Blank becomes null.
CREATE OR REPLACE FUNCTION clean(value text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
    SELECT nullif(btrim(regexp_replace(replace(value,chr(160),' '),'\s+',' ','g')),'')
$$;
-- Ignores case and punctuation: "Harbor Fund IV, L.P." = "HARBOR FUND IV LP".
-- A dot beside a digit separates, so "Fund 1.1" is never "Fund 11". Words are never dropped or guessed.
CREATE OR REPLACE FUNCTION fund_key(value text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
    SELECT clean(regexp_replace(
        regexp_replace(lower(value), '(?<![0-9])[.](?![0-9])|[''’]', '', 'g'),
        '[][!"#$%()*,./:;<=>?@\\^_`{|}~-]+', ' ', 'g'))
$$;
-- Ignores case only. Punctuation in a reference can be meaningful.
CREATE OR REPLACE FUNCTION reference_key(value text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
    SELECT upper(clean(value))
$$;

-- What a reviewer decided about one result. Append only, so earlier decisions stay visible.
CREATE TABLE IF NOT EXISTS review_event (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_id bigint NOT NULL,
    fund_key text NOT NULL,
    reference_key text NOT NULL,
    action text NOT NULL CHECK (action IN ('resolved','reopened')),
    note text NOT NULL CHECK (length(note) <= 1000 AND (action = 'reopened' OR btrim(note) <> '')),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (batch_id,fund_key,reference_key) REFERENCES comparison
);
