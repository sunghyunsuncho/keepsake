import { File, Paths } from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library/legacy';
import type { SQLiteDatabase } from 'expo-sqlite';

import { writeImageMetadata } from '@modules/photo-meta';

import type { components } from '@/api/schema';
import { PUBLIC_WEB_URL } from '@/constants/app-info';
import { albumMomentIds, deleteAlbum } from '@/db/albums';
import { notifyChange } from '@/db/changes';
import { inTransaction } from '@/db/moments';
import type { AppLanguage } from '@/db/settings';
import { CloudError, cloudApi, loadSession, unwrap } from '@/lib/cloud/session';
import { backUpMoments } from '@/lib/cloud/imports';
import { pushChanges } from '@/lib/cloud/sync';
import { MEDIA_PERMISSIONS } from '@/lib/photos';
import { ALREADY_SAVING, whileAwake } from '@/lib/keep-awake';
import { cacheDir, cacheGeneration } from '@/lib/storage';

// 공유 앨범 (docs/PLAN.md §0 '공유 앨범', docs/PRICING.md). 가족·친구·파트너가 함께 사진을 담는 안전 앨범이다.
// 여러 사람이 동시에 고치므로 서버가 기준이고, 화면은 서버에서 바로 읽는다 (안전 사진첩처럼 인터넷이 필요하다).
// 항목은 올린 사람의 기록과 그 기록의 Cloud 파일을 가리킨다. 파일은 복사하지 않고, 용량만 서버가 나눠 센다:
// 앨범이 쓰는 파일은 앨범 용량(구성원이 각자 떼어 준 할당의 합)에서 센다.
// 동기화할 때마다 내 항목 목록을 shared_items에 받아 두고, 업로드·정리는 안전 앨범과 같은 규칙으로 한다.

export type SharedAlbumSummary = components['schemas']['SharedAlbumSummary'];
export type SharedAlbumDetail = components['schemas']['SharedAlbumDetail'];
export type SharedItem = components['schemas']['SharedItemOut'];
export type SharedMember = components['schemas']['MemberOut'];
export type Relation = SharedAlbumSummary['relation'];
type Quality = SharedAlbumSummary['photo_quality'];
export type SharedAlbumList = components['schemas']['SharedAlbumList'];
export type LeavePreview = components['schemas']['LeavePreview'];
export type SharedComment = components['schemas']['CommentOut'];

const GB = 1024 * 1024 * 1024;
/** 할당을 고르는 단계 (GB). 내 남은 용량을 넘는 것은 고를 수 없다. */
export const ALLOCATION_STEPS = [1, 5, 10, 20, 30, 50].map((gb) => gb * GB);

export const RELATIONS: Record<Relation, { label: string; icon: 'home-outline' | 'people-outline' | 'heart-outline' | 'albums-outline' }> = {
  family: { label: '가족', icon: 'home-outline' },
  friends: { label: '친구', icon: 'people-outline' },
  partner: { label: '파트너', icon: 'heart-outline' },
  other: { label: '함께', icon: 'albums-outline' },
};
export const RELATION_ORDER: Relation[] = ['family', 'friends', 'partner', 'other'];
export const DISPLAY_NAME_MAX = 20;
export const COMMENT_MAX = 500;
export const CAPTION_MAX = 300;

/**
 * 앱 밖으로 보내는 초대 메시지. 링크는 https라 카카오톡·문자에서도 눌린다.
 * 앱이 있으면 App Links·Universal Links가 참여 화면을 열고(app/+native-intent.tsx),
 * 없으면 웹 페이지가 코드와 참여 방법을 보여준다. 링크가 안 열려도 코드를 옮겨 적으면 된다.
 */
export function inviteMessage(language: AppLanguage, title: string, code: string) {
  const link = `${PUBLIC_WEB_URL}${language === 'ko' ? '' : `/${language}`}/join?code=${code}`;
  if (language === 'en') {
    return `You’re invited to the Keepsake shared album “${title}”.\nTap the link to join.\n${link}\n\nIf the link doesn’t open, go to Secure Library → Join with code in the app and enter the code.\nInvite code: ${code}`;
  }
  if (language === 'ja') {
    return `Keepsakeの共有アルバム「${title}」に招待します。\nリンクをタップすると参加できます。\n${link}\n\nリンクが開かない場合は、アプリのセキュアライブラリ →［コードで参加］からコードを入力してください。\n招待コード：${code}`;
  }
  return `Keepsake 공유 앨범 '${title}'에 초대해요.\n링크를 누르면 바로 참여할 수 있어요.\n${link}\n\n링크가 열리지 않으면 앱의 안전 사진첩 → [초대 코드로 참여]에서 코드를 입력해 주세요.\n초대 코드: ${code}`;
}

/** 서버의 내 항목 목록으로 shared_items를 바꾼다. pull 뒤, 필요 없는 파일을 지우기 전에 부른다. */
export async function refreshSharedItems(db: SQLiteDatabase) {
  const { items } = unwrap(await cloudApi.GET('/shared-albums/my-items'));
  await inTransaction(db, async () => {
    await db.runAsync('DELETE FROM shared_items');
    for (const item of items) {
      await db.runAsync(
        'INSERT OR REPLACE INTO shared_items (album_id, moment_id, photo_quality) VALUES (?, ?, ?)',
        item.album_id,
        item.moment_id,
        item.photo_quality,
      );
    }
  });
}

/**
 * 공유 앨범 목록. 서버가 기준이라 화면을 열 때마다 받되, 받는 동안 빈 칸 대신 보여 줄 수 있게
 * 마지막으로 받은 목록을 계정별 캐시 파일에 둔다 (cachedSharedAlbums).
 */
export async function listSharedAlbums() {
  // 받는 사이 다른 계정으로 바꿨으면 이 목록을 새 계정의 캐시로 남기지 않는다.
  const before = await loadSession();
  const albums = unwrap(await cloudApi.GET('/shared-albums')).albums;
  const after = await loadSession();
  if (before && after?.userId === before.userId) saveSharedAlbumsCache(before.userId, albums);
  return albums;
}

// <cache>/shared-list/{user_id}.json. 계정마다 따로 두어 다른 계정으로 로그인하면 이전 계정의 목록을 보여 주지 않는다.
// 화면을 그릴 때마다 파일을 읽지 않게 메모리에도 둔다 (파일이 없다는 것도). 캐시를 비우면(cacheGeneration) 다시 읽는다.
const SHARED_LIST_CACHE = 'shared-list';
let sharedListMemory: { userId: string; generation: number; albums: SharedAlbumSummary[] | undefined } | null = null;

function saveSharedAlbumsCache(userId: string, albums: SharedAlbumSummary[]) {
  sharedListMemory = { userId, generation: cacheGeneration(), albums };
  // write()는 비동기다 (SDK 58). 캐시라 쓰지 못해도 다음에 서버에서 받으면 된다.
  try {
    new File(cacheDir(SHARED_LIST_CACHE), `${userId}.json`).write(JSON.stringify(albums)).catch(() => {});
  } catch {
    // 디렉터리를 만들지 못한 경우 등
  }
}

/** 마지막으로 받은 이 계정의 공유 앨범 목록. 없거나 읽지 못하면 undefined. 화면을 그리는 중에 부르므로 동기로 읽는다. */
export function cachedSharedAlbums(userId: string): SharedAlbumSummary[] | undefined {
  const generation = cacheGeneration();
  if (sharedListMemory?.userId === userId && sharedListMemory.generation === generation) return sharedListMemory.albums;
  let albums: SharedAlbumSummary[] | undefined;
  try {
    // 읽기만 하므로 폴더를 만들지 않는다 (cacheDir는 만든다).
    const file = new File(Paths.cache, SHARED_LIST_CACHE, `${userId}.json`);
    if (file.exists) {
      const parsed: unknown = JSON.parse(file.textSync());
      if (Array.isArray(parsed)) albums = parsed as SharedAlbumSummary[];
    }
  } catch {
    albums = undefined;
  }
  sharedListMemory = { userId, generation, albums };
  return albums;
}

/** 목록과 함께 내 남은 용량·앨범 수 한도를 받는다 (만들기·참여 화면). */
export async function sharedAlbumOverview(): Promise<SharedAlbumList> {
  return unwrap(await cloudApi.GET('/shared-albums'));
}

export async function getSharedAlbum(albumId: string) {
  return unwrap(await cloudApi.GET('/shared-albums/{album_id}', { params: { path: { album_id: albumId } } }));
}

/** 앨범의 항목을 모두 받는다. 촬영 시각이 최근인 것부터. */
export async function listSharedItems(albumId: string) {
  const all: SharedItem[] = [];
  let cursor = 0;
  for (;;) {
    const page = unwrap(
      await cloudApi.GET('/shared-albums/{album_id}/items', {
        params: { path: { album_id: albumId }, query: { cursor } },
      }),
    );
    all.push(...page.items);
    cursor = page.cursor;
    if (!page.has_more) break;
  }
  return all.sort((a, b) => ((b.taken_at ?? b.added_at) < (a.taken_at ?? a.added_at) ? -1 : 1));
}

/** 내가 공유 앨범에 담은 사진 수 (나간 앨범에 남긴 것 포함). 계정을 지우면 모두 사라진다고 알린다. */
export async function mySharedItemCount() {
  return unwrap(await cloudApi.GET('/shared-albums/my-items')).items.length;
}

/** 이 앨범에 내가 담은 기록. 고르는 화면에서 이미 담은 사진을 표시한다. */
export async function mySharedMomentIds(db: SQLiteDatabase, albumId: string) {
  return new Set((await mySharedQualities(db, albumId)).keys());
}

/** 이 앨범에 내가 담은 기록과 그 사진의 화질 (사진마다 고른 화질, 없으면 앨범 화질). */
export async function mySharedQualities(db: SQLiteDatabase, albumId: string) {
  const rows = await db.getAllAsync<{ moment_id: string; photo_quality: Quality }>(
    'SELECT moment_id, photo_quality FROM shared_items WHERE album_id = ?',
    albumId,
  );
  return new Map(rows.map((row) => [row.moment_id, row.photo_quality]));
}

/** 이 기록을 담은 공유 앨범 수. 기록을 지울 때 공유 앨범에도 남아 있다고 알리고 함께 뺄지 묻는다. */
export async function sharedAlbumCount(db: SQLiteDatabase, momentId: string) {
  const row = await db.getFirstAsync<{ count: number }>(
    'SELECT COUNT(*) AS count FROM shared_items WHERE moment_id = ?',
    momentId,
  );
  return row?.count ?? 0;
}

/**
 * 내 기록을 모든 공유 앨범에서 뺀다 (기록을 지우며 공유 앨범에서도 빼기로 했을 때).
 * 서버에서 뺀 뒤에 기록을 지워야, 지운 기록의 파일을 앨범이 계속 쓰는 일이 없다. 인터넷이 필요하다.
 */
export async function removeFromSharedAlbums(db: SQLiteDatabase, momentIds: string[]) {
  unwrap(await cloudApi.POST('/shared-albums/my-items/remove', { body: { moment_ids: momentIds } }));
  await inTransaction(db, async () => {
    for (const momentId of momentIds) await db.runAsync('DELETE FROM shared_items WHERE moment_id = ?', momentId);
  });
  notifyChange();
}

export async function createSharedAlbum(body: components['schemas']['CreateSharedAlbumRequest']) {
  const album = unwrap(await cloudApi.POST('/shared-albums', { body }));
  notifyChange();
  return album;
}

export async function updateSharedAlbum(albumId: string, body: components['schemas']['UpdateSharedAlbumRequest']) {
  const album = unwrap(await cloudApi.PATCH('/shared-albums/{album_id}', { params: { path: { album_id: albumId } }, body }));
  notifyChange();
  return album;
}

export async function deleteSharedAlbum(albumId: string) {
  unwrap(await cloudApi.DELETE('/shared-albums/{album_id}', { params: { path: { album_id: albumId } } }));
  notifyChange();
}

/**
 * 내 기록을 공유 앨범에 담는다. chosen: 이번에 담는 사진에만 따로 고른 화질 (null이면 앨범 화질). 서버에 기록이 있어야 담기므로 먼저 보낸다.
 * 이미 안전 보관한 파일은 다시 올리지 않고, 없는 파일은 다음 동기화에서 앨범 화질로 올린다 (앨범 용량에서 센다).
 * 담은 수를 돌려준다.
 */
export async function addToSharedAlbum(
  db: SQLiteDatabase,
  albumId: string,
  momentIds: string[],
  quality: Quality,
  chosen: Quality | null = null,
) {
  // 이 계정에 백업하지 않던 이 기기 기록도 공유 앨범에 담으면 백업한다 (db/mirror.ts).
  await backUpMoments(db, momentIds);
  await pushChanges(db);
  let added = 0;
  for (let i = 0; i < momentIds.length; i += 500) {
    const batch = momentIds.slice(i, i + 500);
    added += unwrap(
      await cloudApi.POST('/shared-albums/{album_id}/items', {
        params: { path: { album_id: albumId } },
        body: { moment_ids: batch, photo_quality: chosen },
      }),
    ).added;
    // 다음 동기화가 내 항목 목록을 다시 받기 전에도 바로 올리기 시작하도록 미리 적어 둔다.
    await rememberSharedItems(db, albumId, batch, () => chosen ?? quality);
  }
  notifyChange();
  return added;
}

/**
 * 나만 보던 안전 앨범을 공유 앨범으로 바꾼다. 서버가 같은 요청에서 앨범을 만들고 사진을 모두 담는다
 * (할당이 그 사진들보다 작으면 아무것도 만들지 않는다). 파일은 다시 올리거나 옮기지 않는다: 같은 Cloud 파일을
 * 공유 앨범이 가리키고, 그 용량을 개인 사용량에서 앨범 용량으로 옮겨 센다.
 * 원래 안전 앨범을 지우기 전에 shared_items에 적어 두므로 정리가 파일을 지우지 않는다.
 * 사진마다 고른 화질(moments.cloud_quality)도 그 사진의 공유 앨범 화질로 옮긴다.
 */
export async function convertToSharedAlbum(
  db: SQLiteDatabase,
  albumId: string,
  body: Omit<components['schemas']['CreateSharedAlbumRequest'], 'moment_ids'>,
) {
  await pushChanges(db);
  const momentIds = [...(await albumMomentIds(db, albumId))];
  const rows = await db.getAllAsync<{ id: string; cloud_quality: Quality }>(
    `SELECT m.id, m.cloud_quality FROM album_moments am JOIN moments m ON m.id = am.moment_id
     WHERE am.album_id = ? AND am.deleted_at IS NULL AND m.cloud_quality IS NOT NULL`,
    albumId,
  );
  const chosen = Object.fromEntries(rows.map((row) => [row.id, row.cloud_quality]));
  const shared = await createSharedAlbum({ ...body, moment_ids: momentIds, photo_qualities: chosen });
  await rememberSharedItems(db, shared.id, momentIds, (id) => chosen[id] ?? shared.photo_quality);
  await deleteAlbum(db, albumId);
  return shared;
}

async function rememberSharedItems(
  db: SQLiteDatabase,
  albumId: string,
  momentIds: string[],
  qualityOf: (momentId: string) => Quality,
) {
  await inTransaction(db, async () => {
    for (const momentId of momentIds) {
      await db.runAsync(
        'INSERT OR REPLACE INTO shared_items (album_id, moment_id, photo_quality) VALUES (?, ?, ?)',
        albumId,
        momentId,
        qualityOf(momentId),
      );
    }
  });
}

/** 한 사람이 담은 사진을 모두 뺀다 (넘친 용량 정리, 관리자 또는 본인). */
export async function removeAuthorItems(albumId: string, authorId: string) {
  unwrap(
    await cloudApi.DELETE('/shared-albums/{album_id}/authors/{author_id}/items', {
      params: { path: { album_id: albumId, author_id: authorId } },
    }),
  );
  notifyChange();
}

/** 올린 사람이나 관리자만 뺄 수 있다 (서버가 확인한다). 내 기록과 파일 정리는 다음 동기화가 한다. */
export async function removeSharedItem(albumId: string, itemId: string) {
  unwrap(
    await cloudApi.DELETE('/shared-albums/{album_id}/items/{item_id}', {
      params: { path: { album_id: albumId, item_id: itemId } },
    }),
  );
  notifyChange();
}

/**
 * 사진마다 화질을 바꾼다 (null이면 앨범 화질로 되돌린다). 올린 사람이나 관리자만 바꿀 수 있다.
 * 올린 사람의 기기가 다음 동기화에서 내 항목 목록을 다시 받아 원본을 올리거나 정리한다.
 */
export async function setSharedItemsQuality(albumId: string, itemIds: string[], quality: Quality | null) {
  unwrap(
    await cloudApi.POST('/shared-albums/{album_id}/items/quality', {
      params: { path: { album_id: albumId } },
      body: { item_ids: itemIds, photo_quality: quality },
    }),
  );
  notifyChange();
}

/** 여러 장을 한 번에 뺀다. 하나라도 뺄 수 없는 사진이 섞이면 서버가 아무것도 빼지 않는다. */
export async function removeSharedItems(albumId: string, itemIds: string[]) {
  unwrap(
    await cloudApi.POST('/shared-albums/{album_id}/items/remove', {
      params: { path: { album_id: albumId } },
      body: { item_ids: itemIds },
    }),
  );
  notifyChange();
}

export async function createInvite(albumId: string) {
  const invite = unwrap(await cloudApi.POST('/shared-albums/{album_id}/invite', { params: { path: { album_id: albumId } } }));
  notifyChange();
  return invite;
}

export async function revokeInvite(albumId: string) {
  unwrap(await cloudApi.DELETE('/shared-albums/{album_id}/invite', { params: { path: { album_id: albumId } } }));
  notifyChange();
}

export async function previewInvite(code: string) {
  return unwrap(await cloudApi.GET('/shared-albums/invites/{code}', { params: { path: { code: normalizeCode(code) } } }));
}

export async function joinSharedAlbum(code: string, displayName: string, allocatedBytes: number) {
  const album = unwrap(
    await cloudApi.POST('/shared-albums/join', {
      body: { code: normalizeCode(code), display_name: displayName, allocated_bytes: allocatedBytes },
    }),
  );
  notifyChange();
  return album;
}

export function normalizeCode(code: string) {
  return code.replace(/[^0-9a-z]/gi, '').toUpperCase();
}

export async function updateMember(albumId: string, memberId: string, body: components['schemas']['UpdateMemberRequest']) {
  const album = unwrap(
    await cloudApi.PATCH('/shared-albums/{album_id}/members/{member_id}', {
      params: { path: { album_id: albumId, member_id: memberId } },
      body,
    }),
  );
  notifyChange();
  return album;
}

/** 나가거나(내 id) 내보낸다. photos: 그 사람이 담은 사진을 앨범에 남길지. 할당은 함께 빠진다. */
export async function removeMember(albumId: string, memberId: string, photos: 'keep' | 'remove') {
  unwrap(
    await cloudApi.DELETE('/shared-albums/{album_id}/members/{member_id}', {
      params: { path: { album_id: albumId, member_id: memberId }, query: { photos } },
    }),
  );
  notifyChange();
}

/** 구성원이 빠지면 용량이 얼마나 줄고 넘치는지. 사진을 남길지 고르기 전에 보여준다. */
export async function leavePreview(albumId: string, memberId: string) {
  return unwrap(
    await cloudApi.GET('/shared-albums/{album_id}/members/{member_id}/leave-preview', {
      params: { path: { album_id: albumId, member_id: memberId } },
    }),
  );
}

/** 소유자를 넘긴다 (받는 사람은 구독 중이고 공유 앨범을 더 가질 수 있어야 한다). */
export async function transferOwner(albumId: string, userId: string) {
  const album = unwrap(
    await cloudApi.POST('/shared-albums/{album_id}/owner', {
      params: { path: { album_id: albumId } },
      body: { user_id: userId },
    }),
  );
  notifyChange();
  return album;
}

export type ReportReason = components['schemas']['ReportRequest']['reason'];
export type BlockedUser = components['schemas']['BlockedUserOut'];

/** 사진(itemId)·댓글(commentId)이나 구성원(userId)을 신고한다. 운영자가 보고 사진·댓글을 빼거나 구성원을 내보낸다. */
export async function reportShared(
  albumId: string,
  target: { itemId: string } | { commentId: string } | { userId: string },
  reason: ReportReason,
) {
  const about =
    'itemId' in target
      ? { item_id: target.itemId }
      : 'commentId' in target
        ? { comment_id: target.commentId }
        : { user_id: target.userId };
  unwrap(
    await cloudApi.POST('/shared-albums/{album_id}/reports', {
      params: { path: { album_id: albumId } },
      body: { ...about, reason },
    }),
  );
}

/** 사진에 남긴 댓글. 오래된 것부터 오고, 내가 차단한 사람의 댓글은 서버가 뺀다. */
export async function listComments(albumId: string, itemId: string) {
  return unwrap(
    await cloudApi.GET('/shared-albums/{album_id}/items/{item_id}/comments', {
      params: { path: { album_id: albumId, item_id: itemId } },
    }),
  ).comments;
}

/** 구성원이면 누구나 남긴다. 목록의 댓글 수도 바뀌므로 알린다. */
export async function addComment(albumId: string, itemId: string, body: string) {
  const comment = unwrap(
    await cloudApi.POST('/shared-albums/{album_id}/items/{item_id}/comments', {
      params: { path: { album_id: albumId, item_id: itemId } },
      body: { body },
    }),
  );
  notifyChange();
  return comment;
}

/**
 * 구성원에게 보일 글을 쓴다 (null이나 빈 글이면 지운다). 담은 사람만 쓸 수 있다.
 * 개인 메모와 따로 둔다: 메모를 가져와 쓰더라도 그때의 글을 옮길 뿐, 나중에 메모를 고쳐도 바뀌지 않는다.
 */
export async function setSharedItemCaption(albumId: string, itemId: string, caption: string | null) {
  unwrap(
    await cloudApi.PATCH('/shared-albums/{album_id}/items/{item_id}', {
      params: { path: { album_id: albumId, item_id: itemId } },
      body: { caption },
    }),
  );
  notifyChange();
}

/** 내가 담은 사진의 개인 메모. 공유용 글을 쓸 때 가져올 수 있게 보여 준다. */
export async function myMemo(db: SQLiteDatabase, momentId: string | null | undefined) {
  if (!momentId) return '';
  const row = await db.getFirstAsync<{ memo: string }>(
    'SELECT memo FROM moments WHERE id = ? AND deleted_at IS NULL',
    momentId,
  );
  return row?.memo.trim() ?? '';
}

/** 쓴 사람이나 관리자만 지운다 (서버가 확인한다). */
export async function deleteComment(albumId: string, itemId: string, commentId: string) {
  unwrap(
    await cloudApi.DELETE('/shared-albums/{album_id}/items/{item_id}/comments/{comment_id}', {
      params: { path: { album_id: albumId, item_id: itemId, comment_id: commentId } },
    }),
  );
  notifyChange();
}

/** 이 앨범에서 만난 사람을 차단한다. 그 사람이 담은 사진은 모든 공유 앨범에서 나에게 보이지 않는다. */
export async function blockUser(albumId: string, userId: string) {
  unwrap(
    await cloudApi.POST('/shared-albums/{album_id}/blocks', {
      params: { path: { album_id: albumId } },
      body: { user_id: userId },
    }),
  );
  notifyChange();
}

export async function unblockUser(userId: string) {
  unwrap(await cloudApi.DELETE('/shared-albums/blocks/{user_id}', { params: { path: { user_id: userId } } }));
  notifyChange();
}

export async function listBlockedUsers() {
  return unwrap(await cloudApi.GET('/shared-albums/blocks')).users;
}

type SharedVariant = SharedItem['stored_variants'][number];

async function sharedItemDownload(albumId: string, itemId: string, variant: SharedVariant) {
  return unwrap(
    await cloudApi.GET('/shared-albums/{album_id}/items/{item_id}/photo', {
      params: { path: { album_id: albumId, item_id: itemId }, query: { variant } },
    }),
  );
}

/** 다른 구성원이 올린 사진의 서명 URL. 동영상은 이 주소로 바로 재생한다. */
export async function sharedItemUrl(albumId: string, itemId: string, variant: SharedVariant) {
  return (await sharedItemDownload(albumId, itemId, variant)).download_url;
}

/** 기기 사진첩에 저장할 수 있는 항목: 다른 구성원이 담았고, 아직 저장하지 않았고, 파일이 있다. 내 사진은 내 기록이다. */
export async function unsavedSharedItems(db: SQLiteDatabase, items: SharedItem[]) {
  const rows = await db.getAllAsync<{ item_id: string }>('SELECT item_id FROM shared_downloads');
  const saved = new Set(rows.map((row) => row.item_id));
  return items.filter((item) => !item.is_mine && !saved.has(item.id) && item.stored_variants.length > 0);
}

export class SharedSaveError extends Error {}

/** 기기 사진첩에 저장할 파일 이름: Keepsake_20250525_143012_ab12 (촬영 시각 + 같은 시각의 사진이 겹치지 않게 항목 id 앞 4자리). */
function savedFileName(item: SharedItem) {
  const taken = item.taken_at ? new Date(item.taken_at) : new Date(item.added_at);
  const pad = (value: number) => String(value).padStart(2, '0');
  const stamp = Number.isNaN(taken.getTime())
    ? 'shared'
    : `${taken.getFullYear()}${pad(taken.getMonth() + 1)}${pad(taken.getDate())}_${pad(taken.getHours())}${pad(taken.getMinutes())}${pad(taken.getSeconds())}`;
  return `Keepsake_${stamp}_${item.id.slice(0, 4)}`;
}

/**
 * 공유 앨범의 사진을 기기 사진첩에 저장한다 (앨범 정리 전에 챙기기, 함께 본 사진을 내 사진첩에 두기).
 * 원본 → 720p 동영상 → 표시용 순으로 있는 가장 좋은 파일을 받는다. 저장한 항목은 기억해 두고 다시 받지 않는다.
 * 기록(나의 순간들)으로 만들지는 않는다: 남길지는 고르기에서 사용자가 정한다.
 */
export function saveSharedItemsToLibrary(
  db: SQLiteDatabase,
  albumId: string,
  items: SharedItem[],
  onProgress: (done: number, total: number) => void,
) {
  // 앨범 메뉴와 저장 카드가 같은 항목을 동시에 받으면 임시 파일이 겹치고 사진첩에 두 번 저장된다.
  // 다른 곳에서 받고 있는 항목은 빼고, 모두 받는 중이면 끝난 뒤 다시 하도록 알린다.
  const mine = items.filter((item) => !savingItems.has(item.id));
  if (items.length > 0 && mine.length === 0) return Promise.reject(new SharedSaveError(ALREADY_SAVING));
  for (const item of mine) savingItems.add(item.id);
  // 여러 장을 받는 동안 화면이 꺼져 작업이 멈추지 않게 한다.
  return whileAwake(() => saveItems(db, albumId, mine, onProgress)).finally(() => {
    for (const item of mine) savingItems.delete(item.id);
  });
}

/** 지금 기기 사진첩에 저장하고 있는 공유 항목 */
const savingItems = new Set<string>();

async function saveItems(
  db: SQLiteDatabase,
  albumId: string,
  items: SharedItem[],
  onProgress: (done: number, total: number) => void,
) {
  const permission = await MediaLibrary.requestPermissionsAsync(false, MEDIA_PERMISSIONS);
  if (!permission.granted) throw new SharedSaveError('사진을 저장하려면 사진 접근을 허용해 주세요.');
  let failed = 0;
  for (const [index, item] of items.entries()) {
    onProgress(index, items.length);
    const variant = item.stored_variants.includes('original')
      ? 'original'
      : item.stored_variants.includes('compact')
        ? 'compact'
        : 'display';
    const dir = cacheDir('upload');
    try {
      const info = await sharedItemDownload(albumId, item.id, variant);
      const partial = new File(dir, `${item.id}.partial`);
      await File.downloadFileAsync(info.download_url, partial, { idempotent: true });
      if (partial.size !== info.size) {
        partial.delete();
        throw new Error('받은 사진 크기가 달라요');
      }
      // 사진첩이 형식을 확장자로 판단하므로 받은 형식의 확장자를 붙인다. 이름은 사진첩에서 알아보기 쉽게 촬영 시각으로 짓는다.
      const named = new File(dir, `${savedFileName(item)}.${info.extension}`);
      if (named.exists) named.delete();
      await partial.move(named);
      try {
        // 이전 앱 버전이 올린 표시용 JPEG도 내려받을 때는 기록에 둔 촬영 정보로 EXIF를 채운다.
        if (variant === 'display' && item.media_type === 'photo' && item.taken_at) {
          await writeImageMetadata(named.uri, {
            takenAt: item.taken_at,
            takenTzOffset: item.taken_tz_offset,
            lat: item.lat,
            lng: item.lng,
          }).catch(() => {});
        }
        const asset = await MediaLibrary.createAssetAsync(named.uri);
        await db.runAsync(
          'INSERT OR REPLACE INTO shared_downloads (item_id, asset_id, saved_at) VALUES (?, ?, ?)',
          item.id,
          asset.id,
          new Date().toISOString(),
        );
      } finally {
        if (named.exists) named.delete();
      }
    } catch (e) {
      if (e instanceof CloudError && (e.status === 401 || e.status === 403)) throw e;
      failed++;
    }
  }
  onProgress(items.length, items.length);
  notifyChange();
  return { total: items.length, failed };
}

const imageDownloads = new Map<string, Promise<string>>();

/** 이미 받아 둔 공유 앨범 사진 (없으면 null). 목록을 다시 그릴 때 빈 표지를 거치지 않고 바로 그리기 위해 동기로 확인한다. */
export function cachedSharedImageUri(itemId: string, variant: 'display' | 'thumb') {
  try {
    // 읽기만 하므로 폴더를 만들지 않는다 (cacheDir는 만든다).
    const file = new File(Paths.cache, `shared-${variant}`, `${itemId}.jpg`);
    return file.exists ? file.uri : null;
  } catch {
    return null;
  }
}

/** 공유 항목의 표시용 사진이나 썸네일을 캐시에 받아 둔다 (안전 사진첩의 cloudImageUri와 같다). */
export function sharedImageUri(albumId: string, itemId: string, variant: 'display' | 'thumb') {
  const key = `${variant}:${itemId}`;
  let download = imageDownloads.get(key);
  if (!download) {
    download = (async () => {
      const file = new File(cacheDir(`shared-${variant}`), `${itemId}.jpg`);
      if (!file.exists) {
        const partial = new File(file.parentDirectory, `${itemId}.jpg.partial`);
        await File.downloadFileAsync(await sharedItemUrl(albumId, itemId, variant), partial, { idempotent: true });
        await partial.move(file);
      }
      return file.uri;
    })().finally(() => imageDownloads.delete(key));
    imageDownloads.set(key, download);
  }
  return download;
}
