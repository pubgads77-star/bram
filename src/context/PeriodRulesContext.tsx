import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDocsFromServer,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  startAfter,
  updateDoc,
  where,
  type QueryConstraint,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { useFirebaseAuth } from './FirebaseAuthContext';
import {
  ReservationSyncError,
  assertOnlineForWrite,
  commitChunkedSets,
  runWithWriteTimeout,
  sanitizeFirestoreId,
  stripUndefined,
} from '../utils/firestoreSync';

export type RuleScopeType = 'all' | 'category' | 'apartments';

export type PeriodRuleFailureReason = 'cloud_error' | 'not_admin' | 'offline' | 'timeout';

export interface PeriodRuleActionResult<T = void> {
  ok: boolean;
  reason?: PeriodRuleFailureReason;
  errorAr?: string;
  errorEn?: string;
  data?: T;
}

export interface ApartmentClosureRule {
  id: string;
  label: string;
  scope: RuleScopeType;
  categoryId?: string;
  apartmentNumbers: number[];
  fromDate: string; // YYYY-MM-DD (inclusive)
  toDate: string; // YYYY-MM-DD (inclusive)
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PeriodPriceRule {
  id: string;
  label: string;
  scope: RuleScopeType;
  categoryId?: string;
  apartmentNumbers: number[];
  fromDate: string; // YYYY-MM-DD (inclusive)
  toDate: string; // YYYY-MM-DD (inclusive)
  nightlyRate: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

const STORAGE_KEY_CLOSURES = 'bram_period_closures_v1';
const STORAGE_KEY_PRICES = 'bram_period_prices_v1';

export const PERIOD_RULES_PAGE_SIZE = 200;
const PERIOD_RULES_MAX_PAGES = 25; // Up to 5,000 rules per collection
const PERIOD_RULES_TIMEOUT_MS = 20_000;

export function todayLocalIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysToIso(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y || 2026, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + days);
  const ny = dt.getFullYear();
  const nm = String(dt.getMonth() + 1).padStart(2, '0');
  const nd = String(dt.getDate()).padStart(2, '0');
  return `${ny}-${nm}-${nd}`;
}

export function inclusiveDaysBetween(fromIso: string, toIso: string): number {
  if (!fromIso || !toIso || toIso < fromIso) return 0;
  const start = new Date(`${fromIso}T00:00:00`).getTime();
  const end = new Date(`${toIso}T00:00:00`).getTime();
  return Math.max(1, Math.round((end - start) / 86_400_000) + 1);
}

export function doesRuleMatchApartment(
  rule: { scope: RuleScopeType; categoryId?: string; apartmentNumbers: number[] },
  aptNumber: number,
  aptCategory: string
): boolean {
  if (rule.scope === 'all') return true;
  if (rule.scope === 'category') {
    return Boolean(rule.categoryId && rule.categoryId === aptCategory);
  }
  return rule.apartmentNumbers.includes(aptNumber);
}

/**
 * Deterministic precedence rank:
 * Specific apartments (3) override category rules (2), which override all-apartments rules (1).
 */
export function getRuleScopeRank(scope: RuleScopeType): number {
  if (scope === 'apartments') return 3;
  if (scope === 'category') return 2;
  return 1;
}

/**
 * Sorts active period rules from highest priority to lowest priority:
 * 1) Scope specificity: apartments > category > all
 * 2) Shorter date range wins within the same scope (e.g. 3-day holiday over 90-day season)
 * 3) Most recently updated rule wins exact ties
 * 4) Deterministic ID fallback
 */
export function compareRulesByPriority(
  a: { id: string; scope: RuleScopeType; fromDate: string; toDate: string; updatedAt: string },
  b: { id: string; scope: RuleScopeType; fromDate: string; toDate: string; updatedAt: string }
): number {
  const rankDiff = getRuleScopeRank(b.scope) - getRuleScopeRank(a.scope);
  if (rankDiff !== 0) return rankDiff;
  const spanA = inclusiveDaysBetween(a.fromDate, a.toDate);
  const spanB = inclusiveDaysBetween(b.fromDate, b.toDate);
  if (spanA !== spanB) return spanA - spanB;
  const timeDiff = b.updatedAt.localeCompare(a.updatedAt);
  if (timeDiff !== 0) return timeDiff;
  return b.id.localeCompare(a.id);
}

function isValidIso(val: unknown): val is string {
  return typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val);
}

export function doesPeriodRuleOverlapRange(
  rule: { fromDate: string; toDate: string },
  rangeStartIso: string,
  rangeEndInclusiveIso: string
): boolean {
  if (!isValidIso(rule.fromDate) || !isValidIso(rule.toDate) || rule.toDate < rule.fromDate) {
    return false;
  }
  return rule.toDate >= rangeStartIso && rule.fromDate <= rangeEndInclusiveIso;
}

export function parseClosureRuleDoc(id: string, item: Record<string, unknown>): ApartmentClosureRule {
  const scope: RuleScopeType =
    item.scope === 'all' || item.scope === 'category' || item.scope === 'apartments'
      ? item.scope
      : 'apartments';
  const fromDate = isValidIso(item.fromDate) ? item.fromDate : todayLocalIso();
  const toDate = isValidIso(item.toDate) && item.toDate >= fromDate ? item.toDate : fromDate;
  const stamp = typeof item.updatedAt === 'string' ? item.updatedAt : new Date().toISOString();
  return {
    id: typeof item.id === 'string' && item.id ? item.id : id,
    label: typeof item.label === 'string' ? item.label : '',
    scope,
    categoryId: typeof item.categoryId === 'string' ? item.categoryId : undefined,
    apartmentNumbers: Array.isArray(item.apartmentNumbers)
      ? item.apartmentNumbers.filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
      : [],
    fromDate,
    toDate,
    enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : stamp,
    updatedAt: stamp,
  };
}

export function parsePriceRuleDoc(id: string, item: Record<string, unknown>): PeriodPriceRule {
  const scope: RuleScopeType =
    item.scope === 'all' || item.scope === 'category' || item.scope === 'apartments'
      ? item.scope
      : 'apartments';
  const fromDate = isValidIso(item.fromDate) ? item.fromDate : todayLocalIso();
  const toDate = isValidIso(item.toDate) && item.toDate >= fromDate ? item.toDate : fromDate;
  const stamp = typeof item.updatedAt === 'string' ? item.updatedAt : new Date().toISOString();
  return {
    id: typeof item.id === 'string' && item.id ? item.id : id,
    label: typeof item.label === 'string' ? item.label : '',
    scope,
    categoryId: typeof item.categoryId === 'string' ? item.categoryId : undefined,
    apartmentNumbers: Array.isArray(item.apartmentNumbers)
      ? item.apartmentNumbers.filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
      : [],
    fromDate,
    toDate,
    nightlyRate:
      typeof item.nightlyRate === 'number' && item.nightlyRate > 0
        ? Math.round(item.nightlyRate)
        : 100,
    enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : stamp,
    updatedAt: stamp,
  };
}

/**
 * Merges the authoritative live active/future slice (`toDate >= activeFloorIso`)
 * with cached/loaded historical rules (`toDate < activeFloorIso`).
 * Any rule that moved into or out of the live window is deduplicated strictly by ID,
 * and rules deleted from the live slice never reappear as stale zombies.
 */
export function mergePeriodRulesById<T extends { id: string; toDate: string; fromDate: string }>(
  liveActiveFuture: T[],
  historicalSlice: T[],
  activeFloorIso: string
): T[] {
  const byId = new Map<string, T>();
  for (const r of historicalSlice) {
    // Only keep historical slice records strictly before the live floor.
    if (r.toDate < activeFloorIso) {
      byId.set(r.id, r);
    }
  }
  for (const r of liveActiveFuture) {
    byId.set(r.id, r);
  }
  return Array.from(byId.values()).sort(
    (a, b) =>
      b.toDate.localeCompare(a.toDate) ||
      b.fromDate.localeCompare(a.fromDate) ||
      a.id.localeCompare(b.id)
  );
}

export interface PeriodRulesPageResult<T> {
  items: T[];
  lastCursor?: unknown;
  count: number;
}

/**
 * Pure cursor-paginated loader with zero `limit(200)` truncation ceiling.
 * Fetches pages until exhausted (up to `PERIOD_RULES_MAX_PAGES * pageSize`).
 */
export async function fetchPeriodRulesPaginatedWithExecutor<
  T extends { id: string; fromDate: string; toDate: string }
>(
  fetchPage: (pageSize: number, cursor?: unknown) => Promise<PeriodRulesPageResult<T>>,
  options?: {
    rangeStartIso?: string;
    rangeEndInclusiveIso?: string;
    pageSize?: number;
  }
): Promise<{ items: T[]; pagesFetched: number }> {
  const pageSize = options?.pageSize ?? PERIOD_RULES_PAGE_SIZE;
  const byId = new Map<string, T>();
  let cursor: unknown = undefined;
  let pagesFetched = 0;

  for (let page = 0; page < PERIOD_RULES_MAX_PAGES; page += 1) {
    const res = await fetchPage(pageSize, cursor);
    pagesFetched += 1;
    for (const item of res.items) {
      if (
        options?.rangeStartIso &&
        options?.rangeEndInclusiveIso &&
        !doesPeriodRuleOverlapRange(item, options.rangeStartIso, options.rangeEndInclusiveIso)
      ) {
        continue;
      }
      byId.set(item.id, item);
    }
    if (res.count < pageSize || !res.lastCursor) break;
    cursor = res.lastCursor;
  }

  const items = Array.from(byId.values()).sort(
    (a, b) =>
      b.toDate.localeCompare(a.toDate) ||
      b.fromDate.localeCompare(a.fromDate) ||
      a.id.localeCompare(b.id)
  );
  return { items, pagesFetched };
}

function loadClosures(): ApartmentClosureRule[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_CLOSURES);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) =>
        parseClosureRuleDoc(
          typeof item.id === 'string' && item.id
            ? item.id
            : `cl-${Math.random().toString(36).slice(2, 8)}`,
          item
        )
      );
  } catch {
    return [];
  }
}

function loadPriceRules(): PeriodPriceRule[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_PRICES);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) =>
        parsePriceRuleDoc(
          typeof item.id === 'string' && item.id
            ? item.id
            : `pr-${Math.random().toString(36).slice(2, 8)}`,
          item
        )
      );
  } catch {
    return [];
  }
}

function classifyWriteError(
  err: unknown,
  action: 'save' | 'delete' | 'toggle'
): PeriodRuleActionResult<never> {
  if (err instanceof ReservationSyncError) {
    if (err.code === 'offline') {
      return {
        ok: false,
        reason: 'offline',
        errorAr: 'لا يوجد اتصال بالإنترنت حالياً. لم يتم حفظ التغيير في السحابة.',
        errorEn: 'You are currently offline. The change was not saved to the cloud.',
      };
    }
    if (err.code === 'timeout') {
      return {
        ok: false,
        reason: 'timeout',
        errorAr: 'انتهت مهلة تأكيد الحفظ من السحابة. تحقق من الاتصال ثم أعد المحاولة.',
        errorEn: 'Cloud save confirmation timed out. Check your connection and retry.',
      };
    }
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err ?? '').toLowerCase();
  if (msg.includes('permission-denied') || msg.includes('insufficient permissions')) {
    return {
      ok: false,
      reason: 'not_admin',
      errorAr: 'لا تملك صلاحية التعديل السحابي. يرجى تسجيل الدخول بحساب الإدارة.',
      errorEn: 'Admin sign-in is required to update period rules in the cloud.',
    };
  }
  if (action === 'delete') {
    return {
      ok: false,
      reason: 'cloud_error',
      errorAr: 'فشل حذف القاعدة من السحابة وتم إبقاؤها كما هي. تحقق من الاتصال وحاول مجدداً.',
      errorEn: 'Failed to delete from the cloud; the rule was kept unchanged.',
    };
  }
  if (action === 'toggle') {
    return {
      ok: false,
      reason: 'cloud_error',
      errorAr: 'فشل تحديث حالة القاعدة في السحابة ولم يتم تغييرها. حاول مجدداً.',
      errorEn: 'Failed to update rule status in the cloud; the rule was unchanged.',
    };
  }
  return {
    ok: false,
    reason: 'cloud_error',
    errorAr: 'فشل الحفظ في السحابة. تحقق من الاتصال والصلاحيات وحاول مجدداً.',
    errorEn: 'Failed to save to the cloud. Check connection and retry.',
  };
}

function classifyReadErrorMessage(err: unknown): { ar: string; en: string } {
  if (err instanceof ReservationSyncError && err.code === 'offline') {
    return {
      ar: 'لا يوجد اتصال بالإنترنت حالياً. قد تكون قواعد الإغلاق والأسعار المعروضة غير محدثة.',
      en: 'You are currently offline. Displayed closure & pricing rules may be outdated.',
    };
  }
  if (err instanceof ReservationSyncError && err.code === 'timeout') {
    return {
      ar: 'انتهت مهلة تحميل قواعد الإغلاق والأسعار من السحابة. يرجى إعادة المحاولة.',
      en: 'Timed out loading closure & pricing rules from the cloud. Please retry.',
    };
  }
  return {
    ar: 'تعذّر تحميل قواعد الإغلاقات وأسعار الفترات من السحابة حالياً. يرجى إعادة المحاولة.',
    en: 'Unable to load period closures & pricing rules from the cloud right now. Please retry.',
  };
}

async function fetchCollectionPaged<T extends { id: string; fromDate: string; toDate: string }>(
  collectionName: 'period_closures' | 'period_prices',
  parser: (id: string, data: Record<string, unknown>) => T,
  baseConstraints: QueryConstraint[],
  options?: { rangeStartIso?: string; rangeEndInclusiveIso?: string }
): Promise<{ items: T[]; pagesFetched: number }> {
  assertOnlineForWrite();
  return fetchPeriodRulesPaginatedWithExecutor<T>(
    async (pageSize, cursor) => {
      const constraints: QueryConstraint[] = [
        ...baseConstraints,
        ...(cursor ? [startAfter(cursor as QueryDocumentSnapshot)] : []),
        limit(pageSize),
      ];
      const q = query(collection(db, collectionName), ...constraints);
      const snap = await runWithWriteTimeout(getDocsFromServer(q), PERIOD_RULES_TIMEOUT_MS);
      const items = snap.docs.map((d) => parser(d.id, d.data() as Record<string, unknown>));
      return {
        items,
        lastCursor: snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : undefined,
        count: snap.docs.length,
      };
    },
    {
      rangeStartIso: options?.rangeStartIso,
      rangeEndInclusiveIso: options?.rangeEndInclusiveIso,
      pageSize: PERIOD_RULES_PAGE_SIZE,
    }
  );
}

export interface StayPricingBreakdown {
  subtotal: number;
  baseSubtotal: number;
  nights: number;
  overriddenNightsCount: number;
  appliedLabels: string[];
  avgNightlyTotal: number;
}

export interface EnsureRangeResult {
  ok: boolean;
  closures: ApartmentClosureRule[];
  priceRules: PeriodPriceRule[];
  errorAr?: string;
  errorEn?: string;
}

export interface PeriodRulesContextValue {
  closures: ApartmentClosureRule[];
  priceRules: PeriodPriceRule[];
  isPeriodCloudReady: boolean;
  isPeriodLoading: boolean;
  isLoadingHistory: boolean;
  historyLoaded: boolean;
  historyErrorAr: string | null;
  historyErrorEn: string | null;
  hasCloudClosures: boolean;
  hasCloudPrices: boolean;
  periodRulesSyncError: boolean;
  periodRulesErrorAr: string | null;
  periodRulesErrorEn: string | null;
  retryPeriodRulesSync: () => void;
  loadAllPeriodRules: () => Promise<boolean>;
  ensurePeriodRulesForRange: (
    rangeStartIso: string,
    rangeEndInclusiveIso: string
  ) => Promise<EnsureRangeResult>;
  saveClosure: (
    rule: Omit<ApartmentClosureRule, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }
  ) => Promise<PeriodRuleActionResult<ApartmentClosureRule>>;
  deleteClosure: (id: string) => Promise<PeriodRuleActionResult>;
  toggleClosure: (id: string) => Promise<PeriodRuleActionResult>;
  savePriceRule: (
    rule: Omit<PeriodPriceRule, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }
  ) => Promise<PeriodRuleActionResult<PeriodPriceRule>>;
  deletePriceRule: (id: string) => Promise<PeriodRuleActionResult>;
  togglePriceRule: (id: string) => Promise<PeriodRuleActionResult>;
  seedPeriodRulesToCloud: () => Promise<void>;
  getClosureForApartmentDate: (
    aptNumber: number,
    aptCategory: string,
    dateIso: string
  ) => ApartmentClosureRule | null;
  getClosuresOnDate: (dateIso: string) => ApartmentClosureRule[];
  isApartmentClosedOnDate: (aptNumber: number, aptCategory: string, dateIso: string) => boolean;
  hasClosureInRange: (
    aptNumber: number,
    aptCategory: string,
    checkInIso: string,
    checkOutIso: string
  ) => boolean;
  getNightlyPriceRule: (
    aptNumber: number,
    aptCategory: string,
    dateIso: string
  ) => PeriodPriceRule | null;
  getEffectiveNightlyRate: (
    aptNumber: number,
    aptCategory: string,
    baseRate: number,
    dateIso: string
  ) => number;
  calculateStayPricing: (
    apartments: { number: number; category: string; nightlyPrice: number }[],
    checkInIso: string | null,
    checkOutIso: string | null
  ) => StayPricingBreakdown;
}

const PeriodRulesContext = createContext<PeriodRulesContextValue | null>(null);

export function PeriodRulesProvider({ children }: { children: ReactNode }) {
  const { isAdmin } = useFirebaseAuth();

  // Floor date for the real-time listener — automatically covers ALL current & future rules.
  const [activeFloorIso, setActiveFloorIso] = useState<string>(() => todayLocalIso());
  const [syncRetryKey, setSyncRetryKey] = useState(0);

  // Live active/future rules (`toDate >= activeFloorIso`) + historical slice (`toDate < activeFloorIso`)
  const [liveClosures, setLiveClosures] = useState<ApartmentClosureRule[]>(() =>
    loadClosures().filter((r) => r.toDate >= todayLocalIso())
  );
  const [historicalClosures, setHistoricalClosures] = useState<ApartmentClosureRule[]>(() =>
    loadClosures().filter((r) => r.toDate < todayLocalIso())
  );
  const [livePrices, setLivePrices] = useState<PeriodPriceRule[]>(() =>
    loadPriceRules().filter((r) => r.toDate >= todayLocalIso())
  );
  const [historicalPrices, setHistoricalPrices] = useState<PeriodPriceRule[]>(() =>
    loadPriceRules().filter((r) => r.toDate < todayLocalIso())
  );

  const [closuresLoaded, setClosuresLoaded] = useState(false);
  const [pricesLoaded, setPricesLoaded] = useState(false);
  const [hasCloudClosures, setHasCloudClosures] = useState(false);
  const [hasCloudPrices, setHasCloudPrices] = useState(false);
  const [closuresSyncError, setClosuresSyncError] = useState<{ ar: string; en: string } | null>(
    null
  );
  const [pricesSyncError, setPricesSyncError] = useState<{ ar: string; en: string } | null>(null);

  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyError, setHistoryError] = useState<{ ar: string; en: string } | null>(null);

  const closures = useMemo(
    () => mergePeriodRulesById(liveClosures, historicalClosures, activeFloorIso),
    [liveClosures, historicalClosures, activeFloorIso]
  );
  const priceRules = useMemo(
    () => mergePeriodRulesById(livePrices, historicalPrices, activeFloorIso),
    [livePrices, historicalPrices, activeFloorIso]
  );

  const closuresRef = useRef(closures);
  const priceRulesRef = useRef(priceRules);
  const activeFloorRef = useRef(activeFloorIso);
  const historyLoadedRef = useRef(historyLoaded);
  const rangeReqSeqRef = useRef(0);
  const historyReqSeqRef = useRef(0);

  useEffect(() => {
    closuresRef.current = closures;
  }, [closures]);
  useEffect(() => {
    priceRulesRef.current = priceRules;
  }, [priceRules]);
  useEffect(() => {
    activeFloorRef.current = activeFloorIso;
  }, [activeFloorIso]);
  useEffect(() => {
    historyLoadedRef.current = historyLoaded;
  }, [historyLoaded]);

  // Persist merged cache whenever cloud data changes
  const writeCache = useCallback(
    (key: string, data: ApartmentClosureRule[] | PeriodPriceRule[]) => {
      try {
        window.localStorage.setItem(key, JSON.stringify(data));
      } catch {
        // Ignore storage quota errors
      }
    },
    []
  );

  useEffect(() => {
    if (closuresLoaded && !closuresSyncError) {
      writeCache(STORAGE_KEY_CLOSURES, closures);
    }
  }, [closures, closuresLoaded, closuresSyncError, writeCache]);

  useEffect(() => {
    if (pricesLoaded && !pricesSyncError) {
      writeCache(STORAGE_KEY_PRICES, priceRules);
    }
  }, [priceRules, pricesLoaded, pricesSyncError, writeCache]);

  // Roll over activeFloorIso automatically if tab stays open past midnight.
  useEffect(() => {
    const id = window.setInterval(() => {
      const nowIso = todayLocalIso();
      if (nowIso !== activeFloorRef.current) {
        setActiveFloorIso(nowIso);
      }
    }, 60_000 * 15);
    return () => window.clearInterval(id);
  }, []);

  // Real-time public subscriptions covering 100% of current & future rules (NO limit(200) ceiling!).
  useEffect(() => {
    setClosuresLoaded(false);
    setPricesLoaded(false);
    setClosuresSyncError(null);
    setPricesSyncError(null);

    const closuresQuery = query(
      collection(db, 'period_closures'),
      where('toDate', '>=', activeFloorIso),
      orderBy('toDate', 'asc')
    );

    const unsubClosures = onSnapshot(
      closuresQuery,
      { includeMetadataChanges: true },
      (snap) => {
        if (snap.metadata.hasPendingWrites) return;
        setClosuresLoaded(true);
        setClosuresSyncError(null);
        if (snap.empty) {
          setHasCloudClosures(false);
          setLiveClosures([]);
          return;
        }
        setHasCloudClosures(true);
        const docs = snap.docs.map((d) =>
          parseClosureRuleDoc(d.id, d.data() as Record<string, unknown>)
        );
        setLiveClosures(docs);
      },
      (err) => {
        setClosuresLoaded(true);
        setClosuresSyncError(classifyReadErrorMessage(err));
        try {
          handleFirestoreError(err, OperationType.LIST, 'period_closures');
        } catch {
          // Logged
        }
      }
    );

    const pricesQuery = query(
      collection(db, 'period_prices'),
      where('toDate', '>=', activeFloorIso),
      orderBy('toDate', 'asc')
    );

    const unsubPrices = onSnapshot(
      pricesQuery,
      { includeMetadataChanges: true },
      (snap) => {
        if (snap.metadata.hasPendingWrites) return;
        setPricesLoaded(true);
        setPricesSyncError(null);
        if (snap.empty) {
          setHasCloudPrices(false);
          setLivePrices([]);
          return;
        }
        setHasCloudPrices(true);
        const docs = snap.docs.map((d) =>
          parsePriceRuleDoc(d.id, d.data() as Record<string, unknown>)
        );
        setLivePrices(docs);
      },
      (err) => {
        setPricesLoaded(true);
        setPricesSyncError(classifyReadErrorMessage(err));
        try {
          handleFirestoreError(err, OperationType.LIST, 'period_prices');
        } catch {
          // Logged
        }
      }
    );

    return () => {
      unsubClosures();
      unsubPrices();
    };
  }, [activeFloorIso, syncRetryKey]);

  const retryPeriodRulesSync = useCallback(() => {
    setSyncRetryKey((k) => k + 1);
  }, []);

  /**
   * Loads ALL rules from Firestore (active, future, paused, AND ended) using cursor pagination
   * with zero `limit(200)` truncation. Used by AdminPeriodPricingView so no rule is ever hidden.
   */
  const loadAllPeriodRules = useCallback(async (): Promise<boolean> => {
    const seq = historyReqSeqRef.current + 1;
    historyReqSeqRef.current = seq;
    setIsLoadingHistory(true);
    setHistoryError(null);
    try {
      const floor = activeFloorRef.current;
      const [closureRes, priceRes] = await Promise.all([
        fetchCollectionPaged('period_closures', parseClosureRuleDoc, [
          orderBy('toDate', 'desc'),
        ]),
        fetchCollectionPaged('period_prices', parsePriceRuleDoc, [
          orderBy('toDate', 'desc'),
        ]),
      ]);
      if (historyReqSeqRef.current !== seq) return false;

      setLiveClosures(closureRes.items.filter((r) => r.toDate >= floor));
      setHistoricalClosures(closureRes.items.filter((r) => r.toDate < floor));
      setLivePrices(priceRes.items.filter((r) => r.toDate >= floor));
      setHistoricalPrices(priceRes.items.filter((r) => r.toDate < floor));
      setHasCloudClosures(closureRes.items.length > 0);
      setHasCloudPrices(priceRes.items.length > 0);
      setClosuresLoaded(true);
      setPricesLoaded(true);
      setClosuresSyncError(null);
      setPricesSyncError(null);
      setHistoryLoaded(true);
      setHistoryError(null);
      return true;
    } catch (err) {
      if (historyReqSeqRef.current !== seq) return false;
      setHistoryError(classifyReadErrorMessage(err));
      return false;
    } finally {
      if (historyReqSeqRef.current === seq) {
        setIsLoadingHistory(false);
      }
    }
  }, []);

  /**
   * Fetches all period closures & prices overlapping `[rangeStartIso, rangeEndInclusiveIso]`
   * directly from Firestore (single-field `toDate >= rangeStartIso` cursor pagination).
   * Merges past rules into the historical slice and refreshes active/future rules from server.
   */
  const ensurePeriodRulesForRange = useCallback(
    async (rangeStartIso: string, rangeEndInclusiveIso: string): Promise<EnsureRangeResult> => {
      if (!isValidIso(rangeStartIso) || !isValidIso(rangeEndInclusiveIso)) {
        return {
          ok: true,
          closures: closuresRef.current,
          priceRules: priceRulesRef.current,
        };
      }
      const seq = rangeReqSeqRef.current + 1;
      rangeReqSeqRef.current = seq;
      const floor = activeFloorRef.current;

      try {
        const [closureRes, priceRes] = await Promise.all([
          fetchCollectionPaged(
            'period_closures',
            parseClosureRuleDoc,
            [where('toDate', '>=', rangeStartIso), orderBy('toDate', 'asc')],
            { rangeStartIso, rangeEndInclusiveIso }
          ),
          fetchCollectionPaged(
            'period_prices',
            parsePriceRuleDoc,
            [where('toDate', '>=', rangeStartIso), orderBy('toDate', 'asc')],
            { rangeStartIso, rangeEndInclusiveIso }
          ),
        ]);

        if (rangeReqSeqRef.current === seq) {
          if (rangeStartIso < floor) {
            const pastClosures = closureRes.items.filter((r) => r.toDate < floor);
            const pastPrices = priceRes.items.filter((r) => r.toDate < floor);
            setHistoricalClosures((prev) => {
              const map = new Map(prev.map((r) => [r.id, r]));
              // Replace rules inside the requested historical range so deletions sync cleanly.
              if (!historyLoadedRef.current) {
                for (const [id, r] of map.entries()) {
                  if (doesPeriodRuleOverlapRange(r, rangeStartIso, rangeEndInclusiveIso)) {
                    map.delete(id);
                  }
                }
              }
              for (const r of pastClosures) map.set(r.id, r);
              return Array.from(map.values());
            });
            setHistoricalPrices((prev) => {
              const map = new Map(prev.map((r) => [r.id, r]));
              if (!historyLoadedRef.current) {
                for (const [id, r] of map.entries()) {
                  if (doesPeriodRuleOverlapRange(r, rangeStartIso, rangeEndInclusiveIso)) {
                    map.delete(id);
                  }
                }
              }
              for (const r of pastPrices) map.set(r.id, r);
              return Array.from(map.values());
            });
          }
          // Merge any active/future rules freshly fetched for this window without dropping others outside range.
          const freshLiveClosures = closureRes.items.filter((r) => r.toDate >= floor);
          if (freshLiveClosures.length > 0) {
            setLiveClosures((prev) => {
              const map = new Map(prev.map((r) => [r.id, r]));
              for (const [id, r] of map.entries()) {
                if (doesPeriodRuleOverlapRange(r, rangeStartIso, rangeEndInclusiveIso)) {
                  map.delete(id);
                }
              }
              for (const r of freshLiveClosures) map.set(r.id, r);
              return Array.from(map.values());
            });
          }
          const freshLivePrices = priceRes.items.filter((r) => r.toDate >= floor);
          if (freshLivePrices.length > 0) {
            setLivePrices((prev) => {
              const map = new Map(prev.map((r) => [r.id, r]));
              for (const [id, r] of map.entries()) {
                if (doesPeriodRuleOverlapRange(r, rangeStartIso, rangeEndInclusiveIso)) {
                  map.delete(id);
                }
              }
              for (const r of freshLivePrices) map.set(r.id, r);
              return Array.from(map.values());
            });
          }
        }

        return {
          ok: true,
          closures: closureRes.items,
          priceRules: priceRes.items,
        };
      } catch (err) {
        const msg = classifyReadErrorMessage(err);
        return {
          ok: false,
          closures: closuresRef.current.filter((r) =>
            doesPeriodRuleOverlapRange(r, rangeStartIso, rangeEndInclusiveIso)
          ),
          priceRules: priceRulesRef.current.filter((r) =>
            doesPeriodRuleOverlapRange(r, rangeStartIso, rangeEndInclusiveIso)
          ),
          errorAr: msg.ar,
          errorEn: msg.en,
        };
      }
    },
    []
  );

  // ACK-first helpers to update live + historical slices after confirmed Firestore writes.
  const applySavedClosure = useCallback((saved: ApartmentClosureRule) => {
    const floor = activeFloorRef.current;
    if (saved.toDate >= floor) {
      setLiveClosures((prev) => {
        const map = new Map(prev.map((c) => [c.id, c]));
        map.set(saved.id, saved);
        return Array.from(map.values());
      });
      setHistoricalClosures((prev) => prev.filter((c) => c.id !== saved.id));
    } else {
      setHistoricalClosures((prev) => {
        const map = new Map(prev.map((c) => [c.id, c]));
        map.set(saved.id, saved);
        return Array.from(map.values());
      });
      setLiveClosures((prev) => prev.filter((c) => c.id !== saved.id));
    }
    setHasCloudClosures(true);
  }, []);

  const applyDeletedClosure = useCallback((id: string) => {
    setLiveClosures((prev) => prev.filter((c) => c.id !== id));
    setHistoricalClosures((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const applySavedPrice = useCallback((saved: PeriodPriceRule) => {
    const floor = activeFloorRef.current;
    if (saved.toDate >= floor) {
      setLivePrices((prev) => {
        const map = new Map(prev.map((p) => [p.id, p]));
        map.set(saved.id, saved);
        return Array.from(map.values());
      });
      setHistoricalPrices((prev) => prev.filter((p) => p.id !== saved.id));
    } else {
      setHistoricalPrices((prev) => {
        const map = new Map(prev.map((p) => [p.id, p]));
        map.set(saved.id, saved);
        return Array.from(map.values());
      });
      setLivePrices((prev) => prev.filter((p) => p.id !== saved.id));
    }
    setHasCloudPrices(true);
  }, []);

  const applyDeletedPrice = useCallback((id: string) => {
    setLivePrices((prev) => prev.filter((p) => p.id !== id));
    setHistoricalPrices((prev) => prev.filter((p) => p.id !== id));
  }, []);

  const saveClosure = useCallback<PeriodRulesContextValue['saveClosure']>(
    async (input) => {
      if (!isAdmin) {
        return {
          ok: false,
          reason: 'not_admin',
          errorAr: 'لا تملك صلاحية التعديل السحابي. يرجى تسجيل الدخول بحساب الإدارة.',
          errorEn: 'Admin sign-in is required to update period rules in the cloud.',
        };
      }
      const prev = closuresRef.current;
      const now = new Date().toISOString();
      const existing = input.id ? prev.find((c) => c.id === input.id) : undefined;
      const safeId = sanitizeFirestoreId(
        existing?.id ?? `cl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
      );
      const saved: ApartmentClosureRule = {
        id: safeId,
        label: input.label.trim().slice(0, 160),
        scope: input.scope,
        categoryId: input.scope === 'category' ? input.categoryId : undefined,
        apartmentNumbers:
          input.scope === 'apartments'
            ? Array.from(new Set(input.apartmentNumbers)).sort((a, b) => a - b).slice(0, 200)
            : [],
        fromDate: input.fromDate,
        toDate: input.toDate >= input.fromDate ? input.toDate : input.fromDate,
        enabled: input.enabled,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      try {
        assertOnlineForWrite();
        await runWithWriteTimeout(
          setDoc(doc(db, 'period_closures', saved.id), stripUndefined(saved)),
          PERIOD_RULES_TIMEOUT_MS
        );
        applySavedClosure(saved);
        return { ok: true, data: saved };
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.WRITE, `period_closures/${saved.id}`);
        } catch {
          // Logged
        }
        return classifyWriteError(err, 'save');
      }
    },
    [applySavedClosure, isAdmin]
  );

  const deleteClosure = useCallback<PeriodRulesContextValue['deleteClosure']>(
    async (id) => {
      if (!isAdmin) {
        return {
          ok: false,
          reason: 'not_admin',
          errorAr: 'لا تملك صلاحية التعديل السحابي. يرجى تسجيل الدخول بحساب الإدارة.',
          errorEn: 'Admin sign-in is required to update period rules in the cloud.',
        };
      }
      const safeId = sanitizeFirestoreId(id);
      try {
        assertOnlineForWrite();
        await runWithWriteTimeout(
          deleteDoc(doc(db, 'period_closures', safeId)),
          PERIOD_RULES_TIMEOUT_MS
        );
        applyDeletedClosure(id);
        return { ok: true };
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.DELETE, `period_closures/${safeId}`);
        } catch {
          // Logged
        }
        return classifyWriteError(err, 'delete');
      }
    },
    [applyDeletedClosure, isAdmin]
  );

  const toggleClosure = useCallback<PeriodRulesContextValue['toggleClosure']>(
    async (id) => {
      if (!isAdmin) {
        return {
          ok: false,
          reason: 'not_admin',
          errorAr: 'لا تملك صلاحية التعديل السحابي. يرجى تسجيل الدخول بحساب الإدارة.',
          errorEn: 'Admin sign-in is required to update period rules in the cloud.',
        };
      }
      const target = closuresRef.current.find((c) => c.id === id);
      if (!target) {
        return {
          ok: false,
          reason: 'cloud_error',
          errorAr: 'لم يتم العثور على فترة الإغلاق المحددة.',
          errorEn: 'Selected closure rule was not found.',
        };
      }
      const updatedAt = new Date().toISOString();
      const nextEnabled = !target.enabled;
      const safeId = sanitizeFirestoreId(id);
      try {
        assertOnlineForWrite();
        await runWithWriteTimeout(
          updateDoc(doc(db, 'period_closures', safeId), {
            enabled: nextEnabled,
            updatedAt,
          }),
          PERIOD_RULES_TIMEOUT_MS
        );
        applySavedClosure({ ...target, enabled: nextEnabled, updatedAt });
        return { ok: true };
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.UPDATE, `period_closures/${safeId}`);
        } catch {
          // Logged
        }
        return classifyWriteError(err, 'toggle');
      }
    },
    [applySavedClosure, isAdmin]
  );

  const savePriceRule = useCallback<PeriodRulesContextValue['savePriceRule']>(
    async (input) => {
      if (!isAdmin) {
        return {
          ok: false,
          reason: 'not_admin',
          errorAr: 'لا تملك صلاحية التعديل السحابي. يرجى تسجيل الدخول بحساب الإدارة.',
          errorEn: 'Admin sign-in is required to update period rules in the cloud.',
        };
      }
      const prev = priceRulesRef.current;
      const now = new Date().toISOString();
      const existing = input.id ? prev.find((p) => p.id === input.id) : undefined;
      const safeId = sanitizeFirestoreId(
        existing?.id ?? `pr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
      );
      const saved: PeriodPriceRule = {
        id: safeId,
        label: input.label.trim().slice(0, 160),
        scope: input.scope,
        categoryId: input.scope === 'category' ? input.categoryId : undefined,
        apartmentNumbers:
          input.scope === 'apartments'
            ? Array.from(new Set(input.apartmentNumbers)).sort((a, b) => a - b).slice(0, 200)
            : [],
        fromDate: input.fromDate,
        toDate: input.toDate >= input.fromDate ? input.toDate : input.fromDate,
        nightlyRate: Math.max(1, Math.min(1000000, Math.round(input.nightlyRate))),
        enabled: input.enabled,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      try {
        assertOnlineForWrite();
        await runWithWriteTimeout(
          setDoc(doc(db, 'period_prices', saved.id), stripUndefined(saved)),
          PERIOD_RULES_TIMEOUT_MS
        );
        applySavedPrice(saved);
        return { ok: true, data: saved };
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.WRITE, `period_prices/${saved.id}`);
        } catch {
          // Logged
        }
        return classifyWriteError(err, 'save');
      }
    },
    [applySavedPrice, isAdmin]
  );

  const deletePriceRule = useCallback<PeriodRulesContextValue['deletePriceRule']>(
    async (id) => {
      if (!isAdmin) {
        return {
          ok: false,
          reason: 'not_admin',
          errorAr: 'لا تملك صلاحية التعديل السحابي. يرجى تسجيل الدخول بحساب الإدارة.',
          errorEn: 'Admin sign-in is required to update period rules in the cloud.',
        };
      }
      const safeId = sanitizeFirestoreId(id);
      try {
        assertOnlineForWrite();
        await runWithWriteTimeout(
          deleteDoc(doc(db, 'period_prices', safeId)),
          PERIOD_RULES_TIMEOUT_MS
        );
        applyDeletedPrice(id);
        return { ok: true };
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.DELETE, `period_prices/${safeId}`);
        } catch {
          // Logged
        }
        return classifyWriteError(err, 'delete');
      }
    },
    [applyDeletedPrice, isAdmin]
  );

  const togglePriceRule = useCallback<PeriodRulesContextValue['togglePriceRule']>(
    async (id) => {
      if (!isAdmin) {
        return {
          ok: false,
          reason: 'not_admin',
          errorAr: 'لا تملك صلاحية التعديل السحابي. يرجى تسجيل الدخول بحساب الإدارة.',
          errorEn: 'Admin sign-in is required to update period rules in the cloud.',
        };
      }
      const target = priceRulesRef.current.find((p) => p.id === id);
      if (!target) {
        return {
          ok: false,
          reason: 'cloud_error',
          errorAr: 'لم يتم العثور على تسعيرة الفترة المحددة.',
          errorEn: 'Selected period price rule was not found.',
        };
      }
      const updatedAt = new Date().toISOString();
      const nextEnabled = !target.enabled;
      const safeId = sanitizeFirestoreId(id);
      try {
        assertOnlineForWrite();
        await runWithWriteTimeout(
          updateDoc(doc(db, 'period_prices', safeId), {
            enabled: nextEnabled,
            updatedAt,
          }),
          PERIOD_RULES_TIMEOUT_MS
        );
        applySavedPrice({ ...target, enabled: nextEnabled, updatedAt });
        return { ok: true };
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.UPDATE, `period_prices/${safeId}`);
        } catch {
          // Logged
        }
        return classifyWriteError(err, 'toggle');
      }
    },
    [applySavedPrice, isAdmin]
  );

  const seedPeriodRulesToCloud = useCallback(async () => {
    if (!isAdmin) return;
    const closureEntries = closuresRef.current.map((c) => ({
      ref: doc(db, 'period_closures', sanitizeFirestoreId(c.id)),
      data: stripUndefined({ ...c }) as Record<string, unknown>,
    }));
    const priceEntries = priceRulesRef.current.map((p) => ({
      ref: doc(db, 'period_prices', sanitizeFirestoreId(p.id)),
      data: stripUndefined({ ...p }) as Record<string, unknown>,
    }));
    if (closureEntries.length > 0) {
      try {
        await commitChunkedSets(closureEntries);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'period_closures');
      }
    }
    if (priceEntries.length > 0) {
      try {
        await commitChunkedSets(priceEntries);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'period_prices');
      }
    }
  }, [isAdmin]);

  // Deterministic priority: specific apartments > category > all, then shorter range, then most recently updated
  const sortedActiveClosures = useMemo(
    () => closures.filter((c) => c.enabled).slice().sort(compareRulesByPriority),
    [closures]
  );

  const sortedActivePriceRules = useMemo(
    () => priceRules.filter((p) => p.enabled).slice().sort(compareRulesByPriority),
    [priceRules]
  );

  const getClosureForApartmentDate = useCallback(
    (aptNumber: number, aptCategory: string, dateIso: string): ApartmentClosureRule | null => {
      for (const rule of sortedActiveClosures) {
        if (dateIso >= rule.fromDate && dateIso <= rule.toDate) {
          if (doesRuleMatchApartment(rule, aptNumber, aptCategory)) {
            return rule;
          }
        }
      }
      return null;
    },
    [sortedActiveClosures]
  );

  const getClosuresOnDate = useCallback(
    (dateIso: string): ApartmentClosureRule[] =>
      sortedActiveClosures.filter((rule) => dateIso >= rule.fromDate && dateIso <= rule.toDate),
    [sortedActiveClosures]
  );

  const isApartmentClosedOnDate = useCallback(
    (aptNumber: number, aptCategory: string, dateIso: string): boolean =>
      Boolean(getClosureForApartmentDate(aptNumber, aptCategory, dateIso)),
    [getClosureForApartmentDate]
  );

  const hasClosureInRange = useCallback(
    (aptNumber: number, aptCategory: string, checkInIso: string, checkOutIso: string): boolean => {
      if (!checkInIso || !checkOutIso || checkOutIso <= checkInIso) return false;
      let cursor = checkInIso;
      let guard = 0;
      while (cursor < checkOutIso && guard < 366) {
        if (isApartmentClosedOnDate(aptNumber, aptCategory, cursor)) {
          return true;
        }
        cursor = addDaysToIso(cursor, 1);
        guard += 1;
      }
      return false;
    },
    [isApartmentClosedOnDate]
  );

  const getNightlyPriceRule = useCallback(
    (aptNumber: number, aptCategory: string, dateIso: string): PeriodPriceRule | null => {
      for (const rule of sortedActivePriceRules) {
        if (dateIso >= rule.fromDate && dateIso <= rule.toDate) {
          if (doesRuleMatchApartment(rule, aptNumber, aptCategory)) {
            return rule;
          }
        }
      }
      return null;
    },
    [sortedActivePriceRules]
  );

  const getEffectiveNightlyRate = useCallback(
    (aptNumber: number, aptCategory: string, baseRate: number, dateIso: string): number => {
      const rule = getNightlyPriceRule(aptNumber, aptCategory, dateIso);
      return rule ? rule.nightlyRate : baseRate;
    },
    [getNightlyPriceRule]
  );

  const calculateStayPricing = useCallback(
    (
      apartments: { number: number; category: string; nightlyPrice: number }[],
      checkInIso: string | null,
      checkOutIso: string | null
    ): StayPricingBreakdown => {
      if (apartments.length === 0 || !checkInIso || !checkOutIso || checkOutIso <= checkInIso) {
        const base = apartments.reduce((sum, a) => sum + a.nightlyPrice, 0);
        return {
          subtotal: 0,
          baseSubtotal: 0,
          nights: 0,
          overriddenNightsCount: 0,
          appliedLabels: [],
          avgNightlyTotal: base,
        };
      }

      let subtotal = 0;
      let baseSubtotal = 0;
      let nights = 0;
      let overriddenNightsCount = 0;
      const labelsSet = new Set<string>();

      let cursor = checkInIso;
      while (cursor < checkOutIso && nights < 366) {
        let nightHadOverride = false;
        for (const apt of apartments) {
          baseSubtotal += apt.nightlyPrice;
          const rule = getNightlyPriceRule(apt.number, apt.category, cursor);
          if (rule) {
            subtotal += rule.nightlyRate;
            nightHadOverride = true;
            if (rule.label) labelsSet.add(rule.label);
          } else {
            subtotal += apt.nightlyPrice;
          }
        }
        if (nightHadOverride) overriddenNightsCount += 1;
        nights += 1;
        cursor = addDaysToIso(cursor, 1);
      }

      return {
        subtotal,
        baseSubtotal,
        nights,
        overriddenNightsCount,
        appliedLabels: Array.from(labelsSet),
        avgNightlyTotal: nights > 0 ? Math.round(subtotal / nights) : 0,
      };
    },
    [getNightlyPriceRule]
  );

  const isPeriodCloudReady = closuresLoaded && pricesLoaded;
  const isPeriodLoading = !isPeriodCloudReady;
  const periodRulesSyncError = Boolean(closuresSyncError || pricesSyncError);
  const periodRulesErrorAr = closuresSyncError?.ar ?? pricesSyncError?.ar ?? null;
  const periodRulesErrorEn = closuresSyncError?.en ?? pricesSyncError?.en ?? null;

  const value = useMemo<PeriodRulesContextValue>(
    () => ({
      closures,
      priceRules,
      isPeriodCloudReady,
      isPeriodLoading,
      isLoadingHistory,
      historyLoaded,
      historyErrorAr: historyError?.ar ?? null,
      historyErrorEn: historyError?.en ?? null,
      hasCloudClosures,
      hasCloudPrices,
      periodRulesSyncError,
      periodRulesErrorAr,
      periodRulesErrorEn,
      retryPeriodRulesSync,
      loadAllPeriodRules,
      ensurePeriodRulesForRange,
      saveClosure,
      deleteClosure,
      toggleClosure,
      savePriceRule,
      deletePriceRule,
      togglePriceRule,
      seedPeriodRulesToCloud,
      getClosureForApartmentDate,
      getClosuresOnDate,
      isApartmentClosedOnDate,
      hasClosureInRange,
      getNightlyPriceRule,
      getEffectiveNightlyRate,
      calculateStayPricing,
    }),
    [
      closures,
      priceRules,
      isPeriodCloudReady,
      isPeriodLoading,
      isLoadingHistory,
      historyLoaded,
      historyError,
      hasCloudClosures,
      hasCloudPrices,
      periodRulesSyncError,
      periodRulesErrorAr,
      periodRulesErrorEn,
      retryPeriodRulesSync,
      loadAllPeriodRules,
      ensurePeriodRulesForRange,
      saveClosure,
      deleteClosure,
      toggleClosure,
      savePriceRule,
      deletePriceRule,
      togglePriceRule,
      seedPeriodRulesToCloud,
      getClosureForApartmentDate,
      getClosuresOnDate,
      isApartmentClosedOnDate,
      hasClosureInRange,
      getNightlyPriceRule,
      getEffectiveNightlyRate,
      calculateStayPricing,
    ]
  );

  return <PeriodRulesContext.Provider value={value}>{children}</PeriodRulesContext.Provider>;
}

export function usePeriodRules(): PeriodRulesContextValue {
  const ctx = useContext(PeriodRulesContext);
  if (!ctx) {
    return {
      closures: [],
      priceRules: [],
      isPeriodCloudReady: false,
      isPeriodLoading: false,
      isLoadingHistory: false,
      historyLoaded: false,
      historyErrorAr: null,
      historyErrorEn: null,
      hasCloudClosures: false,
      hasCloudPrices: false,
      periodRulesSyncError: false,
      periodRulesErrorAr: null,
      periodRulesErrorEn: null,
      retryPeriodRulesSync: () => {},
      loadAllPeriodRules: async () => false,
      ensurePeriodRulesForRange: async () => ({ ok: false, closures: [], priceRules: [] }),
      saveClosure: async () => ({ ok: false, reason: 'cloud_error' }),
      deleteClosure: async () => ({ ok: false, reason: 'cloud_error' }),
      toggleClosure: async () => ({ ok: false, reason: 'cloud_error' }),
      savePriceRule: async () => ({ ok: false, reason: 'cloud_error' }),
      deletePriceRule: async () => ({ ok: false, reason: 'cloud_error' }),
      togglePriceRule: async () => ({ ok: false, reason: 'cloud_error' }),
      seedPeriodRulesToCloud: async () => {},
      getClosureForApartmentDate: () => null,
      getClosuresOnDate: () => [],
      isApartmentClosedOnDate: () => false,
      hasClosureInRange: () => false,
      getNightlyPriceRule: () => null,
      getEffectiveNightlyRate: (_n, _c, base) => base,
      calculateStayPricing: (apts, checkIn, checkOut) => {
        const base = apts.reduce((s, a) => s + a.nightlyPrice, 0);
        if (!checkIn || !checkOut || checkOut <= checkIn) {
          return {
            subtotal: 0,
            baseSubtotal: 0,
            nights: 0,
            overriddenNightsCount: 0,
            appliedLabels: [],
            avgNightlyTotal: base,
          };
        }
        const nights = Math.max(
          0,
          Math.round(
            (new Date(`${checkOut}T00:00:00`).getTime() -
              new Date(`${checkIn}T00:00:00`).getTime()) /
              86_400_000
          )
        );
        return {
          subtotal: base * nights,
          baseSubtotal: base * nights,
          nights,
          overriddenNightsCount: 0,
          appliedLabels: [],
          avgNightlyTotal: base,
        };
      },
    };
  }
  return ctx;
}
