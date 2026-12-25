-- 0039_owner_todo_marks — the owner's open items in the bot (/todo, D-098).
--
-- owner_todo_marks: append-only. The items themselves are code (`OWNER_TODO_ITEMS` in
-- @roi-dealer/command-center); the bot checks most of them itself — domains, mail records, the
-- site, accesses, the mailbox and the signature. The rest the owner marks done, or undone, with a
-- button: the latest mark of an item wins. Keys only, no text.

CREATE TABLE owner_todo_marks (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_key    text NOT NULL CHECK (item_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(item_key) <= 40),
  done        boolean NOT NULL,
  marked_at   timestamptz(3) NOT NULL,
  actor_type  actor_type NOT NULL CHECK (actor_type = 'owner'),
  actor_id    actor_id NOT NULL
);
CREATE INDEX owner_todo_marks_key_idx ON owner_todo_marks (item_key, marked_at DESC);
COMMENT ON TABLE owner_todo_marks IS 'Marks of the owner''s open items (/todo): append-only, keys only.';
