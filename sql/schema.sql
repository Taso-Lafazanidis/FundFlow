CREATE TABLE IF NOT EXISTS source_file (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    side text NOT NULL CHECK (side IN ('internal','administrator')),
    filename text NOT NULL,
    digest text NOT NULL,
    payload bytea NOT NULL,
    loaded_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (side, digest)
);
CREATE TABLE IF NOT EXISTS cash_flow (
    source_id bigint NOT NULL REFERENCES source_file,
    line integer NOT NULL CHECK (line >= 2),
    fund text NOT NULL,
    reference text NOT NULL,
    effective date NOT NULL,
    event text NOT NULL CHECK (event IN ('CALL','DISTRIBUTION')),
    cents bigint NOT NULL CHECK (cents > 0),
    PRIMARY KEY (source_id,line)
);
CREATE TABLE IF NOT EXISTS batch (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    internal_id bigint NOT NULL REFERENCES source_file,
    administrator_id bigint NOT NULL REFERENCES source_file,
    rules integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (internal_id,administrator_id,rules)
);
CREATE TABLE IF NOT EXISTS result (
    batch_id bigint NOT NULL REFERENCES batch,
    fund text NOT NULL,
    reference text NOT NULL,
    status text NOT NULL,
    internal_cents numeric(30,0) NOT NULL,
    administrator_cents numeric(30,0) NOT NULL,
    internal_lines integer[] NOT NULL,
    administrator_lines integer[] NOT NULL,
    PRIMARY KEY (batch_id,fund,reference)
);
