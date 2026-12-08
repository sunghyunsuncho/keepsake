import type { SQLiteDatabase } from 'expo-sqlite';

import { notifyChange } from '@/db/changes';
import { betweenTransactions, inTransaction } from '@/db/moments';
import { ACCOUNT_DATABASE_PATTERN } from '@/db/schema';
import { getSettings, setSetting } from '@/db/settings';
import { getLocalDb } from '@/db/spaces';

// 기기 사진첩은 로그인과 관계없이 이 기기의 기록(Local, keepsake.db)을 보여 준다.
// 로그인하면 화면은 계정 공간을 열므로, 이 기기의 기록·기기 앨범·고른 날을 같은 id로 계정 공간에 비춰 두고(on_device = 1),
// 어느 쪽에서 고쳐도 updated_at이 큰 쪽으로 서로 맞춘다. 그래서 로그아웃해도 이 기기 기록은 그대로 있고,
// 같은 계정의 다른 기기 기록(on_device = 0)은 로그인한 동안만 함께 보인다.
//
// 비춰 둔 기록을 그 계정에 백업할지는 따로 정한다 (applyBackupChoice). 백업하지 않는 행은 sync_state = 'device'라
// 서버로 보내지 않는다. 계정마다 정하므로 한 기기의 기록을 여러 계정에 백업할 수 있다.

const LOCAL = 'device_local';

const MOMENT_COLUMNS = [
  'id', 'source_asset_id', 'source_uri', 'source_missing', 'original_filename', 'media_type', 'duration',
  'width', 'height', 'taken_at', 'taken_tz_offset', 'lat', 'lng', 'place_name', 'memo',
  'created_at', 'updated_at', 'deleted_at',
] as const;
const ALBUM_COLUMNS = [
  'id', 'kind', 'title', 'start_date', 'end_date', 'cover_mode', 'cover_moment_id', 'cover_emoji',
  'created_at', 'updated_at', 'deleted_at',
] as const;
const ALBUM_MOMENT_COLUMNS = ['album_id', 'moment_id', 'position', 'updated_at', 'deleted_at'] as const;
// id는 기기마다 따로 만들 수 있어 고른 날(date)로 맞추고, 받는 쪽의 id를 그대로 둔다.
const REVIEW_COLUMNS = ['id', 'date', 'reviewed_at', 'selected_count', 'updated_at', 'deleted_at'] as const;

const SYNC_PENDING = "sync_state = CASE sync_state WHEN 'synced' THEN 'pending' ELSE sync_state END";

/** 같은 사진의 다른 기록이 받는 쪽에 있으면 비추지 않는다 (이전 버전에서 다른 id로 복사한 기록이 두 번 보이지 않게). */
const sameAssetElsewhere = (target: string, source: string) => `NOT EXISTS (
  SELECT 1 FROM ${target}.moments d WHERE d.id != ${source}.id AND d.deleted_at IS NULL
    AND ${source}.deleted_at IS NULL AND ${source}.source_asset_id IS NOT NULL
    AND d.source_asset_id = ${source}.source_asset_id)`;

const list = (columns: readonly string[], alias?: string) =>
  columns.map((c) => (alias ? `${alias}.${c}` : c)).join(', ');
const assign = (columns: readonly string[], skip: string[] = []) =>
  columns.filter((c) => !skip.includes(c)).map((c) => `${c} = excluded.${c}`).join(', ');

const attached = new WeakSet<SQLiteDatabase>();

async function attachLocal(db: SQLiteDatabase) {
  if (attached.has(db)) return;
  const localDb = await getLocalDb();
  await betweenTransactions(async () => {
    const schemas = await db.getAllAsync<{ name: string }>('PRAGMA database_list');
    if (!schemas.some((schema) => schema.name === LOCAL)) {
      await db.runAsync(`ATTACH DATABASE ? AS ${LOCAL}`, localDb.databasePath);
    }
  });
  attached.add(db);
}

const running = new WeakMap<SQLiteDatabase, { current: Promise<void>; again: boolean }>();
let activeAccountDb: SQLiteDatabase | null = null;

/**
 * 이 기기 기록을 계정 공간과 서로 맞춘다. 도는 중에 다시 불리면 끝난 뒤 한 번 더 돈다.
 * 계정 공간에서만 부른다 (Local을 보는 동안에는 맞출 상대가 없다).
 */
export function mirrorDevice(db: SQLiteDatabase): Promise<void> {
  if (!ACCOUNT_DATABASE_PATTERN.test(db.databasePath.split('/').pop() ?? '')) return Promise.resolve();
  activeAccountDb = db;
  const state = running.get(db);
  if (state) {
    state.again = true;
    return state.current;
  }
  const next = { current: Promise.resolve(), again: false };
  next.current = (async () => {
    try {
      do {
        next.again = false;
        await mirrorOnce(db);
      } while (next.again);
    } finally {
      running.delete(db);
    }
  })();
  running.set(db, next);
  return next.current;
}

/** 로그아웃 전에: 계정 공간에서 고친 이 기기 기록을 Local에 마저 옮긴다. */
export async function flushDeviceMirror() {
  if (activeAccountDb) await mirrorDevice(activeAccountDb);
  activeAccountDb = null;
}

async function mirrorOnce(db: SQLiteDatabase) {
  await attachLocal(db);
  if (!(await getSettings(db)).device_mirror_ready) await prepareAccountSpace(db);
  let changedHere = 0;
  await inTransaction(db, async () => {
    // Local → 계정 공간. 새로 들어오는 행은 일단 백업하지 않는 상태로 두고 applyBackupChoice가 정한다.
    changedHere += (
      await db.runAsync(
        `INSERT INTO main.moments (${list(MOMENT_COLUMNS)}, on_device, sync_state)
         SELECT ${list(MOMENT_COLUMNS, 'l')}, 1, 'device' FROM ${LOCAL}.moments l
         LEFT JOIN main.moments m ON m.id = l.id
         WHERE (m.id IS NULL OR l.updated_at > m.updated_at) AND ${sameAssetElsewhere('main', 'l')}
         ON CONFLICT (id) DO UPDATE SET ${assign(MOMENT_COLUMNS, ['id'])}, on_device = 1, ${SYNC_PENDING}`,
      )
    ).changes;
    changedHere += (
      await db.runAsync(
        `INSERT INTO main.albums (${list(ALBUM_COLUMNS)}, on_device, sync_state)
         SELECT ${list(ALBUM_COLUMNS, 'l')}, 1, 'device' FROM ${LOCAL}.albums l
         LEFT JOIN main.albums a ON a.id = l.id
         WHERE l.kind != 'cloud' AND (a.id IS NULL OR l.updated_at > a.updated_at)
         ON CONFLICT (id) DO UPDATE SET ${assign(ALBUM_COLUMNS, ['id'])}, on_device = 1, ${SYNC_PENDING}`,
      )
    ).changes;
    changedHere += (
      await db.runAsync(
        `INSERT INTO main.album_moments (${list(ALBUM_MOMENT_COLUMNS)}, sync_state)
         SELECT ${list(ALBUM_MOMENT_COLUMNS, 'l')}, 'device' FROM ${LOCAL}.album_moments l
         JOIN ${LOCAL}.albums la ON la.id = l.album_id AND la.kind != 'cloud'
         LEFT JOIN main.album_moments am ON am.album_id = l.album_id AND am.moment_id = l.moment_id
         WHERE am.album_id IS NULL OR l.updated_at > am.updated_at
         ON CONFLICT (album_id, moment_id) DO UPDATE SET ${assign(ALBUM_MOMENT_COLUMNS, ['album_id', 'moment_id'])}, ${SYNC_PENDING}`,
      )
    ).changes;
    changedHere += (
      await db.runAsync(
        `INSERT INTO main.review_sessions (${list(REVIEW_COLUMNS)}, on_device, sync_state)
         SELECT ${list(REVIEW_COLUMNS, 'l')}, 1, 'device' FROM ${LOCAL}.review_sessions l
         LEFT JOIN main.review_sessions r ON r.date = l.date
         WHERE r.date IS NULL OR l.updated_at > r.updated_at
         ON CONFLICT (date) DO UPDATE SET ${assign(REVIEW_COLUMNS, ['id', 'date'])}, on_device = 1, ${SYNC_PENDING}`,
      )
    ).changes;

    // 계정 공간 → Local: 로그인한 동안 이 기기에서 남기거나 고친 것, 다른 기기에서 이 기기 기록을 고친 것.
    await db.runAsync(
      `INSERT INTO ${LOCAL}.moments (${list(MOMENT_COLUMNS)})
       SELECT ${list(MOMENT_COLUMNS, 'm')} FROM main.moments m
       LEFT JOIN ${LOCAL}.moments l ON l.id = m.id
       WHERE m.on_device = 1 AND (l.id IS NULL OR m.updated_at > l.updated_at) AND ${sameAssetElsewhere(LOCAL, 'm')}
       ON CONFLICT (id) DO UPDATE SET ${assign(MOMENT_COLUMNS, ['id'])}`,
    );
    await db.runAsync(
      `INSERT INTO ${LOCAL}.albums (${list(ALBUM_COLUMNS)})
       SELECT ${list(ALBUM_COLUMNS, 'a')} FROM main.albums a
       LEFT JOIN ${LOCAL}.albums l ON l.id = a.id
       WHERE a.on_device = 1 AND a.kind != 'cloud' AND (l.id IS NULL OR a.updated_at > l.updated_at)
       ON CONFLICT (id) DO UPDATE SET ${assign(ALBUM_COLUMNS, ['id'])}`,
    );
    await db.runAsync(
      `INSERT INTO ${LOCAL}.album_moments (${list(ALBUM_MOMENT_COLUMNS)})
       SELECT ${list(ALBUM_MOMENT_COLUMNS, 'am')} FROM main.album_moments am
       JOIN main.albums a ON a.id = am.album_id AND a.on_device = 1 AND a.kind != 'cloud'
       LEFT JOIN ${LOCAL}.album_moments l ON l.album_id = am.album_id AND l.moment_id = am.moment_id
       WHERE l.album_id IS NULL OR am.updated_at > l.updated_at
       ON CONFLICT (album_id, moment_id) DO UPDATE SET ${assign(ALBUM_MOMENT_COLUMNS, ['album_id', 'moment_id'])}`,
    );
    await db.runAsync(
      `INSERT INTO ${LOCAL}.review_sessions (${list(REVIEW_COLUMNS)})
       SELECT ${list(REVIEW_COLUMNS, 'r')} FROM main.review_sessions r
       LEFT JOIN ${LOCAL}.review_sessions l ON l.date = r.date
       WHERE r.on_device = 1 AND (l.date IS NULL OR r.updated_at > l.updated_at)
       ON CONFLICT (date) DO UPDATE SET ${assign(REVIEW_COLUMNS, ['id', 'date'])}`,
    );
  });
  await applyBackupChoice(db);
  // Local만 바뀌었으면 보이는 화면은 그대로다. 알리면 이 함수를 다시 부르게 되므로 계정 공간이 바뀐 때만 알린다.
  if (changedHere > 0) notifyChange();
}

/**
 * 이 계정 공간을 처음 비추기 전에 한 번: 이전 버전에서 Local 기록을 이 계정에 복사할 때 새 id를 줬다.
 * 같은 사진의 Local 기록 id를 계정 쪽 id로 바꿔 둘을 같은 기록으로 잇는다 (Local id는 서버에 없으므로 바꿔도 된다).
 * 물어본 결과(local_imports)로 이 계정의 백업 여부도 정한다.
 */
async function prepareAccountSpace(db: SQLiteDatabase) {
  await inTransaction(db, async () => {
    const pairs = await db.getAllAsync<{ local_id: string; account_id: string }>(
      `SELECT l.id AS local_id, MIN(m.id) AS account_id FROM ${LOCAL}.moments l
       JOIN main.moments m ON m.source_asset_id = l.source_asset_id AND m.deleted_at IS NULL AND m.id != l.id
       WHERE l.deleted_at IS NULL AND l.source_asset_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM main.moments x WHERE x.id = l.id)
         AND NOT EXISTS (SELECT 1 FROM ${LOCAL}.moments y WHERE y.id = m.id)
       GROUP BY l.id`,
    );
    for (const { local_id: localId, account_id: accountId } of pairs) {
      await db.runAsync(`UPDATE ${LOCAL}.moments SET id = ? WHERE id = ?`, accountId, localId);
      await db.runAsync(`UPDATE ${LOCAL}.album_moments SET moment_id = ? WHERE moment_id = ?`, accountId, localId);
      await db.runAsync(`UPDATE ${LOCAL}.albums SET cover_moment_id = ? WHERE cover_moment_id = ?`, accountId, localId);
      await db.runAsync('UPDATE main.moments SET on_device = 1 WHERE id = ?', accountId);
      await db.runAsync(
        'UPDATE OR IGNORE main.local_imports SET local_moment_id = ? WHERE local_moment_id = ?',
        accountId,
        localId,
      );
    }
  });
  const settings = await getSettings(db);
  if (settings.device_backup === null) {
    const decided = await db.getFirstAsync<{ uploaded: number; total: number }>(
      "SELECT SUM(decision = 'uploaded') AS uploaded, COUNT(*) AS total FROM local_imports",
    );
    if ((decided?.uploaded ?? 0) > 0) await setSetting(db, 'device_backup', 'on');
    else if ((decided?.total ?? 0) > 0) await setSetting(db, 'device_backup', 'off');
  }
  await setSetting(db, 'device_mirror_ready', true);
}

/**
 * 비춰 둔 이 기기 기록 중 이 계정에 백업할 것을 정한다 (아직 보내지 않은 행만 바꾼다. 한 번 보낸 기록은 계속 백업한다).
 * 백업하는 것: 연결한 계정('on')이면 빼 두지 않은 기록 전부, 직접 골라 백업한 기록, 안전 앨범·공유 앨범에 담은 기록.
 * 기기 앨범은 연결한 계정이거나 안전 앨범에 연결했을 때, 앨범의 사진 연결은 앨범과 사진을 모두 백업할 때 보낸다.
 */
export async function applyBackupChoice(db: SQLiteDatabase) {
  const on = (await getSettings(db)).device_backup === 'on' ? 1 : 0;
  const wantMoment = `(id IN (SELECT local_moment_id FROM local_imports WHERE decision = 'uploaded')
    OR (${on} = 1 AND id NOT IN (SELECT local_moment_id FROM local_imports WHERE decision = 'skipped'))
    OR EXISTS (SELECT 1 FROM album_moments cam JOIN albums ca ON ca.id = cam.album_id
      WHERE cam.moment_id = moments.id AND cam.deleted_at IS NULL AND ca.deleted_at IS NULL AND ca.kind = 'cloud')
    OR id IN (SELECT moment_id FROM shared_items))`;
  const wantAlbum = `(${on} = 1 OR id IN (
    SELECT source_album_id FROM albums WHERE kind = 'cloud' AND deleted_at IS NULL AND source_album_id IS NOT NULL))`;
  const wantMember = `(NOT EXISTS (SELECT 1 FROM albums a WHERE a.id = album_id AND a.sync_state = 'device')
    AND NOT EXISTS (SELECT 1 FROM moments m WHERE m.id = moment_id AND m.sync_state = 'device'))`;
  const deviceMember = `album_id IN (SELECT id FROM albums WHERE on_device = 1 AND kind != 'cloud')`;
  await inTransaction(db, async () => {
    await db.runAsync(
      `UPDATE moments SET sync_state = 'local_only'
       WHERE on_device = 1 AND sync_state = 'device' AND deleted_at IS NULL AND ${wantMoment}`,
    );
    await db.runAsync(
      `UPDATE moments SET sync_state = 'device' WHERE on_device = 1 AND sync_state = 'local_only' AND NOT ${wantMoment}`,
    );
    await db.runAsync(
      `UPDATE albums SET sync_state = 'local_only'
       WHERE on_device = 1 AND kind != 'cloud' AND sync_state = 'device' AND deleted_at IS NULL AND ${wantAlbum}`,
    );
    await db.runAsync(
      `UPDATE albums SET sync_state = 'device'
       WHERE on_device = 1 AND kind != 'cloud' AND sync_state = 'local_only' AND NOT ${wantAlbum}`,
    );
    await db.runAsync(
      `UPDATE album_moments SET sync_state = 'local_only'
       WHERE ${deviceMember} AND sync_state = 'device' AND deleted_at IS NULL AND ${wantMember}`,
    );
    await db.runAsync(
      `UPDATE album_moments SET sync_state = 'device'
       WHERE ${deviceMember} AND sync_state = 'local_only' AND NOT ${wantMember}`,
    );
    await db.runAsync(
      `UPDATE review_sessions SET sync_state = CASE WHEN ${on} = 1 THEN 'local_only' ELSE 'device' END
       WHERE on_device = 1 AND sync_state = CASE WHEN ${on} = 1 THEN 'device' ELSE 'local_only' END
         AND (${on} = 0 OR deleted_at IS NULL)`,
    );
  });
}
