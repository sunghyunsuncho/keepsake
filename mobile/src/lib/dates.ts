// 날짜 키는 기기 현지 시간 기준 "YYYY-MM-DD". 같은 날 사진을 묶는 단위다.

let dateLanguage: 'ko' | 'en' | 'ja' = 'ko';
const DATE_LOCALES = { ko: 'ko-KR', en: 'en-US', ja: 'ja-JP' } as const;

export function setDateLanguage(language: 'ko' | 'en' | 'ja') {
  dateLanguage = language;
}

// Intl.DateTimeFormat은 만드는 데 비용이 커서, 앨범 격자처럼 칸마다 날짜를 만드는 화면을 위해 언어·형식별로 한 번만 만든다.
// 포맷터는 만들 때의 기기 시간대를 기억하므로, 앱이 켜진 채 시간대가 바뀌어도 날짜가 밀리지 않게 UTC로 고정하고
// 보여 줄 날짜는 calendarDate()로 그 날의 UTC 0시를 만들어 넘긴다.
const FORMATS = {
  day: { month: 'long', day: 'numeric', weekday: 'short', timeZone: 'UTC' },
  dayWithYear: { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short', timeZone: 'UTC' },
  shortDate: { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'UTC' },
  month: { year: 'numeric', month: 'long', timeZone: 'UTC' },
} satisfies Record<string, Intl.DateTimeFormatOptions>;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(kind: keyof typeof FORMATS) {
  const key = `${dateLanguage}:${kind}`;
  let cached = formatters.get(key);
  if (!cached) {
    cached = new Intl.DateTimeFormat(DATE_LOCALES[dateLanguage], FORMATS[kind]);
    formatters.set(key, cached);
  }
  return cached;
}

/** 달력 날짜(연·월(0부터)·일)를 UTC 포맷터에 넘길 값으로. */
function calendarDate(year: number, month: number, day: number) {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  return date;
}

function pad(n: number) {
  return String(n).padStart(2, '0');
}

export function toDateKey(date: Date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * 촬영 시각의 '그 자리' 날짜·시각. offset(UTC 기준 분)이 있으면 촬영지 시간대로,
 * 없으면 기기 시간대로 계산한다. 파리에서 오후 3시에 찍은 사진은 한국에서 봐도 오후 3시다.
 */
function wallClock(iso: string, offset?: number | null) {
  const date = new Date(iso);
  if (offset === null || offset === undefined) {
    return {
      year: date.getFullYear(),
      month: date.getMonth(),
      day: date.getDate(),
      weekday: date.getDay(),
      hours: date.getHours(),
      minutes: date.getMinutes(),
    };
  }
  const shifted = new Date(date.getTime() + offset * 60 * 1000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
    hours: shifted.getUTCHours(),
    minutes: shifted.getUTCMinutes(),
  };
}

export function localDateKey(iso: string, offset?: number | null) {
  const { year, month, day } = wallClock(iso, offset);
  return `${year}-${pad(month + 1)}-${pad(day)}`;
}

export function todayKey() {
  return toDateKey(new Date());
}

export function parseDateKey(key: string) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function isDateKey(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function addDays(key: string, days: number) {
  const date = parseDateKey(key);
  date.setDate(date.getDate() + days);
  return toDateKey(date);
}

/** 그날 0시 ~ 다음날 0시 (현지 시간) */
export function dayRange(key: string) {
  const start = parseDateKey(key);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start, end };
}

export function formatDay(key: string) {
  const [year, month, day] = key.split('-').map(Number);
  return formatter(year !== new Date().getFullYear() ? 'dayWithYear' : 'day').format(calendarDate(year, month - 1, day));
}

/**
 * 촬영지 날짜가 이 기기 시간대의 날짜와 다르면 촬영지 시간대("GMT-8"), 같으면 null.
 * 날짜는 시간대 표시가 없으면 이 기기 시간대 기준이다 (사진 고르기·앨범 기간). 기록은 촬영지 날짜로 보여 주므로,
 * 같은 사진이 화면마다 다른 날짜로 보이는 경우에만 어느 시간대인지 적는다.
 */
function captureZoneLabel(iso: string, offset?: number | null) {
  if (offset === null || offset === undefined) return null;
  return localDateKey(iso, offset) === localDateKey(iso) ? null : formatOffset(offset);
}

/** zone: false는 바로 뒤에 시간대가 붙은 시각(formatTime)이 이어질 때 날짜에 같은 표시를 두 번 붙이지 않으려고 쓴다. */
export function formatFullDate(iso: string, offset?: number | null, { zone = true }: { zone?: boolean } = {}) {
  const { year, month, day } = wallClock(iso, offset);
  const date = formatter('dayWithYear').format(calendarDate(year, month, day));
  const label = zone ? captureZoneLabel(iso, offset) : null;
  return label ? `${date} (${label})` : date;
}

/** "15:00". 촬영지 시간대가 지금 기기와 다르면 "15:00 (GMT+1)"처럼 시간대를 붙인다. */
export function formatTime(iso: string, offset?: number | null) {
  const { hours, minutes } = wallClock(iso, offset);
  const time = `${pad(hours)}:${pad(minutes)}`;
  const deviceOffset = -new Date(iso).getTimezoneOffset();
  return offset === null || offset === undefined || offset === deviceOffset
    ? time
    : `${time} (${formatOffset(offset)})`;
}

export function formatOffset(offset: number) {
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  const minutes = abs % 60;
  return `GMT${sign}${Math.floor(abs / 60)}${minutes ? `:${pad(minutes)}` : ''}`;
}

/** 숫자만 쓴 짧은 날짜. "2026. 5. 2." / "5/2/2026" / "2026/5/2" */
export function formatShortDate(iso: string) {
  const { year, month, day } = wallClock(iso);
  return formatter('shortDate').format(calendarDate(year, month, day));
}

export function formatMonth(key: string) {
  const [year, month] = key.split('-').map(Number);
  return formatter('month').format(calendarDate(year, month - 1, 1));
}
