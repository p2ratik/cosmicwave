import type { z } from 'zod';
import { type Db, fromJson, toJson } from '../../db/database';

/** Reads one JSON value from `settings`; a missing or unreadable one is null. */
export function readSetting<T>(db: Db, key: string, schema: z.ZodType<T>): T | null {
  const row = db.get<{ value: string }>('SELECT value FROM settings WHERE key = $key', { key });
  const parsed = schema.safeParse(fromJson<unknown>(row?.value, null));
  return parsed.success ? parsed.data : null;
}

export function writeSetting(db: Db, key: string, value: unknown): void {
  db.run(
    `INSERT INTO settings (key, value) VALUES ($key, $value)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    { key, value: toJson(value) },
  );
}
