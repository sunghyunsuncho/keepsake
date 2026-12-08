import type { SQLiteDatabase } from 'expo-sqlite';

import { notifyChange } from '@/db/changes';
import { applyBackupChoice, mirrorDevice } from '@/db/mirror';
import { inTransaction, type Moment } from '@/db/moments';
import { getSettings, setSetting } from '@/db/settings';

// 이 기기의 기록을 로그인한 계정에 백업할지 정한다. 기록은 계정 공간에 이미 같은 id로 비춰져 있고(db/mirror.ts),
// 백업하기로 한 것만 서버로 보낸다. 계정마다 따로 정하므로 한 기기의 기록을 여러 계정에 백업할 수 있다.
// 무엇을 물어봤는지는 계정 공간(local_imports)에 둔다.

type Decision = 'uploaded' | 'skipped';

/**
 * 이 계정에 아직 백업하지 않은 이 기기 기록. skipped: 전에 빼 둔 기록도 함께 보여줄지.
 * 원본이 없는 기록은 고를 때 사진을 보여 줄 수 없어 뺀다.
 */
export async function listImportable(accountDb: SQLiteDatabase, options: { skipped: boolean }) {
  await mirrorDevice(accountDb);
  return accountDb.getAllAsync<Moment>(
    `SELECT * FROM moments
     WHERE on_device = 1 AND sync_state = 'device' AND deleted_at IS NULL
       AND source_asset_id IS NOT NULL AND source_missing = 0
       ${options.skipped ? '' : "AND id NOT IN (SELECT local_moment_id FROM local_imports WHERE decision = 'skipped')"}
     ORDER BY taken_at DESC`,
  );
}

/** 처음 로그인했을 때 물어볼지: 아직 이 계정에 백업할지 정하지 않았고, 백업할 이 기기 기록이 있다. */
export async function shouldAskBackup(accountDb: SQLiteDatabase) {
  await mirrorDevice(accountDb);
  if ((await getSettings(accountDb)).device_backup !== null) return false;
  return (await listImportable(accountDb, { skipped: false })).length > 0;
}

/**
 * 고른 기록을 이 계정에 백업하고, 나머지는 빼 둔다. 하나라도 백업하면 이 계정을 이 기기에 연결해
 * 앞으로 이 기기에서 남기는 기록도 자동으로 백업한다. 하나도 고르지 않으면 [나중에]로 기억한다.
 */
export async function importMoments(accountDb: SQLiteDatabase, selected: Moment[], skipped: Moment[]) {
  const now = new Date().toISOString();
  await inTransaction(accountDb, async () => {
    for (const moment of selected) await saveDecision(accountDb, moment.id, 'uploaded', now);
    for (const moment of skipped) await saveDecision(accountDb, moment.id, 'skipped', now);
  });
  const current = (await getSettings(accountDb)).device_backup;
  if (selected.length > 0) await setSetting(accountDb, 'device_backup', 'on');
  else if (current === null) await setSetting(accountDb, 'device_backup', 'off');
  await applyBackupChoice(accountDb);
  notifyChange();
}

/** 공유 앨범처럼 서버에 기록이 있어야 하는 곳에 담기 전에: 이 기록들을 이 계정에 백업한다. */
export async function backUpMoments(accountDb: SQLiteDatabase, momentIds: string[]) {
  if (momentIds.length === 0) return;
  const now = new Date().toISOString();
  await inTransaction(accountDb, async () => {
    for (const id of momentIds) {
      const row = await accountDb.getFirstAsync<{ sync_state: string }>(
        'SELECT sync_state FROM moments WHERE id = ?',
        id,
      );
      if (row?.sync_state === 'device') await saveDecision(accountDb, id, 'uploaded', now);
    }
  });
  await applyBackupChoice(accountDb);
}

function saveDecision(db: SQLiteDatabase, id: string, decision: Decision, now: string) {
  return db.runAsync(
    `INSERT INTO local_imports (local_moment_id, decision, decided_at) VALUES (?, ?, ?)
     ON CONFLICT (local_moment_id) DO UPDATE SET decision = excluded.decision, decided_at = excluded.decided_at`,
    id,
    decision,
    now,
  );
}
