CREATE TABLE dbo.photo_grades_saved (
    owner_id char(64) NOT NULL,
    grade_id uniqueidentifier NOT NULL,
    graded_at datetime2(3) NOT NULL,
    title nvarchar(80) NULL,
    notes nvarchar(500) NULL,
    result_json nvarchar(max) NOT NULL CHECK (ISJSON(result_json) = 1),
    thumbnail varbinary(max) NULL,
    CONSTRAINT pk_photo_grades_saved PRIMARY KEY (owner_id, grade_id)
);
CREATE INDEX ix_photo_grades_time ON dbo.photo_grades_saved(owner_id, graded_at DESC);
