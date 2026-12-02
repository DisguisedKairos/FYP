-- Daily AI news-based fraud monitoring. One scheduled run per Singapore day;
-- staff may start further manual runs. Reports hold cited public sources only.
CREATE TABLE news_monitoring_runs (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 100),
  run_date DATE NOT NULL,
  trigger TEXT NOT NULL CHECK(trigger IN ('scheduled','manual')),
  actor_id BIGINT REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running','completed','partial','unavailable','failed')),
  report_json JSONB CHECK(report_json IS NULL OR (jsonb_typeof(report_json)='object' AND pg_column_size(report_json)<=400000)),
  error_code TEXT CHECK(error_code IS NULL OR error_code ~ '^[A-Z_]{1,60}$'),
  started_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ,
  CHECK((trigger='manual')=(actor_id IS NOT NULL))
);
CREATE UNIQUE INDEX news_monitoring_scheduled_day ON news_monitoring_runs(run_date) WHERE trigger='scheduled';
CREATE INDEX news_monitoring_recent ON news_monitoring_runs(started_at DESC);
