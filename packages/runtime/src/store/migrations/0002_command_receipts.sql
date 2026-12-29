CREATE TABLE command_receipts (
    receipt_key TEXT PRIMARY KEY, digest TEXT NOT NULL, stream_id TEXT NOT NULL,
    from_seq INTEGER NOT NULL, to_seq INTEGER NOT NULL, aliases TEXT, waiting INTEGER NOT NULL DEFAULT 0
  );
