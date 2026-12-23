/**
 * Thread search: a full-text index over message bodies and one over thread subjects. Both are
 * external content (`content=`), so the text stays in `messages` and `threads` and the index only
 * points at it. The triggers keep them in step inside the transaction that writes the row, for
 * every INSERT, UPDATE and DELETE. Not for INSERT OR REPLACE: SQLite fires no delete trigger for the
 * row it replaces, so never use it on these two tables. Nothing deletes or edits a message or a
 * subject today; those triggers are there so a future prune or edit cannot leave the index pointing
 * at text that is gone. `rebuild` indexes every row already stored, once, before the hub serves anything.
 */
export const MIGRATION_013 = `
CREATE VIRTUAL TABLE message_search USING fts5(
  body, content='messages', content_rowid='seq',
  tokenize='porter unicode61 remove_diacritics 2');
CREATE VIRTUAL TABLE thread_search USING fts5(
  subject, content='threads', content_rowid='id',
  tokenize='porter unicode61 remove_diacritics 2');

CREATE TRIGGER message_search_insert AFTER INSERT ON messages BEGIN
  INSERT INTO message_search(rowid, body) VALUES (new.seq, new.body);
END;
CREATE TRIGGER message_search_delete AFTER DELETE ON messages BEGIN
  INSERT INTO message_search(message_search, rowid, body) VALUES ('delete', old.seq, old.body);
END;
CREATE TRIGGER message_search_update AFTER UPDATE OF body ON messages BEGIN
  INSERT INTO message_search(message_search, rowid, body) VALUES ('delete', old.seq, old.body);
  INSERT INTO message_search(rowid, body) VALUES (new.seq, new.body);
END;

CREATE TRIGGER thread_search_insert AFTER INSERT ON threads BEGIN
  INSERT INTO thread_search(rowid, subject) VALUES (new.id, new.subject);
END;
CREATE TRIGGER thread_search_delete AFTER DELETE ON threads BEGIN
  INSERT INTO thread_search(thread_search, rowid, subject) VALUES ('delete', old.id, old.subject);
END;
CREATE TRIGGER thread_search_update AFTER UPDATE OF subject ON threads BEGIN
  INSERT INTO thread_search(thread_search, rowid, subject) VALUES ('delete', old.id, old.subject);
  INSERT INTO thread_search(rowid, subject) VALUES (new.id, new.subject);
END;

INSERT INTO message_search(message_search) VALUES ('rebuild');
INSERT INTO thread_search(thread_search) VALUES ('rebuild');
`;
