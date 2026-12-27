ALTER TABLE chat_sessions ADD COLUMN compact_threshold BIGINT CHECK (compact_threshold > 0);
