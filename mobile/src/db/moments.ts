import { randomUUID } from 'expo-crypto';
import type { SQLiteDatabase } from 'expo-sqlite';

import { notifyChange } from '@/db/changes';
import { dayRange, localDateKey } from '@/lib/dates';

/**
 * local_only: 서버에 아직 없음 → pending: 서버에 있지만 고침 → synced.
 * device: 계정 공간에 비춰 둔 이 기기 기록 중 이 계정에 백업하지 않는 것 (보내지 않는다, db/mirror.ts).
 */
export type SyncState = 'local_only' | 'pending' | 'synced' | 'device';
export type MediaType = 'photo' | 'video';

export type Moment = {
  id: string;
  /** 기기 사진첩 사진 id. 기기마다 다르므로 동기화하지 않는다. 다른 기기에서 받은 기록은 null. */
  source_asset_id: string | null;
  /** 기기 사진첩 사진을 그릴 주소 (iOS ph://, Android file://) */
  source_uri: string | null;
  /** 기기 사진첩에서 원본을 찾지 못함 (0|1). 지워진 사진 */
  source_missing: number;
  original_filename: string | null;
  media_type: MediaType;
  /** 동영상 재생 시간(초). 사진은 null */
  duration: number | null;
  width: number | null;
  height: number | null;
  taken_at: string;
  /** 촬영지 시간대 (UTC 기준 분). null이면 기기 시간대로 보여준다. */
  taken_tz_offset: number | null;
  lat: number | null;
  lng: number | null;
  place_name: string | null;
  memo: string;
  /**
   * 이 사진만 따로 고른 보관 화질. null이면 담긴 안전 앨범의 화질을 따른다 (원본 보관 앨범이 하나라도 있으면 원본).
   * 공유 앨범에는 쓰지 않는다: 공유 앨범은 그 앨범 항목의 화질(사진마다 고른 화질, 없으면 앨범 화질)을 따른다
   * (구성원에게 보이는 파일과 앨범 용량이 그 화질로 정해진다, shared_items.photo_quality).
   */
  cloud_quality: 'original' | 'display' | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  sync_state: SyncState;
  /** Cloud에 원본/표시용 사진(동영상은 대표 장면)이 올라가 있는지 (0|1) */
  original_uploaded: number;
  display_uploaded: number;
  /** Cloud에 목록·표지용 썸네일이 올라가 있는지 (0|1) */
  thumb_uploaded: number;
  /** Cloud에 효율 보관 동영상(720p)이 올라가 있는지 (0|1). 동영상만 */
  compact_uploaded: number;
  /** 사진첩 연결을 서버에 보냈는지 (0|1) */
  source_link_synced: number;
  /** 이 기기에서 남긴 기록인지 (0|1). 계정 공간에서 다른 기기에서 받은 기록은 0이다 (db/mirror.ts). */
  on_device: number;
};

export type NewMoment = Pick<
  Moment,
  | 'id'
  | 'source_asset_id'
  | 'source_uri'
  | 'original_filename'
  | 'media_type'
  | 'duration'
  | 'width'
  | 'height'
  | 'taken_at'
  | 'taken_tz_offset'
  | 'lat'
  | 'lng'
>;

export type MomentEdit = Partial<Pick<Moment, 'memo' | 'place_name' | 'taken_at' | 'cloud_quality'>>;

export const MOMENT_COLUMNS = [
  'id',
  'source_asset_id',
  'source_uri',
  'source_missing',
  'original_filename',
  'media_type',
  'duration',
  'width',
  'height',
  'taken_at',
  'taken_tz_offset',
  'lat',
  'lng',
  'place_name',
  'memo',
  'cloud_quality',
  'created_at',
  'updated_at',
  'deleted_at',
  'sync_state',
  'original_uploaded',
  'display_uploaded',
  'thumb_uploaded',
  'compact_uploaded',
] as const satisfies readonly (keyof Moment)[];

/** 이 기기에서만 의미가 있는 값 (사진첩 연결, Cloud 동기화 상태). 서버로 보내지 않는다. */
export const DEVICE_ONLY_COLUMNS = [
  'source_asset_id',
  'source_uri',
  'source_missing',
  'sync_state',
  'original_uploaded',
  'display_uploaded',
  'thumb_uploaded',
  'compact_uploaded',
] as const;
export const SYNCED_MOMENT_COLUMNS = MOMENT_COLUMNS.filter(
  (c): c is Exclude<(typeof MOMENT_COLUMNS)[number], (typeof DEVICE_ONLY_COLUMNS)[number]> =>
    !(DEVICE_ONLY_COLUMNS as readonly string[]).includes(c),
);

export function listMoments(db: SQLiteDatabase) {
  return db.getAllAsync<Moment>(
    'SELECT * FROM moments WHERE deleted_at IS NULL ORDER BY taken_at DESC, created_at DESC',
  );
}

/** 검색어를 띄어쓰기로 나눈 낱말. 같은 낱말은 한 번만 본다. */
export function searchTerms(query: string) {
  // SQLite lower()는 ASCII만 바꾸므로 검색어도 ASCII만 소문자로 바꿔 같은 기준으로 맞춘다.
  const lowered = query.trim().replace(/[A-Z]/g, (c) => c.toLowerCase());
  return [...new Set(lowered.split(/\s+/).filter(Boolean))].slice(0, SEARCH_TERM_LIMIT);
}

const SEARCH_TERM_LIMIT = 8;
export const SEARCH_RESULT_LIMIT = 300;

/**
 * 메모와 장소로 기록을 찾는다. 낱말마다 메모나 장소 어딘가에 들어 있어야 한다 ("제주 바다" → 둘 다 있는 기록).
 * 기록은 기기 DB에만 있으므로 서버 없이, 로그인하지 않아도 찾는다. 최근에 찍은 순서로 돌려준다.
 */
export function searchMoments(db: SQLiteDatabase, query: string) {
  const terms = searchTerms(query);
  if (terms.length === 0) return Promise.resolve([] as Moment[]);
  // LIKE의 %와 _는 글자 그대로 찾도록 \로 막는다. SQLite LIKE는 ASCII만 대소문자를 무시하므로 lower()로 맞춘다.
  const patterns = terms.map((term) => `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  const where = patterns
    .map(() => `(lower(memo) LIKE ? ESCAPE '\\' OR lower(IFNULL(place_name, '')) LIKE ? ESCAPE '\\')`)
    .join(' AND ');
  return db.getAllAsync<Moment>(
    `SELECT * FROM moments WHERE deleted_at IS NULL AND ${where}
     ORDER BY taken_at DESC, created_at DESC LIMIT ${SEARCH_RESULT_LIMIT}`,
    patterns.flatMap((pattern) => [pattern, pattern]),
  );
}

/** 가장 최근에 보관한 사진. 고른 순서를 보여 주는 작은 미리보기에 쓴다. */
export function listRecentlySavedMoments(db: SQLiteDatabase, limit: number) {
  return db.getAllAsync<Moment>(
    'SELECT * FROM moments WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT ?',
    limit,
  );
}

export function getMoment(db: SQLiteDatabase, id: string) {
  return db.getFirstAsync<Moment>('SELECT * FROM moments WHERE id = ? AND deleted_at IS NULL', id);
}

/** 날짜 화면에서 이미 고른 사진을 표시하기 위해 원본 asset ID → moment ID를 돌려준다. */
export async function momentIdsByAsset(db: SQLiteDatabase, assetIds: string[]) {
  const result = new Map<string, string>();
  // SQLite 바인딩 변수 한도(기본 32766)보다 충분히 작게 나눈다.
  for (let i = 0; i < assetIds.length; i += 500) {
    const chunk = assetIds.slice(i, i + 500);
    const rows = await db.getAllAsync<{ id: string; source_asset_id: string }>(
      `SELECT id, source_asset_id FROM moments
       WHERE deleted_at IS NULL AND source_asset_id IN (${chunk.map(() => '?').join(',')})`,
      chunk,
    );
    rows.forEach((row) => result.set(row.source_asset_id, row.id));
  }
  return result;
}

/**
 * 여러 쓰기를 한 트랜잭션으로 묶는다.
 * withExclusiveTransactionAsync는 별도 연결을 열어서, 그동안 기본 연결의 쓰기(장소 채우기, 메모 자동 저장)가
 * "database is locked"로 실패할 수 있다. 그래서 기본 연결에서 트랜잭션을 쓰고, BEGIN이 겹치지 않게
 * 이 함수로 들어오는 트랜잭션을 하나씩 차례로 실행한다.
 *
 * BEGIN IMMEDIATE로 시작한다. 그냥 BEGIN은 첫 문장이 읽기면 읽기 트랜잭션이 되고, 나중에 쓰기로 올리는 순간
 * 다른 연결(getLocalDb, 공간 전환 전 연결)이 그 사이 썼다면 busy_timeout을 기다리지 않고 바로 "database is locked"가 난다.
 * 같은 연결의 다른 화면 읽기가 BEGIN 직후에 끼어들어도 그렇게 된다. 처음부터 쓰기 잠금을 잡으면 busy_timeout만큼 기다린다.
 */
let transactionQueue: Promise<unknown> = Promise.resolve();
export function inTransaction(db: SQLiteDatabase, task: () => Promise<void>) {
  return betweenTransactions(async () => {
    await db.execAsync('BEGIN IMMEDIATE');
    try {
      await task();
      await db.execAsync('COMMIT');
    } catch (error) {
      // ROLLBACK이 실패해도(이미 끝난 트랜잭션) 원래 오류를 알린다.
      await db.execAsync('ROLLBACK').catch(() => {});
      throw error;
    }
  });
}

/** inTransaction의 트랜잭션 사이에서 실행한다. ATTACH처럼 트랜잭션 안에서 할 수 없는 일에 쓴다. */
export function betweenTransactions<T>(task: () => Promise<T>): Promise<T> {
  const run = transactionQueue.then(task);
  transactionQueue = run.catch(() => {});
  return run;
}

/** 이 사진(보관함 asset)으로 이미 남긴 기록 ID. 같은 사진이 두 번 남지 않게 확인한다. */
export async function findMomentByAsset(db: SQLiteDatabase, assetId: string) {
  const row = await db.getFirstAsync<{ id: string }>(
    'SELECT id FROM moments WHERE source_asset_id = ? AND deleted_at IS NULL',
    assetId,
  );
  return row?.id ?? null;
}

/** 아직 지워지지 않은 기록 ID만 돌려준다 (방금 남긴 사진 목록에서 그 사이 지운 기록을 빼기 위해). */
export async function activeMomentIds(db: SQLiteDatabase, ids: string[]) {
  if (ids.length === 0) return new Set<string>();
  const rows = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM moments WHERE deleted_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`,
    ids,
  );
  return new Set(rows.map((row) => row.id));
}

export async function insertMoment(db: SQLiteDatabase, moment: NewMoment, reviewDate: string) {
  const now = new Date().toISOString();
  await inTransaction(db, async () => {
    await db.runAsync(
      `INSERT INTO moments (id, source_asset_id, source_uri,
         original_filename, media_type, duration, width, height, taken_at, taken_tz_offset, lat, lng,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      moment.id,
      moment.source_asset_id,
      moment.source_uri,
      moment.original_filename,
      moment.media_type,
      moment.duration,
      moment.width,
      moment.height,
      moment.taken_at,
      moment.taken_tz_offset,
      moment.lat,
      moment.lng,
      now,
      now,
    );
    await recordReview(db, reviewDate, now);
  });
  notifyChange();
}

/**
 * 고친 시각(SQL 식). 이 기기 시계가 다른 기기보다 조금 늦어도, 방금 받은 값을 고치면 이전 updated_at보다
 * 뒤가 되게 한다. 그래야 서버와 다른 기기가 'updated_at이 큰 쪽이 이긴다' 규칙으로 이 수정을 받아들인다.
 * value는 새 시각을 나타내는 SQL 식(`?`, `excluded.updated_at`)이고 한 번만 들어간다.
 */
export function laterThanBefore(value: string) {
  // 이전 값을 읽지 못하면(형식이 깨진 경우) ''가 되어 새 시각을 그대로 쓴다.
  return `MAX(${value}, IFNULL(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'), ''))`;
}

/**
 * 지워진 기록은 고치지 않는다. 상세 화면을 떠날 때 남은 입력을 저장하는데, 그 사이 기록이 지워졌다면
 * updated_at만 올라가 동기화에서 이 삭제 기록이 더 최신으로 취급될 수 있다.
 */
export async function updateMoment(db: SQLiteDatabase, id: string, edit: MomentEdit) {
  const entries = Object.entries(edit).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return;
  const now = new Date().toISOString();
  await db.runAsync(
    `UPDATE moments SET ${entries.map(([key]) => `${key} = ?`).join(', ')}, updated_at = ${laterThanBefore('?')},
       sync_state = CASE sync_state WHEN 'synced' THEN 'pending' ELSE sync_state END
     WHERE id = ? AND deleted_at IS NULL`,
    [...entries.map(([, value]) => value as string | null), now, id],
  );
  notifyChange();
}

/** 여러 기록의 보관 화질을 한 번에 정한다 (안전 앨범에 사진을 담을 때). null이면 앨범 화질을 따르게 한다. */
export async function setMomentsCloudQuality(db: SQLiteDatabase, ids: string[], quality: Moment['cloud_quality']) {
  if (ids.length === 0) return;
  const now = new Date().toISOString();
  await inTransaction(db, async () => {
    for (const id of ids) {
      await db.runAsync(
        `UPDATE moments SET cloud_quality = ?, updated_at = ${laterThanBefore('?')},
           sync_state = CASE sync_state WHEN 'synced' THEN 'pending' ELSE sync_state END
         WHERE id = ? AND deleted_at IS NULL AND cloud_quality IS NOT ?`,
        quality,
        now,
        id,
        quality,
      );
    }
  });
  notifyChange();
}

/**
 * 사진 좌표로 찾은 장소 이름과 시간대를 채운다. 사용자가 이미 입력했거나 EXIF로 정해진 값은
 * 덮어쓰지 않는다 (지오코딩은 기록을 만든 뒤 따로 돌기 때문에 그 사이 사용자가 고칠 수 있다).
 */
export async function fillPlaceIfEmpty(
  db: SQLiteDatabase,
  id: string,
  placeName: string,
  tzOffset: number | null,
) {
  const now = new Date().toISOString();
  const result = await db.runAsync(
    `UPDATE moments SET
       place_name = COALESCE(place_name, ?),
       taken_tz_offset = COALESCE(taken_tz_offset, ?),
       updated_at = ${laterThanBefore('?')},
       sync_state = CASE sync_state WHEN 'synced' THEN 'pending' ELSE sync_state END
     WHERE id = ? AND deleted_at IS NULL
       AND (place_name IS NULL OR (taken_tz_offset IS NULL AND ? IS NOT NULL))`,
    placeName,
    tzOffset,
    now,
    id,
    tzOffset,
  );
  if (result.changes > 0) notifyChange();
}

/** 소프트 삭제. 나중에 동기화할 때 삭제 사실을 서버에 전달하기 위해 행은 남긴다. */
export async function softDeleteMoment(db: SQLiteDatabase, id: string, reviewDate?: string) {
  const now = new Date().toISOString();
  await inTransaction(db, async () => {
    await db.runAsync(
      `UPDATE moments SET deleted_at = ?, updated_at = ${laterThanBefore('?')},
         sync_state = CASE sync_state WHEN 'synced' THEN 'pending' ELSE sync_state END
       WHERE id = ?`,
      now,
      now,
      id,
    );
    if (reviewDate) await recordReview(db, reviewDate, now);
  });
  notifyChange();
}

// 고르기 화면에서 그날 사진을 고를 때마다 그날의 선택 기록을 갱신한다.
async function recordReview(db: SQLiteDatabase, date: string, now: string) {
  const { start, end } = dayRange(date);
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM moments
     WHERE deleted_at IS NULL AND taken_at >= ? AND taken_at < ?`,
    start.toISOString(),
    end.toISOString(),
  );
  await db.runAsync(
    `INSERT INTO review_sessions (id, date, reviewed_at, selected_count, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (date) DO UPDATE SET reviewed_at = excluded.reviewed_at,
       selected_count = excluded.selected_count, updated_at = ${laterThanBefore('excluded.updated_at')},
       sync_state = CASE sync_state WHEN 'synced' THEN 'pending' ELSE sync_state END`,
    randomUUID(),
    date,
    now,
    row?.count ?? 0,
    now,
  );
}

export type LibraryStats = { count: number; days: number };

export async function libraryStats(db: SQLiteDatabase): Promise<LibraryStats> {
  const rows = await db.getAllAsync<{ taken_at: string; taken_tz_offset: number | null }>(
    'SELECT taken_at, taken_tz_offset FROM moments WHERE deleted_at IS NULL',
  );
  // 사진첩과 같은 기준(촬영지 날짜)으로 센다.
  const days = new Set(rows.map((r) => localDateKey(r.taken_at, r.taken_tz_offset)));
  return { count: rows.length, days: days.size };
}

/**
 * 사진첩 연결 상태를 고친다 (사진을 그리다 원본이 없거나 주소가 없을 때). 이 기기 전용 값이라
 * updated_at·sync_state는 건드리지 않는다.
 */
export async function setMomentSource(
  db: SQLiteDatabase,
  id: string,
  source: { uri?: string | null; missing: boolean },
) {
  await db.runAsync(
    `UPDATE moments SET source_missing = ?${source.uri !== undefined ? ', source_uri = ?' : ''} WHERE id = ?`,
    source.uri !== undefined ? [source.missing ? 1 : 0, source.uri, id] : [source.missing ? 1 : 0, id],
  );
  // 목록의 사진마다 한꺼번에 불릴 수 있어(이전 버전 기록, 사진을 많이 지운 뒤) 알림을 한 번으로 모은다.
  clearTimeout(sourceChangeTimer);
  sourceChangeTimer = setTimeout(notifyChange, SOURCE_CHANGE_DELAY_MS);
}

const SOURCE_CHANGE_DELAY_MS = 300;
let sourceChangeTimer: ReturnType<typeof setTimeout> | undefined;
