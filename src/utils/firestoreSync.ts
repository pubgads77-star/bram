import {
  collection,
  doc,
  FieldValue,
  getCountFromServer,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  startAfter,
  where,
  writeBatch,
  type DocumentReference,
  type QueryConstraint,
  type QueryDocumentSnapshot,
  type WriteBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { AdminReservation, PaymentStatus, ReservationStatus } from '../data/adminMockData';

export type ReservationSyncErrorCode =
  | 'offline'
  | 'timeout'
  | 'conflict'
  | 'closed'
  | 'limit'
  | 'permission'
  | 'not_found'
  | 'unknown';

export class ReservationSyncError extends Error {
  code: ReservationSyncErrorCode;
  constructor(code: ReservationSyncErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'ReservationSyncError';
    this.code = code;
  }
}

export interface ReservationMutationResult {
  ok: boolean;
  errorCode?: ReservationSyncErrorCode;
  errorAr?: string;
  errorEn?: string;
  concurrentConflictAptNumbers?: number[];
}

const WRITE_COMMIT_TIMEOUT_MS = 15_000;

export function assertOnlineForWrite(): void {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new ReservationSyncError('offline', 'OFFLINE: no internet connection');
  }
}

export async function runWithWriteTimeout<T>(promise: Promise<T>, timeoutMs = WRITE_COMMIT_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new ReservationSyncError('timeout', 'TIMEOUT: firestore did not confirm in time'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function commitWithTimeout(batch: WriteBatch, timeoutMs = WRITE_COMMIT_TIMEOUT_MS): Promise<void> {
  return runWithWriteTimeout(batch.commit(), timeoutMs);
}

/** Map any thrown Firestore/network error into a clear Arabic/English result for staff UI. */
export function toReservationMutationError(
  error: unknown,
  action: 'status' | 'payment' | 'save' | 'delete'
): ReservationMutationResult {
  const actionAr =
    action === 'delete'
      ? 'حذف الحجز'
      : action === 'status'
        ? 'تغيير حالة الحجز'
        : action === 'payment'
          ? 'تغيير حالة الدفع'
          : 'حفظ الحجز';
  const actionEn =
    action === 'delete'
      ? 'delete booking'
      : action === 'status'
        ? 'update booking status'
        : action === 'payment'
          ? 'update payment status'
          : 'save booking';

  if (error instanceof BookingConflictError) {
    const listAr = error.aptNumbers.join('، ');
    const listEn = error.aptNumbers.join(', ');
    return {
      ok: false,
      errorCode: 'conflict',
      errorAr: `لم تُحفظ العملية: يوجد تعارض في التواريخ على الشقة (${listAr}). يرجى اختيار شقة أو تواريخ أخرى.`,
      errorEn: `Not saved: date conflict detected on apartment (${listEn}). Choose another unit or dates.`,
    };
  }

  if (error instanceof BookingClosedError) {
    const listAr = error.aptNumbers.join('، ');
    const listEn = error.aptNumbers.join(', ');
    const labelSuffix = error.ruleLabel ? ` (${error.ruleLabel})` : '';
    return {
      ok: false,
      errorCode: 'closed',
      errorAr: `لم تُحفظ العملية: الشقة (${listAr}) مغلقة خلال فترة الحجز${labelSuffix}. يرجى اختيار شقة أو تواريخ أخرى.`,
      errorEn: `Not saved: apartment (${listEn}) is closed during these dates${labelSuffix}. Choose another unit or dates.`,
    };
  }

  if (error instanceof BookingLockLimitError) {
    return {
      ok: false,
      errorCode: 'limit',
      errorAr: `لم تُحفظ العملية: عدد ليالي الحجز الإجمالي (${error.requestedCount}) يتجاوز الحد الذري الأقصى المسموح في معاملة واحدة (${error.maxAllowed}). يرجى تقسيم الحجز إلى أكثر من حجز.`,
      errorEn: `Not saved: total apartment-nights (${error.requestedCount}) exceeds the atomic transaction limit (${error.maxAllowed}). Please split into separate bookings.`,
    };
  }

  if (error instanceof ReservationSyncError) {
    if (error.code === 'offline') {
      return {
        ok: false,
        errorCode: 'offline',
        errorAr: `لم يتم ${actionAr}: لا يوجد اتصال بالإنترنت حالياً. أُعيدت الواجهة للحالة السابقة.`,
        errorEn: `Failed to ${actionEn}: no internet connection. Previous state restored.`,
      };
    }
    if (error.code === 'timeout') {
      return {
        ok: false,
        errorCode: 'timeout',
        errorAr: `لم يتم تأكيد ${actionAr} من قاعدة البيانات في الوقت المحدد. تحقّق من الاتصال وأعد المحاولة؛ أُعيدت الواجهة للحالة السابقة.`,
        errorEn: `Timed out waiting for Firestore to confirm ${actionEn}. Previous state restored—please check your connection and retry.`,
      };
    }
  }

  const rawMsg = error instanceof Error ? error.message : String(error ?? '');
  let innerMsg = rawMsg;
  try {
    const parsed = JSON.parse(rawMsg) as { error?: unknown };
    if (typeof parsed?.error === 'string') innerMsg = parsed.error;
  } catch {
    // Plain error message
  }
  const lower = innerMsg.toLowerCase();

  if (
    lower.includes('offline') ||
    lower.includes('unavailable') ||
    lower.includes('network') ||
    lower.includes('failed to fetch')
  ) {
    return {
      ok: false,
      errorCode: 'offline',
      errorAr: `لم يتم ${actionAr}: تعذّر الاتصال بـ Firestore. تحقّق من الإنترنت وأعد المحاولة؛ أُعيدت الواجهة للحالة السابقة.`,
      errorEn: `Failed to ${actionEn}: could not reach Firestore. Check your connection and retry; previous state restored.`,
    };
  }

  if (lower.includes('permission') || lower.includes('insufficient')) {
    return {
      ok: false,
      errorCode: 'permission',
      errorAr: `لم يتم ${actionAr}: رفضت قاعدة البيانات العملية (صلاحيات أو بيانات غير مطابقة للقواعد مثل رقم الهوية). أُعيدت الواجهة للحالة السابقة.`,
      errorEn: `Failed to ${actionEn}: rejected by Firestore rules (check permissions or required fields such as ID number). Previous state restored.`,
    };
  }

  if (lower.includes('not-found') || lower.includes('not found') || lower.includes('no document to update')) {
    return {
      ok: false,
      errorCode: 'not_found',
      errorAr: `لم يتم ${actionAr}: السجل غير موجود في قاعدة البيانات (الحجز أو سجل التوفر). أُعيدت الواجهة للحالة السابقة.`,
      errorEn: `Failed to ${actionEn}: record not found in Firestore (reservation or availability doc). Previous state restored.`,
    };
  }

  return {
    ok: false,
    errorCode: 'unknown',
    errorAr: `لم يتم ${actionAr}: تعذّر تأكيد الحفظ في Firestore. أُعيدت الواجهة للحالة السابقة، يرجى المحاولة مجدداً.`,
    errorEn: `Failed to ${actionEn}: Firestore did not confirm the change. Previous state restored—please try again.`,
  };
}

export type OfferRedemptionErrorCode =
  | 'OFFER_NOT_FOUND'
  | 'OFFER_INACTIVE'
  | 'OFFER_DISABLED_CHECKOUT'
  | 'OFFER_EXHAUSTED'
  | 'OFFER_NOT_STARTED'
  | 'OFFER_EXPIRED'
  | 'OFFER_MIN_NIGHTS'
  | 'OFFER_SCOPE_MISMATCH';

export class OfferRedemptionError extends Error {
  code: OfferRedemptionErrorCode;
  constructor(code: OfferRedemptionErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'OfferRedemptionError';
    this.code = code;
  }
}

export class BookingConflictError extends Error {
  aptNumbers: number[];
  blocks: AvailabilityBlockDoc[];
  constructor(aptNumbers: number[], blocks: AvailabilityBlockDoc[]) {
    super(`BOOKING_CONFLICT:${aptNumbers.join(',')}`);
    this.name = 'BookingConflictError';
    this.aptNumbers = aptNumbers;
    this.blocks = blocks;
  }
}

export class BookingClosedError extends Error {
  aptNumbers: number[];
  ruleLabel?: string;
  constructor(aptNumbers: number[], ruleLabel?: string) {
    super(`BOOKING_CLOSED:${aptNumbers.join(',')}`);
    this.name = 'BookingClosedError';
    this.aptNumbers = aptNumbers;
    this.ruleLabel = ruleLabel;
  }
}

export class BookingLockLimitError extends Error {
  requestedCount: number;
  maxAllowed: number;
  constructor(requestedCount: number, maxAllowed: number) {
    super(`BOOKING_LOCK_LIMIT:${requestedCount}>${maxAllowed}`);
    this.name = 'BookingLockLimitError';
    this.requestedCount = requestedCount;
    this.maxAllowed = maxAllowed;
  }
}

export interface CreateAtomicBookingResult {
  concurrentConflictAptNumbers: number[];
}

export const MAX_ATOMIC_LOCK_DOCS = 450;

export interface UnitNightLockEntry {
  lockId: string;
  aptNumber: number;
  date: string;
}

export interface UnitNightLockDiff {
  toCreate: UnitNightLockEntry[];
  toKeep: UnitNightLockEntry[];
  toDelete: UnitNightLockEntry[];
}

export interface LiveClosureRuleRecord {
  id: string;
  label?: string;
  scope: 'all' | 'category' | 'apartments';
  categoryId?: string;
  apartmentNumbers: number[];
  fromDate: string;
  toDate: string;
  enabled: boolean;
}

export function isBlockingReservationStatus(status: ReservationStatus | string): boolean {
  return status === 'pending' || status === 'confirmed' || status === 'checked_in';
}

const ISO_DATE_STRICT_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Enumerates every stayed night in half-open `[checkIn, checkOut)` using UTC arithmetic
 * so daylight-saving transitions never skip or duplicate a night.
 * Day 23 check-out is strictly EXCLUDED so day 23 check-in remains bookable.
 */
export function enumerateStayNights(checkIn: string, checkOut: string, maxNights = 365): string[] {
  const mStart = ISO_DATE_STRICT_RE.exec(checkIn);
  const mEnd = ISO_DATE_STRICT_RE.exec(checkOut);
  if (!mStart || !mEnd || checkOut <= checkIn) return [];

  const startMs = Date.UTC(Number(mStart[1]), Number(mStart[2]) - 1, Number(mStart[3]));
  const endMs = Date.UTC(Number(mEnd[1]), Number(mEnd[2]) - 1, Number(mEnd[3]));
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return [];

  const nights: string[] = [];
  const DAY_MS = 86_400_000;
  let cursorMs = startMs;
  while (cursorMs < endMs && nights.length <= maxNights) {
    const dt = new Date(cursorMs);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    nights.push(`${y}-${m}-${d}`);
    cursorMs += DAY_MS;
  }
  return nights;
}

export function buildUnitNightLockKey(aptNumber: number, dateIso: string): string {
  const cleanApt = Math.trunc(Number(aptNumber));
  if (!Number.isFinite(cleanApt) || cleanApt < 1 || cleanApt > 9999) {
    throw new Error(`INVALID_LOCK_APT:${aptNumber}`);
  }
  if (!ISO_DATE_STRICT_RE.test(dateIso)) {
    throw new Error(`INVALID_LOCK_DATE:${dateIso}`);
  }
  return `${cleanApt}_${dateIso}`;
}

export function buildBookingLockEntries(
  aptNumbers: number[],
  checkIn: string,
  checkOut: string
): UnitNightLockEntry[] {
  const nights = enumerateStayNights(checkIn, checkOut);
  if (nights.length === 0) return [];
  const cleanApts = Array.from(
    new Set(
      aptNumbers
        .map((n) => Math.trunc(Number(n)))
        .filter((n) => Number.isFinite(n) && n >= 1 && n <= 9999)
    )
  ).sort((a, b) => a - b);

  const entries: UnitNightLockEntry[] = [];
  for (const aptNumber of cleanApts) {
    for (const date of nights) {
      entries.push({
        lockId: buildUnitNightLockKey(aptNumber, date),
        aptNumber,
        date,
      });
    }
  }
  return entries;
}

export function diffBookingLockEntries(
  oldEntries: UnitNightLockEntry[],
  newEntries: UnitNightLockEntry[]
): UnitNightLockDiff {
  const oldMap = new Map<string, UnitNightLockEntry>();
  for (const e of oldEntries) oldMap.set(e.lockId, e);
  const newMap = new Map<string, UnitNightLockEntry>();
  for (const e of newEntries) newMap.set(e.lockId, e);

  const toCreate: UnitNightLockEntry[] = [];
  const toKeep: UnitNightLockEntry[] = [];
  const toDelete: UnitNightLockEntry[] = [];

  for (const e of newMap.values()) {
    if (oldMap.has(e.lockId)) {
      toKeep.push(e);
    } else {
      toCreate.push(e);
    }
  }
  for (const e of oldMap.values()) {
    if (!newMap.has(e.lockId)) {
      toDelete.push(e);
    }
  }
  return { toCreate, toKeep, toDelete };
}

export function doesClosureMatchApartmentRecord(
  rule: LiveClosureRuleRecord,
  aptNumber: number,
  aptCategory?: string
): boolean {
  if (rule.scope === 'all') return true;
  if (rule.scope === 'category') {
    return Boolean(rule.categoryId && aptCategory && rule.categoryId === aptCategory);
  }
  return rule.apartmentNumbers.includes(aptNumber);
}

/**
 * Pure conflict evaluator against `[checkIn, checkOut)` half-open stay nights.
 * A closure starting on `checkOut` does NOT block checkout morning (`fromDate < checkOut && toDate >= checkIn`).
 * Optionally restricts evaluation to `targetEntries` (e.g. only newly added unit-nights during an edit).
 */
export function findClosedApartmentsInRange(
  rules: LiveClosureRuleRecord[],
  aptNumbers: number[],
  checkIn: string,
  checkOut: string,
  aptCategoryByNumber: Record<number, string>,
  targetEntries?: UnitNightLockEntry[]
): { aptNumbers: number[]; ruleLabel?: string } {
  if (!checkIn || !checkOut || checkOut <= checkIn) return { aptNumbers: [] };
  const activeOverlapping = rules.filter(
    (r) => r.enabled && r.fromDate && r.toDate && r.fromDate < checkOut && r.toDate >= checkIn
  );
  if (activeOverlapping.length === 0) return { aptNumbers: [] };

  const closedSet = new Set<number>();
  let firstLabel: string | undefined;

  if (targetEntries) {
    for (const entry of targetEntries) {
      const cat = aptCategoryByNumber[entry.aptNumber];
      for (const rule of activeOverlapping) {
        if (entry.date >= rule.fromDate && entry.date <= rule.toDate) {
          if (doesClosureMatchApartmentRecord(rule, entry.aptNumber, cat)) {
            closedSet.add(entry.aptNumber);
            if (!firstLabel && rule.label) firstLabel = rule.label;
            break;
          }
        }
      }
    }
  } else {
    for (const num of aptNumbers) {
      const cat = aptCategoryByNumber[num];
      for (const rule of activeOverlapping) {
        if (doesClosureMatchApartmentRecord(rule, num, cat)) {
          closedSet.add(num);
          if (!firstLabel && rule.label) firstLabel = rule.label;
          break;
        }
      }
    }
  }

  return {
    aptNumbers: Array.from(closedSet).sort((a, b) => a - b),
    ruleLabel: firstLabel,
  };
}

function parseClosureDocRaw(id: string, raw: Record<string, unknown>): LiveClosureRuleRecord | null {
  if (typeof raw.fromDate !== 'string' || typeof raw.toDate !== 'string') return null;
  const scope =
    raw.scope === 'category' || raw.scope === 'apartments' ? raw.scope : 'all';
  const apartmentNumbers = Array.isArray(raw.apartmentNumbers)
    ? raw.apartmentNumbers
        .map((n) => Math.trunc(Number(n)))
        .filter((n) => Number.isFinite(n) && n >= 1 && n <= 9999)
    : [];
  return {
    id,
    label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : undefined,
    scope,
    categoryId: typeof raw.categoryId === 'string' && raw.categoryId ? raw.categoryId : undefined,
    apartmentNumbers,
    fromDate: raw.fromDate,
    toDate: raw.toDate,
    enabled: raw.enabled === true,
  };
}

/**
 * Fetches live `period_closures` directly from Firestore server and rejects if any requested
 * unit-night overlaps an enabled closure rule. Only queries `apartments` when a matching
 * closure uses `scope === 'category'`.
 */
export async function checkLiveClosuresForRange(
  aptNumbers: number[],
  checkIn: string,
  checkOut: string,
  options?: {
    aptCategoryByNumber?: Record<number, string>;
    targetEntries?: UnitNightLockEntry[];
  }
): Promise<void> {
  if (!checkIn || !checkOut || checkOut <= checkIn) return;
  if (options?.targetEntries && options.targetEntries.length === 0) return;

  const q = query(
    collection(db, 'period_closures'),
    where('toDate', '>=', checkIn),
    orderBy('toDate', 'asc')
  );
  const snap = await runWithWriteTimeout(getDocsFromServer(q));
  const rules = snap.docs
    .map((d) => parseClosureDocRaw(d.id, d.data() as Record<string, unknown>))
    .filter((r): r is LiveClosureRuleRecord => r !== null && r.enabled && r.fromDate < checkOut);

  if (rules.length === 0) return;

  let aptCategoryByNumber: Record<number, string> = options?.aptCategoryByNumber ?? {};
  const needsCategories =
    rules.some((r) => r.scope === 'category') &&
    aptNumbers.some((n) => !aptCategoryByNumber[n]);

  if (needsCategories) {
    const aptSnap = await runWithWriteTimeout(getDocsFromServer(collection(db, 'apartments')));
    const loaded: Record<number, string> = { ...aptCategoryByNumber };
    for (const d of aptSnap.docs) {
      const raw = d.data() as Record<string, unknown>;
      const num = Math.trunc(Number(raw.number));
      const cat = typeof raw.category === 'string' ? raw.category : '';
      if (Number.isFinite(num) && num >= 1 && cat) {
        loaded[num] = cat;
      }
    }
    aptCategoryByNumber = loaded;
  }

  const closed = findClosedApartmentsInRange(
    rules,
    aptNumbers,
    checkIn,
    checkOut,
    aptCategoryByNumber,
    options?.targetEntries
  );
  if (closed.aptNumbers.length > 0) {
    throw new BookingClosedError(closed.aptNumbers, closed.ruleLabel);
  }
}

export interface AtomicOfferRedemptionOptions {
  offerId: string;
  code?: string;
  title?: string;
  discountAmount: number;
  apartments: { id: string; category: string }[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  if (value instanceof FieldValue) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Strip undefined values recursively from plain objects/arrays while preserving Firestore FieldValue/Timestamp sentinels. */
export function stripUndefined<T>(input: T): T {
  if (Array.isArray(input)) {
    return input.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (isPlainObject(input)) {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      if (value !== undefined) {
        out[key] = stripUndefined(value);
      }
    }
    return out as T;
  }
  return input;
}

export function sanitizeFirestoreId(raw: string, fallback = 'item'): string {
  const clean = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 120);
  return clean || fallback;
}

export interface AvailabilityBlockDoc {
  ref: string;
  aptNumber: number;
  aptNumbers: number[];
  checkIn: string;
  checkOut: string;
  status: ReservationStatus;
}

export const RESERVATIONS_PAGE_SIZE = 200;
export const AVAILABILITY_PAGE_SIZE = 300;
const AVAILABILITY_MAX_PAGES = 50; // up to 15,000 docs
const RESERVATIONS_MAX_PAGES = 100; // up to 20,000 docs

export function getLocalTodayIso(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysIso(iso: string, days: number): string {
  const parts = iso.slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return iso;
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseAvailabilityDocRaw(
  id: string,
  raw: Record<string, unknown>
): AvailabilityBlockDoc | null {
  if (typeof raw.checkIn !== 'string' || typeof raw.checkOut !== 'string') return null;
  const status = typeof raw.status === 'string' ? raw.status : 'pending';
  const aptNums = Array.isArray(raw.aptNumbers)
    ? raw.aptNumbers.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 1)
    : [];
  const aptNumber = typeof raw.aptNumber === 'number' && Number.isFinite(raw.aptNumber)
    ? raw.aptNumber
    : aptNums[0] ?? 0;
  return {
    ref: typeof raw.ref === 'string' && raw.ref ? raw.ref : id,
    aptNumber,
    aptNumbers: aptNums.length > 0 ? aptNums : aptNumber > 0 ? [aptNumber] : [],
    checkIn: raw.checkIn,
    checkOut: raw.checkOut,
    status: status as ReservationStatus,
  };
}

export function parseAvailabilityDocs(
  docs: { id: string; data: () => Record<string, unknown> }[]
): AvailabilityBlockDoc[] {
  return docs
    .map((d) => parseAvailabilityDocRaw(d.id, d.data()))
    .filter(
      (b): b is AvailabilityBlockDoc =>
        b !== null && b.status !== 'cancelled' && b.status !== 'checked_out'
    );
}

export interface PagedFetchResult<T> {
  items: T[];
  lastCursor?: unknown;
  count: number;
}

export interface AvailabilityPageFetcher {
  (pageSize: number, cursor?: unknown): Promise<PagedFetchResult<AvailabilityBlockDoc>>;
}

/**
 * Pure cursor-paginated availability loader (zero limit(300) truncation).
 * Deduplicates by `ref` and filters out cancelled/checked_out blocks.
 */
export async function fetchAvailabilityBlocksWithExecutor(
  fetchPage: AvailabilityPageFetcher,
  options: { pageSize?: number; maxPages?: number } = {}
): Promise<{ blocks: AvailabilityBlockDoc[]; pagesFetched: number; truncated: boolean }> {
  const pageSize = Math.max(1, options.pageSize ?? AVAILABILITY_PAGE_SIZE);
  const maxPages = Math.max(1, options.maxPages ?? AVAILABILITY_MAX_PAGES);
  const byRef = new Map<string, AvailabilityBlockDoc>();
  let cursor: unknown = undefined;
  let pagesFetched = 0;
  let truncated = false;

  for (let page = 0; page < maxPages; page += 1) {
    const res = await fetchPage(pageSize, cursor);
    pagesFetched += 1;
    for (const block of res.items) {
      if (block.status === 'cancelled' || block.status === 'checked_out') {
        byRef.delete(block.ref);
        continue;
      }
      byRef.set(block.ref, block);
    }
    if (res.count < pageSize || !res.lastCursor) {
      break;
    }
    if (page === maxPages - 1) {
      truncated = true;
    }
    cursor = res.lastCursor;
  }

  const blocks = Array.from(byRef.values()).sort(
    (a, b) => a.checkOut.localeCompare(b.checkOut) || a.checkIn.localeCompare(b.checkIn) || a.ref.localeCompare(b.ref)
  );
  return { blocks, pagesFetched, truncated };
}

/**
 * Fetch ALL active/future availability blocks whose `checkOut > minCheckOutIso`
 * using chronological `orderBy('checkOut', 'asc')` + `startAfter` pagination.
 * When `strict` is true (pre-submit conflict check), network failures throw so callers
 * never silently proceed on stale cached state.
 */
export async function fetchLiveAvailabilityBlocks(
  options: { strict?: boolean; minCheckOutIso?: string; includeAll?: boolean } = {}
): Promise<AvailabilityBlockDoc[]> {
  const minCheckOutIso = options.includeAll ? undefined : options.minCheckOutIso ?? getLocalTodayIso();

  const runPaged = async (
    useServerOnly: boolean,
    pageSize: number,
    cursor?: unknown
  ): Promise<PagedFetchResult<AvailabilityBlockDoc>> => {
    const constraints: QueryConstraint[] = [
      ...(minCheckOutIso ? [where('checkOut', '>', minCheckOutIso)] : []),
      orderBy('checkOut', 'asc'),
      ...(cursor ? [startAfter(cursor as QueryDocumentSnapshot)] : []),
      limit(pageSize),
    ];
    const q = query(collection(db, 'availability'), ...constraints);
    const snap = useServerOnly ? await getDocsFromServer(q) : await getDocs(q);
    const items = snap.docs
      .map((d) => parseAvailabilityDocRaw(d.id, d.data() as Record<string, unknown>))
      .filter((b): b is AvailabilityBlockDoc => b !== null);
    return {
      items,
      lastCursor: snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : undefined,
      count: snap.docs.length,
    };
  };

  try {
    const res = await fetchAvailabilityBlocksWithExecutor(
      (pageSize, cursor) => runPaged(true, pageSize, cursor),
      { pageSize: AVAILABILITY_PAGE_SIZE }
    );
    return res.blocks;
  } catch (err) {
    if (options.strict) {
      throw err;
    }
    const res = await fetchAvailabilityBlocksWithExecutor(
      (pageSize, cursor) => runPaged(false, pageSize, cursor),
      { pageSize: AVAILABILITY_PAGE_SIZE }
    );
    return res.blocks;
  }
}

export interface AvailabilityAptMapEntry {
  ref: string;
  aptNumbers: number[];
}

/**
 * Pure cursor-paginated loader for ref -> aptNumbers mapping (includes historical docs
 * so legacy multi-apartment reservations never lose their apartment list).
 */
export async function fetchAvailabilityAptMapWithExecutor(
  fetchPage: (pageSize: number, cursor?: unknown) => Promise<PagedFetchResult<AvailabilityAptMapEntry>>,
  options: { pageSize?: number; maxPages?: number } = {}
): Promise<{ map: Record<string, number[]>; pagesFetched: number; truncated: boolean }> {
  const pageSize = Math.max(1, options.pageSize ?? AVAILABILITY_PAGE_SIZE);
  const maxPages = Math.max(1, options.maxPages ?? AVAILABILITY_MAX_PAGES);
  const map: Record<string, number[]> = {};
  let cursor: unknown = undefined;
  let pagesFetched = 0;
  let truncated = false;

  for (let page = 0; page < maxPages; page += 1) {
    const res = await fetchPage(pageSize, cursor);
    pagesFetched += 1;
    for (const entry of res.items) {
      if (entry.ref && entry.aptNumbers.length > 0) {
        map[entry.ref] = entry.aptNumbers;
      }
    }
    if (res.count < pageSize || !res.lastCursor) {
      break;
    }
    if (page === maxPages - 1) {
      truncated = true;
    }
    cursor = res.lastCursor;
  }

  return { map, pagesFetched, truncated };
}

/**
 * Fetch ALL availability ref -> aptNumbers mappings ordered by `checkOut desc`
 * using `startAfter` cursor pagination (no limit(200) truncation).
 */
export async function fetchAvailabilityAptMapPaginated(): Promise<Record<string, number[]>> {
  const res = await fetchAvailabilityAptMapWithExecutor(async (pageSize, cursor) => {
    const constraints: QueryConstraint[] = [
      orderBy('checkOut', 'desc'),
      ...(cursor ? [startAfter(cursor as QueryDocumentSnapshot)] : []),
      limit(pageSize),
    ];
    const q = query(collection(db, 'availability'), ...constraints);
    const snap = await runWithWriteTimeout(getDocsFromServer(q), 20_000);
    const items: AvailabilityAptMapEntry[] = snap.docs.map((d) => {
      const raw = d.data() as Record<string, unknown>;
      const refKey = typeof raw.ref === 'string' && raw.ref ? raw.ref : d.id;
      const aptNum = typeof raw.aptNumber === 'number' ? raw.aptNumber : 1;
      const aptNums = Array.isArray(raw.aptNumbers)
        ? raw.aptNumbers.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 1)
        : [];
      return {
        ref: refKey,
        aptNumbers: normalizeAptNumbers(aptNum, aptNums),
      };
    });
    return {
      items,
      lastCursor: snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : undefined,
      count: snap.docs.length,
    };
  });
  return res.map;
}

export function findConflictingAptNumbers(
  blocks: AvailabilityBlockDoc[],
  aptNumbers: number[],
  checkIn: string,
  checkOut: string,
  excludeRef?: string
): number[] {
  const conflicts = new Set<number>();
  for (const num of aptNumbers) {
    for (const block of blocks) {
      if (excludeRef && block.ref === excludeRef) continue;
      if (block.status === 'cancelled' || block.status === 'checked_out') continue;
      const matchesApt = block.aptNumber === num || block.aptNumbers.includes(num);
      if (matchesApt && checkIn < block.checkOut && checkOut > block.checkIn) {
        conflicts.add(num);
        break;
      }
    }
  }
  return Array.from(conflicts).sort((a, b) => a - b);
}

export function normalizeAptNumbers(
  primaryAptNumber: number,
  aptNumbers?: number[]
): number[] {
  const source =
    Array.isArray(aptNumbers) && aptNumbers.length > 0 ? aptNumbers : [primaryAptNumber];
  const unique = Array.from(
    new Set(
      source
        .map((n) => Math.trunc(Number(n)))
        .filter((n) => Number.isFinite(n) && n >= 1 && n <= 9999)
    )
  ).slice(0, 77);
  if (unique.length > 0) return unique;
  const fallback = Math.trunc(Number(primaryAptNumber));
  return Number.isFinite(fallback) && fallback >= 1 && fallback <= 9999 ? [fallback] : [1];
}

function validateLiveOfferSnapshot(
  raw: Record<string, unknown>,
  checkIn: string,
  nights: number,
  apartments: { id: string; category: string }[]
): { used: number; code: string } {
  const active = raw.active === true;
  if (!active) throw new OfferRedemptionError('OFFER_INACTIVE');

  const applyInBooking = raw.applyInBooking === true;
  if (!applyInBooking) throw new OfferRedemptionError('OFFER_DISABLED_CHECKOUT');

  const used = Math.max(0, Math.round(Number(raw.used) || 0));
  const limit = Math.max(0, Math.round(Number(raw.limit) || 0));
  if (limit > 0 && used >= limit) throw new OfferRedemptionError('OFFER_EXHAUSTED');

  const validFrom = typeof raw.validFrom === 'string' ? raw.validFrom : '';
  const validTo = typeof raw.validTo === 'string' ? raw.validTo : '';
  if (validFrom && checkIn < validFrom) throw new OfferRedemptionError('OFFER_NOT_STARTED');
  if (validTo && checkIn > validTo) throw new OfferRedemptionError('OFFER_EXPIRED');

  const minNights = Math.max(1, Math.round(Number(raw.minNights) || 1));
  if (nights < minNights) throw new OfferRedemptionError('OFFER_MIN_NIGHTS');

  const scope = raw.scope === 'categories' || raw.scope === 'apartments' ? raw.scope : 'all';
  if (scope === 'categories') {
    const categories = Array.isArray(raw.categories)
      ? raw.categories.filter((c): c is string => typeof c === 'string')
      : [];
    if (categories.length === 0 || !apartments.some((apt) => categories.includes(apt.category))) {
      throw new OfferRedemptionError('OFFER_SCOPE_MISMATCH');
    }
  } else if (scope === 'apartments') {
    const apartmentIds = Array.isArray(raw.apartmentIds)
      ? raw.apartmentIds.filter((id): id is string => typeof id === 'string')
      : [];
    if (apartmentIds.length === 0 || !apartments.some((apt) => apartmentIds.includes(apt.id))) {
      throw new OfferRedemptionError('OFFER_SCOPE_MISMATCH');
    }
  }

  const code = typeof raw.code === 'string' ? raw.code.trim().toUpperCase().slice(0, 40) : '';
  return { used, code };
}

function sameNumberSet(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((n) => setA.has(n));
}

function assertAtomicLockBudget(count: number): void {
  if (count > MAX_ATOMIC_LOCK_DOCS) {
    throw new BookingLockLimitError(count, MAX_ATOMIC_LOCK_DOCS);
  }
}

export async function createAtomicBooking(
  reservation: AdminReservation,
  aptNumbers: number[],
  offerRedemption?: AtomicOfferRedemptionOptions
): Promise<CreateAtomicBookingResult> {
  const ref = sanitizeFirestoreId(reservation.ref);
  const resolvedApts = normalizeAptNumbers(
    reservation.aptNumber,
    aptNumbers.length > 0 ? aptNumbers : reservation.aptNumbers
  );
  const primaryApt = resolvedApts[0];
  const count = Math.max(1, Math.min(77, resolvedApts.length));
  const safeOfferId = offerRedemption?.offerId
    ? sanitizeFirestoreId(offerRedemption.offerId, '')
    : '';
  const safeDiscountAmount = Math.max(
    0,
    Math.min(50000000, Math.round(offerRedemption?.discountAmount ?? reservation.discountAmount ?? 0))
  );
  const isBlocking = isBlockingReservationStatus(reservation.status);
  const lockEntries = isBlocking
    ? buildBookingLockEntries(resolvedApts, reservation.checkIn, reservation.checkOut)
    : [];

  if (isBlocking && lockEntries.length === 0) {
    throw new ReservationSyncError('unknown', 'INVALID_STAY_RANGE');
  }
  assertAtomicLockBudget(lockEntries.length);

  const resPayload = stripUndefined({
    ref,
    guestAr: reservation.guestAr.slice(0, 160),
    guestEn: (reservation.guestEn || reservation.guestAr).slice(0, 160),
    idNumber: reservation.idNumber.slice(0, 40),
    phone: reservation.phone.slice(0, 40),
    aptNumber: primaryApt,
    aptNumbers: resolvedApts,
    apt: reservation.apt.slice(0, 240),
    aptEn: (reservation.aptEn || reservation.apt).slice(0, 240),
    apartmentsCount: count,
    guestCount: Math.max(1, Math.min(100, reservation.guestCount || 1)),
    checkIn: reservation.checkIn,
    checkOut: reservation.checkOut,
    nights: Math.max(1, Math.min(365, reservation.nights)),
    pricePerNight: Math.max(1, Math.round(reservation.pricePerNight)),
    total: Math.max(1, Math.round(reservation.total)),
    source: reservation.source.slice(0, 80),
    sourceEn: reservation.sourceEn.slice(0, 80),
    notes: reservation.notes ? reservation.notes.slice(0, 1000) : undefined,
    appliedOfferId: safeOfferId || undefined,
    appliedOfferCode: (offerRedemption?.code ?? reservation.appliedOfferCode ?? '')
      .trim()
      .toUpperCase()
      .slice(0, 40) || undefined,
    appliedOfferTitle: (offerRedemption?.title ?? reservation.appliedOfferTitle ?? '')
      .trim()
      .slice(0, 160) || undefined,
    discountAmount: safeOfferId ? safeDiscountAmount : undefined,
    status: reservation.status,
    payment: reservation.payment,
    createdAt: reservation.createdAt.slice(0, 64),
    serverCreatedAt: serverTimestamp(),
  });

  const availPayload = {
    ref,
    aptNumber: primaryApt,
    aptNumbers: resolvedApts,
    checkIn: reservation.checkIn,
    checkOut: reservation.checkOut,
    status: reservation.status,
    createdAt: serverTimestamp(),
  };

  // Reject immediately when offline so Firestore does not buffer unconfirmed writes.
  assertOnlineForWrite();

  // Pre-flight fresh server checks catch BOTH period closures AND legacy reservations
  // that predate the `unit_nights` lock collection.
  if (isBlocking) {
    const [freshBlocks] = await Promise.all([
      runWithWriteTimeout(
        fetchLiveAvailabilityBlocks({ strict: true, minCheckOutIso: reservation.checkIn })
      ),
      checkLiveClosuresForRange(resolvedApts, reservation.checkIn, reservation.checkOut),
    ]);
    const conflictingApts = findConflictingAptNumbers(
      freshBlocks,
      resolvedApts,
      reservation.checkIn,
      reservation.checkOut,
      ref
    );
    if (conflictingApts.length > 0) {
      throw new BookingConflictError(conflictingApts, freshBlocks);
    }
  }

  try {
    await runWithWriteTimeout(
      runTransaction(db, async (tx) => {
        // 1. Atomic reads BEFORE any writes: lock docs prevent concurrent double booking.
        const lockConflicts = new Set<number>();
        if (isBlocking) {
          let lockSnaps;
          try {
            lockSnaps = await Promise.all(
              lockEntries.map((entry) => tx.get(doc(db, 'unit_nights', entry.lockId)))
            );
          } catch (lockErr) {
            const msg = lockErr instanceof Error ? lockErr.message : String(lockErr ?? '');
            if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('insufficient')) {
              handleFirestoreError(
                new Error(
                  `${msg} (Publish updated /firestore.rules with /unit_nights/{lockId} to Firebase project.)`
                ),
                OperationType.GET,
                `unit_nights/${lockEntries[0]?.lockId ?? 'lock'}`
              );
            }
            throw lockErr;
          }
          for (let i = 0; i < lockSnaps.length; i += 1) {
            const snap = lockSnaps[i];
            if (snap.exists()) {
              const ownerRef = (snap.data() as Record<string, unknown>).ref;
              if (ownerRef !== ref) {
                lockConflicts.add(lockEntries[i].aptNumber);
              }
            }
          }
          if (lockConflicts.size > 0) {
            throw new BookingConflictError(
              Array.from(lockConflicts).sort((a, b) => a - b),
              []
            );
          }
        }

        // 2. Optional atomic offer redemption validation inside the same transaction.
        let offerRef: DocumentReference | null = null;
        let nextOfferUsed = 0;
        let liveOfferCode = '';
        if (safeOfferId && offerRedemption) {
          offerRef = doc(db, 'offers', safeOfferId);
          const offerSnap = await tx.get(offerRef);
          if (!offerSnap.exists()) {
            throw new OfferRedemptionError('OFFER_NOT_FOUND');
          }
          const validated = validateLiveOfferSnapshot(
            offerSnap.data() as Record<string, unknown>,
            reservation.checkIn,
            Math.max(1, Math.min(365, reservation.nights)),
            offerRedemption.apartments
          );
          nextOfferUsed = validated.used + 1;
          liveOfferCode = validated.code;
        }

        // 3. Atomic writes: reservation, availability, every unit_night lock, and optional offer redemption.
        const finalResPayload =
          offerRef && safeOfferId
            ? stripUndefined({
                ...resPayload,
                appliedOfferId: safeOfferId,
                appliedOfferCode: liveOfferCode || undefined,
                discountAmount: safeDiscountAmount,
              })
            : resPayload;

        tx.set(doc(db, 'reservations', ref), finalResPayload);
        tx.set(doc(db, 'availability', ref), availPayload);

        for (const entry of lockEntries) {
          tx.set(doc(db, 'unit_nights', entry.lockId), {
            ref,
            aptNumber: entry.aptNumber,
            date: entry.date,
            createdAt: serverTimestamp(),
          });
        }

        if (offerRef && safeOfferId) {
          tx.set(doc(db, 'offer_redemptions', ref), {
            ref,
            offerId: safeOfferId,
            code: liveOfferCode,
            discountAmount: safeDiscountAmount,
            checkIn: reservation.checkIn,
            status: reservation.status,
            createdAt: serverTimestamp(),
          });
          tx.update(offerRef, {
            used: nextOfferUsed,
            lastRedemptionRef: ref,
            updatedAt: serverTimestamp(),
          });
        }
      })
    );
    return { concurrentConflictAptNumbers: [] };
  } catch (error) {
    if (error instanceof BookingConflictError) {
      let latestBlocks = error.blocks;
      if (latestBlocks.length === 0) {
        try {
          latestBlocks = await fetchLiveAvailabilityBlocks({
            strict: false,
            minCheckOutIso: reservation.checkIn,
          });
        } catch {
          latestBlocks = [];
        }
      }
      throw new BookingConflictError(error.aptNumbers, latestBlocks);
    }
    if (
      error instanceof OfferRedemptionError ||
      error instanceof BookingClosedError ||
      error instanceof BookingLockLimitError ||
      error instanceof ReservationSyncError
    ) {
      throw error;
    }
    if (error instanceof Error && error.message.startsWith('{"error":')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.CREATE, `reservations/${ref}`);
  }
}

export async function updateReservationAdmin(
  reservation: AdminReservation,
  aptNumbers?: number[]
): Promise<void> {
  const ref = sanitizeFirestoreId(reservation.ref);
  const resolvedApts = normalizeAptNumbers(
    reservation.aptNumber,
    aptNumbers && aptNumbers.length > 0 ? aptNumbers : reservation.aptNumbers
  );
  const primaryApt = resolvedApts[0];
  const count = Math.max(1, Math.min(77, resolvedApts.length));
  const nextIsBlocking = isBlockingReservationStatus(reservation.status);

  assertOnlineForWrite();

  const resPayload = stripUndefined({
    guestAr: reservation.guestAr.slice(0, 160),
    guestEn: (reservation.guestEn || reservation.guestAr).slice(0, 160),
    idNumber: reservation.idNumber.slice(0, 40),
    phone: reservation.phone.slice(0, 40),
    aptNumber: primaryApt,
    aptNumbers: resolvedApts,
    apt: reservation.apt.slice(0, 240),
    aptEn: (reservation.aptEn || reservation.apt).slice(0, 240),
    apartmentsCount: count,
    guestCount: Math.max(1, Math.min(100, reservation.guestCount || 1)),
    checkIn: reservation.checkIn,
    checkOut: reservation.checkOut,
    nights: Math.max(1, Math.min(365, reservation.nights)),
    pricePerNight: Math.max(1, Math.round(reservation.pricePerNight)),
    total: Math.max(1, Math.round(reservation.total)),
    source: reservation.source.slice(0, 80),
    sourceEn: reservation.sourceEn.slice(0, 80),
    notes: reservation.notes ? reservation.notes.slice(0, 1000) : '',
    status: reservation.status,
    payment: reservation.payment,
    appliedOfferId: reservation.appliedOfferId
      ? sanitizeFirestoreId(reservation.appliedOfferId)
      : undefined,
    appliedOfferCode: reservation.appliedOfferCode
      ? reservation.appliedOfferCode.trim().toUpperCase().slice(0, 40)
      : undefined,
    appliedOfferTitle: reservation.appliedOfferTitle
      ? reservation.appliedOfferTitle.trim().slice(0, 160)
      : undefined,
    discountAmount:
      typeof reservation.discountAmount === 'number'
        ? Math.max(0, Math.min(50000000, Math.round(reservation.discountAmount)))
        : undefined,
  });

  const availPayload = {
    aptNumber: primaryApt,
    aptNumbers: resolvedApts,
    checkIn: reservation.checkIn,
    checkOut: reservation.checkOut,
    status: reservation.status,
  };

  try {
    const resRef = doc(db, 'reservations', ref);
    const availRef = doc(db, 'availability', ref);
    const redemptionRef = doc(db, 'offer_redemptions', ref);

    const newEntries = nextIsBlocking
      ? buildBookingLockEntries(resolvedApts, reservation.checkIn, reservation.checkOut)
      : [];
    if (nextIsBlocking && newEntries.length === 0) {
      throw new ReservationSyncError('unknown', 'INVALID_STAY_RANGE');
    }
    assertAtomicLockBudget(newEntries.length);

    const MAX_ATTEMPTS = 3;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      // 1. Read authoritative current server reservation before running pre-flight checks.
      const preSnap = await runWithWriteTimeout(getDocFromServer(resRef));
      if (!preSnap.exists()) {
        throw new ReservationSyncError('not_found', `no document to update: reservations/${ref}`);
      }
      const preRaw = preSnap.data() as Record<string, unknown>;
      const preStatus = (typeof preRaw.status === 'string' ? preRaw.status : 'pending') as ReservationStatus;
      const preIsBlocking = isBlockingReservationStatus(preStatus);
      const preCheckIn = typeof preRaw.checkIn === 'string' ? preRaw.checkIn : '';
      const preCheckOut = typeof preRaw.checkOut === 'string' ? preRaw.checkOut : '';
      const prePrimaryApt = typeof preRaw.aptNumber === 'number' ? preRaw.aptNumber : 1;
      const preApts = normalizeAptNumbers(
        prePrimaryApt,
        Array.isArray(preRaw.aptNumbers) ? (preRaw.aptNumbers as number[]) : undefined
      );

      const oldEntries = preIsBlocking
        ? buildBookingLockEntries(preApts, preCheckIn, preCheckOut)
        : [];
      const diff = diffBookingLockEntries(oldEntries, newEntries);

      const bookingWindowChanged =
        preIsBlocking !== nextIsBlocking ||
        preCheckIn !== reservation.checkIn ||
        preCheckOut !== reservation.checkOut ||
        prePrimaryApt !== primaryApt ||
        !sameNumberSet(preApts, resolvedApts);

      const statusChanged = preStatus !== reservation.status;

      // 2. When becoming blocking or altering dates/apartments, enforce fresh server checks
      // against BOTH legacy availability blocks AND period closures for newly added nights.
      if (nextIsBlocking && bookingWindowChanged) {
        assertAtomicLockBudget(Math.max(newEntries.length, diff.toCreate.length + diff.toDelete.length));
        const [freshBlocks] = await Promise.all([
          runWithWriteTimeout(
            fetchLiveAvailabilityBlocks({ strict: true, minCheckOutIso: reservation.checkIn })
          ),
          diff.toCreate.length > 0
            ? checkLiveClosuresForRange(resolvedApts, reservation.checkIn, reservation.checkOut, {
                targetEntries: diff.toCreate,
              })
            : Promise.resolve(),
        ]);
        const conflictingApts = findConflictingAptNumbers(
          freshBlocks,
          resolvedApts,
          reservation.checkIn,
          reservation.checkOut,
          ref
        );
        if (conflictingApts.length > 0) {
          throw new BookingConflictError(conflictingApts, freshBlocks);
        }
      }

      // 3. Commit atomically inside a transaction that re-verifies the server snapshot and all locks.
      const retryNeeded = await runWithWriteTimeout(
        runTransaction(db, async (tx) => {
          const [txResSnap, txRedemptionSnap] = await Promise.all([
            tx.get(resRef),
            tx.get(redemptionRef),
          ]);
          if (!txResSnap.exists()) {
            throw new ReservationSyncError('not_found', `no document to update: reservations/${ref}`);
          }
          const txRaw = txResSnap.data() as Record<string, unknown>;
          const txStatus = (typeof txRaw.status === 'string' ? txRaw.status : 'pending') as ReservationStatus;
          const txCheckIn = typeof txRaw.checkIn === 'string' ? txRaw.checkIn : '';
          const txCheckOut = typeof txRaw.checkOut === 'string' ? txRaw.checkOut : '';
          const txPrimaryApt = typeof txRaw.aptNumber === 'number' ? txRaw.aptNumber : 1;
          const txApts = normalizeAptNumbers(
            txPrimaryApt,
            Array.isArray(txRaw.aptNumbers) ? (txRaw.aptNumbers as number[]) : undefined
          );

          // If another admin concurrently edited dates/apartments/status, retry pre-flight checks.
          if (
            txStatus !== preStatus ||
            txCheckIn !== preCheckIn ||
            txCheckOut !== preCheckOut ||
            txPrimaryApt !== prePrimaryApt ||
            !sameNumberSet(txApts, preApts)
          ) {
            return true;
          }

          const shouldTouchLocks = bookingWindowChanged || (nextIsBlocking && statusChanged);

          if (shouldTouchLocks) {
            // Guard total writes inside Firestore's 500-op transaction limit.
            assertAtomicLockBudget(newEntries.length + diff.toDelete.length);

            const [newLockSnaps, deleteLockSnaps] = await Promise.all([
              Promise.all(newEntries.map((e) => tx.get(doc(db, 'unit_nights', e.lockId)))),
              Promise.all(diff.toDelete.map((e) => tx.get(doc(db, 'unit_nights', e.lockId)))),
            ]);

            const conflictApts = new Set<number>();
            const locksToWrite: UnitNightLockEntry[] = [];

            for (let i = 0; i < newLockSnaps.length; i += 1) {
              const snap = newLockSnaps[i];
              if (snap.exists()) {
                const ownerRef = (snap.data() as Record<string, unknown>).ref;
                if (ownerRef !== ref) {
                  conflictApts.add(newEntries[i].aptNumber);
                }
              } else {
                // Acquires new locks AND backfills missing locks for legacy bookings.
                locksToWrite.push(newEntries[i]);
              }
            }

            if (conflictApts.size > 0) {
              throw new BookingConflictError(
                Array.from(conflictApts).sort((a, b) => a - b),
                []
              );
            }

            const locksToDelete: UnitNightLockEntry[] = [];
            for (let i = 0; i < deleteLockSnaps.length; i += 1) {
              const snap = deleteLockSnaps[i];
              if (snap.exists() && (snap.data() as Record<string, unknown>).ref === ref) {
                locksToDelete.push(diff.toDelete[i]);
              }
            }

            assertAtomicLockBudget(locksToWrite.length + locksToDelete.length);

            for (const entry of locksToDelete) {
              tx.delete(doc(db, 'unit_nights', entry.lockId));
            }
            for (const entry of locksToWrite) {
              tx.set(doc(db, 'unit_nights', entry.lockId), {
                ref,
                aptNumber: entry.aptNumber,
                date: entry.date,
                createdAt: serverTimestamp(),
              });
            }
          }

          tx.update(resRef, resPayload);
          tx.update(availRef, availPayload);

          if (
            txRedemptionSnap.exists() &&
            (txStatus !== reservation.status || txCheckIn !== reservation.checkIn)
          ) {
            tx.update(redemptionRef, {
              checkIn: reservation.checkIn,
              status: reservation.status,
            });
          }

          return false;
        })
      );

      if (!retryNeeded) return;
    }

    throw new ReservationSyncError('conflict', 'CONCURRENT_ADMIN_EDIT_RETRY_EXHAUSTED');
  } catch (error) {
    if (error instanceof BookingConflictError) {
      let latestBlocks = error.blocks;
      if (latestBlocks.length === 0) {
        try {
          latestBlocks = await fetchLiveAvailabilityBlocks({
            strict: false,
            minCheckOutIso: reservation.checkIn,
          });
        } catch {
          latestBlocks = [];
        }
      }
      throw new BookingConflictError(error.aptNumbers, latestBlocks);
    }
    if (
      error instanceof BookingClosedError ||
      error instanceof BookingLockLimitError ||
      error instanceof ReservationSyncError
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `reservations/${ref}`);
  }
}

export async function updateReservationStatusCloud(
  refId: string,
  status: ReservationStatus
): Promise<void> {
  assertOnlineForWrite();
  const ref = sanitizeFirestoreId(refId);
  const resRef = doc(db, 'reservations', ref);
  const availRef = doc(db, 'availability', ref);
  const redemptionRef = doc(db, 'offer_redemptions', ref);
  const nextIsBlocking = isBlockingReservationStatus(status);

  try {
    const MAX_ATTEMPTS = 3;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const preSnap = await runWithWriteTimeout(getDocFromServer(resRef));
      if (!preSnap.exists()) {
        throw new ReservationSyncError('not_found', `no document to update: reservations/${ref}`);
      }
      const preRaw = preSnap.data() as Record<string, unknown>;
      const preStatus = (typeof preRaw.status === 'string' ? preRaw.status : 'pending') as ReservationStatus;
      if (preStatus === status) return;

      const preIsBlocking = isBlockingReservationStatus(preStatus);
      const checkIn = typeof preRaw.checkIn === 'string' ? preRaw.checkIn : '';
      const checkOut = typeof preRaw.checkOut === 'string' ? preRaw.checkOut : '';
      const primaryApt = typeof preRaw.aptNumber === 'number' ? preRaw.aptNumber : 1;
      const aptNumbers = normalizeAptNumbers(
        primaryApt,
        Array.isArray(preRaw.aptNumbers) ? (preRaw.aptNumbers as number[]) : undefined
      );

      const lockEntries = buildBookingLockEntries(aptNumbers, checkIn, checkOut);
      if (nextIsBlocking) {
        if (lockEntries.length === 0) {
          throw new ReservationSyncError('unknown', 'INVALID_STAY_RANGE');
        }
        assertAtomicLockBudget(lockEntries.length);

        // Reactivating cancelled/checked_out → blocking status MUST pass fresh closure & legacy conflict checks.
        if (!preIsBlocking) {
          const [freshBlocks] = await Promise.all([
            runWithWriteTimeout(
              fetchLiveAvailabilityBlocks({ strict: true, minCheckOutIso: checkIn })
            ),
            checkLiveClosuresForRange(aptNumbers, checkIn, checkOut),
          ]);
          const conflictingApts = findConflictingAptNumbers(
            freshBlocks,
            aptNumbers,
            checkIn,
            checkOut,
            ref
          );
          if (conflictingApts.length > 0) {
            throw new BookingConflictError(conflictingApts, freshBlocks);
          }
        }
      }

      const txResult = await runWithWriteTimeout(
        runTransaction(db, async (tx) => {
          const [txResSnap, txRedemptionSnap] = await Promise.all([
            tx.get(resRef),
            tx.get(redemptionRef),
          ]);
          if (!txResSnap.exists()) {
            throw new ReservationSyncError('not_found', `no document to update: reservations/${ref}`);
          }
          const txRaw = txResSnap.data() as Record<string, unknown>;
          const txStatus = (typeof txRaw.status === 'string' ? txRaw.status : 'pending') as ReservationStatus;
          const txCheckIn = typeof txRaw.checkIn === 'string' ? txRaw.checkIn : '';
          const txCheckOut = typeof txRaw.checkOut === 'string' ? txRaw.checkOut : '';
          const txPrimaryApt = typeof txRaw.aptNumber === 'number' ? txRaw.aptNumber : 1;
          const txApts = normalizeAptNumbers(
            txPrimaryApt,
            Array.isArray(txRaw.aptNumbers) ? (txRaw.aptNumbers as number[]) : undefined
          );

          if (txStatus === status) return { retry: false, deferredDeleteEntries: [] as UnitNightLockEntry[] };

          if (
            txStatus !== preStatus ||
            txCheckIn !== checkIn ||
            txCheckOut !== checkOut ||
            txPrimaryApt !== primaryApt ||
            !sameNumberSet(txApts, aptNumbers)
          ) {
            return { retry: true, deferredDeleteEntries: [] as UnitNightLockEntry[] };
          }

          let deferredDeleteEntries: UnitNightLockEntry[] = [];

          if (nextIsBlocking) {
            const lockSnaps = await Promise.all(
              lockEntries.map((e) => tx.get(doc(db, 'unit_nights', e.lockId)))
            );
            const conflictApts = new Set<number>();
            const locksToWrite: UnitNightLockEntry[] = [];

            for (let i = 0; i < lockSnaps.length; i += 1) {
              const snap = lockSnaps[i];
              if (snap.exists()) {
                if ((snap.data() as Record<string, unknown>).ref !== ref) {
                  conflictApts.add(lockEntries[i].aptNumber);
                }
              } else {
                locksToWrite.push(lockEntries[i]);
              }
            }

            if (conflictApts.size > 0) {
              throw new BookingConflictError(
                Array.from(conflictApts).sort((a, b) => a - b),
                []
              );
            }

            assertAtomicLockBudget(locksToWrite.length);
            for (const entry of locksToWrite) {
              tx.set(doc(db, 'unit_nights', entry.lockId), {
                ref,
                aptNumber: entry.aptNumber,
                date: entry.date,
                createdAt: serverTimestamp(),
              });
            }
          } else if (lockEntries.length <= MAX_ATOMIC_LOCK_DOCS) {
            const lockSnaps = await Promise.all(
              lockEntries.map((e) => tx.get(doc(db, 'unit_nights', e.lockId)))
            );
            for (let i = 0; i < lockSnaps.length; i += 1) {
              const snap = lockSnaps[i];
              if (snap.exists() && (snap.data() as Record<string, unknown>).ref === ref) {
                tx.delete(doc(db, 'unit_nights', lockEntries[i].lockId));
              }
            }
          } else {
            deferredDeleteEntries = lockEntries;
          }

          tx.update(resRef, { status });
          tx.update(availRef, { status });
          if (txRedemptionSnap.exists()) {
            tx.update(redemptionRef, { status });
          }

          return { retry: false, deferredDeleteEntries };
        })
      );

      if (!txResult.retry) {
        if (txResult.deferredDeleteEntries.length > 0) {
          await cleanupOwnedUnitNightLocksChunked(ref, txResult.deferredDeleteEntries);
        }
        return;
      }
    }

    throw new ReservationSyncError('conflict', 'CONCURRENT_STATUS_RETRY_EXHAUSTED');
  } catch (error) {
    if (error instanceof BookingConflictError) {
      throw error;
    }
    if (
      error instanceof BookingClosedError ||
      error instanceof BookingLockLimitError ||
      error instanceof ReservationSyncError
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `reservations/${ref}`);
  }
}

async function cleanupOwnedUnitNightLocksChunked(
  ref: string,
  entries: UnitNightLockEntry[]
): Promise<void> {
  const CHUNK_SIZE = 300;
  for (let i = 0; i < entries.length; i += CHUNK_SIZE) {
    const slice = entries.slice(i, i + CHUNK_SIZE);
    await runWithWriteTimeout(
      runTransaction(db, async (tx) => {
        const snaps = await Promise.all(
          slice.map((e) => tx.get(doc(db, 'unit_nights', e.lockId)))
        );
        for (let j = 0; j < snaps.length; j += 1) {
          const snap = snaps[j];
          if (snap.exists() && (snap.data() as Record<string, unknown>).ref === ref) {
            tx.delete(doc(db, 'unit_nights', slice[j].lockId));
          }
        }
      })
    );
  }
}

export async function updateReservationPaymentCloud(
  refId: string,
  payment: PaymentStatus
): Promise<void> {
  assertOnlineForWrite();
  const ref = sanitizeFirestoreId(refId);
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'reservations', ref), { payment });
    await commitWithTimeout(batch);
  } catch (error) {
    if (error instanceof ReservationSyncError) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `reservations/${ref}`);
  }
}

export async function deleteReservationCloud(refId: string): Promise<void> {
  assertOnlineForWrite();
  const ref = sanitizeFirestoreId(refId);
  const resRef = doc(db, 'reservations', ref);
  const availRef = doc(db, 'availability', ref);
  const redemptionRef = doc(db, 'offer_redemptions', ref);

  try {
    const deferredDeleteEntries = await runWithWriteTimeout(
      runTransaction(db, async (tx) => {
        const txResSnap = await tx.get(resRef);
        let entries: UnitNightLockEntry[] = [];
        if (txResSnap.exists()) {
          const raw = txResSnap.data() as Record<string, unknown>;
          const checkIn = typeof raw.checkIn === 'string' ? raw.checkIn : '';
          const checkOut = typeof raw.checkOut === 'string' ? raw.checkOut : '';
          const primaryApt = typeof raw.aptNumber === 'number' ? raw.aptNumber : 1;
          const aptNumbers = normalizeAptNumbers(
            primaryApt,
            Array.isArray(raw.aptNumbers) ? (raw.aptNumbers as number[]) : undefined
          );
          entries = buildBookingLockEntries(aptNumbers, checkIn, checkOut);
        }

        let overflow: UnitNightLockEntry[] = [];
        if (entries.length <= MAX_ATOMIC_LOCK_DOCS) {
          const snaps = await Promise.all(
            entries.map((e) => tx.get(doc(db, 'unit_nights', e.lockId)))
          );
          for (let i = 0; i < snaps.length; i += 1) {
            const snap = snaps[i];
            if (snap.exists() && (snap.data() as Record<string, unknown>).ref === ref) {
              tx.delete(doc(db, 'unit_nights', entries[i].lockId));
            }
          }
        } else {
          overflow = entries;
        }

        tx.delete(resRef);
        tx.delete(availRef);
        tx.delete(redemptionRef);
        return overflow;
      })
    );

    if (deferredDeleteEntries.length > 0) {
      await cleanupOwnedUnitNightLocksChunked(ref, deferredDeleteEntries);
    }
  } catch (error) {
    if (error instanceof ReservationSyncError) throw error;
    handleFirestoreError(error, OperationType.DELETE, `reservations/${ref}`);
  }
}

/** Commit an array of Firestore set operations safely within the 500-op batch limit. */
export async function commitChunkedSets(
  entries: { ref: DocumentReference; data: Record<string, unknown> }[]
): Promise<void> {
  const CHUNK_SIZE = 400;
  for (let i = 0; i < entries.length; i += CHUNK_SIZE) {
    const slice = entries.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const entry of slice) {
      batch.set(entry.ref, stripUndefined(entry.data));
    }
    await batch.commit();
  }
}

/* ======================= CALENDAR RANGE FETCHING (>200 SAFE) ======================= */

function extractTimestampMs(val: unknown): number | undefined {
  if (!val) return undefined;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'object') {
    const obj = val as { toMillis?: () => number; seconds?: number; nanoseconds?: number };
    if (typeof obj.toMillis === 'function') {
      const ms = obj.toMillis();
      return Number.isFinite(ms) ? ms : undefined;
    }
    if (typeof obj.seconds === 'number' && Number.isFinite(obj.seconds)) {
      const nanos = typeof obj.nanoseconds === 'number' && Number.isFinite(obj.nanoseconds)
        ? obj.nanoseconds
        : 0;
      return obj.seconds * 1000 + Math.floor(nanos / 1_000_000);
    }
  }
  return undefined;
}

export function sortReservationsNewestFirst(list: AdminReservation[]): AdminReservation[] {
  return [...list].sort((a, b) => {
    const ta = a.serverCreatedAtMs ?? 0;
    const tb = b.serverCreatedAtMs ?? 0;
    if (ta !== tb) return tb - ta;
    const ca = a.createdAt || '';
    const cb = b.createdAt || '';
    if (ca !== cb) return cb.localeCompare(ca);
    return b.ref.localeCompare(a.ref);
  });
}

/**
 * Pure merge helper combining the real-time newest page with paginated older pages
 * while guaranteeing live edits win and deleted refs are never resurrected.
 */
export function mergeReservationsSources(
  liveNewest: AdminReservation[],
  olderPaged: AdminReservation[],
  deletedRefs?: ReadonlySet<string>
): AdminReservation[] {
  const byRef = new Map<string, AdminReservation>();
  for (const r of olderPaged) {
    if (deletedRefs?.has(r.ref)) continue;
    byRef.set(r.ref, r);
  }
  for (const r of liveNewest) {
    if (deletedRefs?.has(r.ref)) continue;
    byRef.set(r.ref, r);
  }
  return sortReservationsNewestFirst(Array.from(byRef.values()));
}

export function parseReservationDoc(id: string, raw: Record<string, unknown>): AdminReservation {
  const primaryApt = typeof raw.aptNumber === 'number' ? raw.aptNumber : 1;
  const parsedAptNums = Array.isArray(raw.aptNumbers)
    ? raw.aptNumbers.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 1)
    : [];
  const mergedApts = normalizeAptNumbers(primaryApt, parsedAptNums);
  const serverCreatedAtMs = extractTimestampMs(raw.serverCreatedAt);
  return {
    ref: typeof raw.ref === 'string' && raw.ref ? raw.ref : id,
    guestAr: typeof raw.guestAr === 'string' ? raw.guestAr : '',
    guestEn: typeof raw.guestEn === 'string' ? raw.guestEn : '',
    idNumber: typeof raw.idNumber === 'string' ? raw.idNumber : '',
    phone: typeof raw.phone === 'string' ? raw.phone : '',
    aptNumber: mergedApts[0],
    aptNumbers: mergedApts,
    apt: typeof raw.apt === 'string' ? raw.apt : '',
    aptEn: typeof raw.aptEn === 'string' ? raw.aptEn : '',
    apartmentsCount: Math.max(
      mergedApts.length,
      typeof raw.apartmentsCount === 'number' ? raw.apartmentsCount : 1
    ),
    guestCount: typeof raw.guestCount === 'number' ? raw.guestCount : 1,
    checkIn: typeof raw.checkIn === 'string' ? raw.checkIn : '',
    checkOut: typeof raw.checkOut === 'string' ? raw.checkOut : '',
    nights: typeof raw.nights === 'number' ? raw.nights : 1,
    pricePerNight: typeof raw.pricePerNight === 'number' ? raw.pricePerNight : 1,
    total: typeof raw.total === 'number' ? raw.total : 1,
    source: typeof raw.source === 'string' ? raw.source : 'الموقع الرسمي',
    sourceEn: typeof raw.sourceEn === 'string' ? raw.sourceEn : 'Direct Website',
    notes: typeof raw.notes === 'string' && raw.notes ? raw.notes : undefined,
    status: (raw.status as ReservationStatus) || 'pending',
    payment: (raw.payment as PaymentStatus) || 'awaiting',
    appliedOfferId:
      typeof raw.appliedOfferId === 'string' && raw.appliedOfferId
        ? raw.appliedOfferId
        : undefined,
    appliedOfferCode:
      typeof raw.appliedOfferCode === 'string' && raw.appliedOfferCode
        ? raw.appliedOfferCode
        : undefined,
    appliedOfferTitle:
      typeof raw.appliedOfferTitle === 'string' && raw.appliedOfferTitle
        ? raw.appliedOfferTitle
        : undefined,
    discountAmount:
      typeof raw.discountAmount === 'number' && Number.isFinite(raw.discountAmount)
        ? raw.discountAmount
        : undefined,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    ...(serverCreatedAtMs !== undefined ? { serverCreatedAtMs } : {}),
  } satisfies AdminReservation;
}

/* ======================= PAGINATED RESERVATIONS (>200 SAFE) ======================= */

export async function fetchReservationsCount(): Promise<number> {
  const snap = await runWithWriteTimeout(
    getCountFromServer(collection(db, 'reservations')),
    15_000
  );
  return snap.data().count;
}

export interface ReservationsPageResponse {
  items: AdminReservation[];
  lastCursor?: unknown;
  hasMore: boolean;
}

export async function fetchReservationsPage(options: {
  pageSize?: number;
  cursor?: unknown;
} = {}): Promise<ReservationsPageResponse> {
  assertOnlineForWrite();
  const pageSize = Math.max(1, options.pageSize ?? RESERVATIONS_PAGE_SIZE);
  const constraints: QueryConstraint[] = [
    orderBy('serverCreatedAt', 'desc'),
    ...(options.cursor ? [startAfter(options.cursor as QueryDocumentSnapshot)] : []),
    limit(pageSize),
  ];
  const q = query(collection(db, 'reservations'), ...constraints);
  try {
    const snap = await runWithWriteTimeout(getDocsFromServer(q), 20_000);
    const items = snap.docs.map((d) =>
      parseReservationDoc(d.id, d.data() as Record<string, unknown>)
    );
    return {
      items,
      lastCursor: snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : undefined,
      hasMore: snap.docs.length >= pageSize,
    };
  } catch (error) {
    if (error instanceof ReservationSyncError) throw error;
    handleFirestoreError(error, OperationType.LIST, 'reservations');
  }
}

export async function fetchAllReservationsWithExecutor(
  fetchPage: (pageSize: number, cursor?: unknown) => Promise<PagedFetchResult<AdminReservation>>,
  options: {
    pageSize?: number;
    maxPages?: number;
    startCursor?: unknown;
    initialItems?: AdminReservation[];
    onProgress?: (loaded: AdminReservation[], pagesFetched: number) => void;
  } = {}
): Promise<{
  reservations: AdminReservation[];
  lastCursor?: unknown;
  pagesFetched: number;
  truncated: boolean;
}> {
  const pageSize = Math.max(1, options.pageSize ?? RESERVATIONS_PAGE_SIZE);
  const maxPages = Math.max(1, options.maxPages ?? RESERVATIONS_MAX_PAGES);
  const byRef = new Map<string, AdminReservation>();
  if (options.initialItems) {
    for (const item of options.initialItems) {
      byRef.set(item.ref, item);
    }
  }

  let cursor: unknown = options.startCursor;
  let pagesFetched = 0;
  let truncated = false;

  for (let page = 0; page < maxPages; page += 1) {
    const res = await fetchPage(pageSize, cursor);
    pagesFetched += 1;
    for (const item of res.items) {
      byRef.set(item.ref, item);
    }
    cursor = res.lastCursor;
    if (options.onProgress) {
      options.onProgress(sortReservationsNewestFirst(Array.from(byRef.values())), pagesFetched);
    }
    if (res.count < pageSize || !res.lastCursor) {
      break;
    }
    if (page === maxPages - 1) {
      truncated = true;
    }
  }

  return {
    reservations: sortReservationsNewestFirst(Array.from(byRef.values())),
    lastCursor: cursor,
    pagesFetched,
    truncated,
  };
}

export async function fetchAllReservationsPaginated(options: {
  pageSize?: number;
  startCursor?: unknown;
  initialItems?: AdminReservation[];
  onProgress?: (loaded: AdminReservation[], pagesFetched: number) => void;
} = {}): Promise<{
  reservations: AdminReservation[];
  lastCursor?: unknown;
  pagesFetched: number;
  truncated: boolean;
}> {
  assertOnlineForWrite();
  const pageSize = Math.max(1, options.pageSize ?? RESERVATIONS_PAGE_SIZE);
  try {
    return await fetchAllReservationsWithExecutor(
      async (ps, cursor) => {
        const res = await fetchReservationsPage({ pageSize: ps, cursor });
        return {
          items: res.items,
          lastCursor: res.lastCursor,
          count: res.items.length,
        };
      },
      {
        pageSize,
        startCursor: options.startCursor,
        initialItems: options.initialItems,
        onProgress: options.onProgress,
      }
    );
  } catch (error) {
    if (error instanceof ReservationSyncError) throw error;
    handleFirestoreError(error, OperationType.LIST, 'reservations');
  }
}

/**
 * Checks whether a reservation overlaps `[rangeStartIso, rangeEndExclusiveIso)`
 * (inclusive of checkout-morning half-cells landing on `rangeStartIso`).
 */
export function matchesCalendarRange(
  booking: Pick<AdminReservation, 'checkIn' | 'checkOut'>,
  rangeStartIso: string,
  rangeEndExclusiveIso: string
): boolean {
  if (!booking.checkIn || !booking.checkOut || booking.checkOut <= booking.checkIn) {
    return false;
  }
  return booking.checkOut >= rangeStartIso && booking.checkIn < rangeEndExclusiveIso;
}

export interface FetchReservationsRangeResult {
  reservations: AdminReservation[];
  usedFallbackIndex: boolean;
  pagesFetched: number;
}

export interface RangeQueryExecutor {
  fetchStartsInRange: (
    rangeStartIso: string,
    rangeEndExclusiveIso: string,
    pageSize: number,
    cursor?: unknown
  ) => Promise<{ items: AdminReservation[]; lastCursor?: unknown; count: number }>;
  fetchEndsInRange: (
    rangeStartIso: string,
    rangeEndExclusiveIso: string,
    pageSize: number,
    cursor?: unknown
  ) => Promise<{ items: AdminReservation[]; lastCursor?: unknown; count: number }>;
  fetchSpanningIndexed: (
    rangeStartIso: string,
    rangeEndExclusiveIso: string,
    pageSize: number,
    cursor?: unknown
  ) => Promise<{ items: AdminReservation[]; lastCursor?: unknown; count: number }>;
  fetchEndingAtOrAfter: (
    rangeEndExclusiveIso: string,
    pageSize: number,
    cursor?: unknown
  ) => Promise<{ items: AdminReservation[]; lastCursor?: unknown; count: number }>;
}

const CALENDAR_PAGE_SIZE = 200;
const CALENDAR_MAX_PAGES_PER_QUERY = 25; // up to 5,000 docs per query branch

function isMissingIndexError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '').toLowerCase()
      : '';
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err ?? '').toLowerCase();
  return (
    code === 'failed-precondition' ||
    msg.includes('failed-precondition') ||
    msg.includes('requires an index') ||
    msg.includes('create_composite')
  );
}

/**
 * Pure paginated coordinator combining:
 * 1) bookings starting in `[rangeStartIso, rangeEndExclusiveIso)`
 * 2) bookings checking out in `[rangeStartIso, rangeEndExclusiveIso)` (catches prior-month check-ins)
 * 3) full-month spanning bookings (`checkIn < rangeStartIso && checkOut >= rangeEndExclusiveIso`),
 *    using the composite index query first with automatic single-field fallback if index is missing.
 */
export async function fetchReservationsForRangeWithExecutor(
  rangeStartIso: string,
  rangeEndExclusiveIso: string,
  executor: RangeQueryExecutor,
  pageSize = CALENDAR_PAGE_SIZE
): Promise<FetchReservationsRangeResult> {
  const byRef = new Map<string, AdminReservation>();
  let pagesFetched = 0;
  let usedFallbackIndex = false;

  const drain = async (
    fetcher: (
      cursor?: unknown
    ) => Promise<{ items: AdminReservation[]; lastCursor?: unknown; count: number }>,
    filter?: (item: AdminReservation) => boolean
  ) => {
    let cursor: unknown = undefined;
    for (let page = 0; page < CALENDAR_MAX_PAGES_PER_QUERY; page += 1) {
      const res = await fetcher(cursor);
      pagesFetched += 1;
      for (const item of res.items) {
        if (!matchesCalendarRange(item, rangeStartIso, rangeEndExclusiveIso)) continue;
        if (filter && !filter(item)) continue;
        byRef.set(item.ref, item);
      }
      if (res.count < pageSize || !res.lastCursor) break;
      cursor = res.lastCursor;
    }
  };

  // Branches 1 & 2 rely strictly on built-in single-field indexes.
  await Promise.all([
    drain((cursor) =>
      executor.fetchStartsInRange(rangeStartIso, rangeEndExclusiveIso, pageSize, cursor)
    ),
    drain((cursor) =>
      executor.fetchEndsInRange(rangeStartIso, rangeEndExclusiveIso, pageSize, cursor)
    ),
  ]);

  // Branch 3 catches stays that started before the 1st and end on/after the 1st of next month.
  try {
    await drain((cursor) =>
      executor.fetchSpanningIndexed(rangeStartIso, rangeEndExclusiveIso, pageSize, cursor)
    );
  } catch (err) {
    if (!isMissingIndexError(err)) throw err;
    usedFallbackIndex = true;
    await drain(
      (cursor) => executor.fetchEndingAtOrAfter(rangeEndExclusiveIso, pageSize, cursor),
      (item) => item.checkIn < rangeStartIso
    );
  }

  const reservations = Array.from(byRef.values()).sort(
    (a, b) => a.checkIn.localeCompare(b.checkIn) || a.ref.localeCompare(b.ref)
  );
  return { reservations, usedFallbackIndex, pagesFetched };
}

/**
 * Fetch ALL Firestore reservations overlapping `[rangeStartIso, rangeEndExclusiveIso)`
 * without relying on the global `limit(200)` list.
 */
export async function fetchReservationsForRange(
  rangeStartIso: string,
  rangeEndExclusiveIso: string,
  options?: { availabilityAptMap?: Record<string, number[]> }
): Promise<FetchReservationsRangeResult> {
  assertOnlineForWrite();

  const runPaged = async (constraints: QueryConstraint[], cursor?: unknown) => {
    const base = [
      ...constraints,
      ...(cursor ? [startAfter(cursor as QueryDocumentSnapshot)] : []),
      limit(CALENDAR_PAGE_SIZE),
    ];
    const q = query(collection(db, 'reservations'), ...base);
    const snap = await runWithWriteTimeout(getDocsFromServer(q), 20_000);
    const items = snap.docs.map((d) => {
      const parsed = parseReservationDoc(d.id, d.data() as Record<string, unknown>);
      const availApts = options?.availabilityAptMap?.[parsed.ref];
      if (availApts && availApts.length > 0 && (!parsed.aptNumbers || parsed.aptNumbers.length <= 1)) {
        const merged = normalizeAptNumbers(parsed.aptNumber, availApts);
        return {
          ...parsed,
          aptNumber: merged[0],
          aptNumbers: merged,
          apartmentsCount: Math.max(merged.length, parsed.apartmentsCount || 1),
        };
      }
      return parsed;
    });
    return {
      items,
      lastCursor: snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : undefined,
      count: snap.docs.length,
    };
  };

  const executor: RangeQueryExecutor = {
    fetchStartsInRange: (start, end, _ps, cursor) =>
      runPaged(
        [
          where('checkIn', '>=', start),
          where('checkIn', '<', end),
          orderBy('checkIn', 'asc'),
        ],
        cursor
      ),
    fetchEndsInRange: (start, end, _ps, cursor) =>
      runPaged(
        [
          where('checkOut', '>=', start),
          where('checkOut', '<', end),
          orderBy('checkOut', 'asc'),
        ],
        cursor
      ),
    fetchSpanningIndexed: (start, end, _ps, cursor) =>
      runPaged(
        [
          where('checkOut', '>=', end),
          where('checkIn', '<', start),
          orderBy('checkOut', 'asc'),
          orderBy('checkIn', 'asc'),
        ],
        cursor
      ),
    fetchEndingAtOrAfter: (end, _ps, cursor) =>
      runPaged(
        [
          where('checkOut', '>=', end),
          orderBy('checkOut', 'asc'),
        ],
        cursor
      ),
  };

  try {
    return await fetchReservationsForRangeWithExecutor(
      rangeStartIso,
      rangeEndExclusiveIso,
      executor,
      CALENDAR_PAGE_SIZE
    );
  } catch (error) {
    if (error instanceof ReservationSyncError) throw error;
    handleFirestoreError(error, OperationType.LIST, 'reservations');
  }
}
