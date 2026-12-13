// Column helpers shared by every schema file. The database uses snake_case names; the
// Drizzle client is created with `casing: 'snake_case'`, so TypeScript keys stay camelCase.
import { integer, timestamp } from 'drizzle-orm/pg-core';

/** Identity primary key. "By default" so imports (V1 data) can keep their own ids when useful. */
export const id = () => integer().primaryKey().generatedByDefaultAsIdentity();

/** A point in time, stored with its time zone. */
export const ts = () => timestamp({ withTimezone: true, mode: 'date' });

export const createdAt = () => ts().notNull().defaultNow();
export const updatedAt = () => ts().notNull().defaultNow().$onUpdate(() => new Date());
