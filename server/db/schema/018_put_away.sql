-- Recent cards a person archived or deleted. A deleted one is hidden at once, and leaves the live tables 30 days later
-- (server/history/put-away.ts). An archived one stays until it is put back or deleted.
CREATE TABLE dbo.history_put_away (
    owner_id char(64) NOT NULL,
    entry_id uniqueidentifier NOT NULL,
    state varchar(8) NOT NULL CHECK (state IN ('archived', 'deleted')),
    put_at datetime2(3) NOT NULL,
    CONSTRAINT pk_history_put_away PRIMARY KEY (owner_id, entry_id)
);
CREATE INDEX ix_history_put_away_deleted ON dbo.history_put_away(put_at) WHERE state = 'deleted';
