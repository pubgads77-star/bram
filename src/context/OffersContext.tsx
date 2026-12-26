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
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import type { ApartmentCategory, ApartmentItem } from '../data/apartmentsContent';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { useFirebaseAuth } from './FirebaseAuthContext';
import {
  assertOnlineForWrite,
  runWithWriteTimeout,
  sanitizeFirestoreId,
} from '../utils/firestoreSync';

export type OfferKind = 'coupon' | 'offer';
export type OfferDiscountType = 'percent' | 'fixed';
export type OfferScope = 'all' | 'categories' | 'apartments';
export type OfferTargetCategory = Exclude<ApartmentCategory, 'all'>;

export interface ManagedOffer {
  id: string;
  kind: OfferKind;
  code: string;
  titleAr: string;
  titleEn: string;
  discountType: OfferDiscountType;
  discountValue: number;
  scope: OfferScope;
  categories: OfferTargetCategory[];
  apartmentIds: string[];
  applyInBooking: boolean;
  showBadgeOnCards: boolean;
  validFrom: string;
  validTo: string;
  minNights: number;
  used: number;
  limit: number;
  active: boolean;
}

export interface OfferValidationContext {
  apartments: Pick<ApartmentItem, 'id' | 'category'>[];
  nights: number;
  checkInIso: string;
  subtotal: number;
}

export interface OfferValidationResult {
  ok: boolean;
  discountAmount: number;
  reasonAr?: string;
  reasonEn?: string;
}

const STORAGE_KEY = 'bram_managed_offers_v1';

export const DEFAULT_MANAGED_OFFERS: ManagedOffer[] = [];

function clearStaleOffersCache(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage errors gracefully
  }
}

export function formatOfferDiscount(offer: ManagedOffer, isAr: boolean): string {
  if (offer.discountType === 'percent') {
    return `${offer.discountValue}%`;
  }
  return `${offer.discountValue} ${isAr ? 'ر.س' : 'SAR'}`;
}

export function calculateOfferDiscountAmount(offer: ManagedOffer, subtotal: number): number {
  if (subtotal <= 0 || offer.discountValue <= 0) return 0;
  if (offer.discountType === 'percent') {
    const pct = Math.min(100, Math.max(0, offer.discountValue));
    return Math.min(subtotal, Math.round((subtotal * pct) / 100));
  }
  return Math.min(subtotal, Math.round(offer.discountValue));
}

export function doesOfferMatchApartments(
  offer: ManagedOffer,
  apartments: Pick<ApartmentItem, 'id' | 'category'>[]
): boolean {
  if (apartments.length === 0) return false;
  if (offer.scope === 'all') return true;
  if (offer.scope === 'categories') {
    if (offer.categories.length === 0) return false;
    return apartments.some((apt) => offer.categories.includes(apt.category));
  }
  if (offer.scope === 'apartments') {
    if (offer.apartmentIds.length === 0) return false;
    return apartments.some((apt) => offer.apartmentIds.includes(apt.id));
  }
  return true;
}

export interface OfferActionResult {
  ok: boolean;
  syncedToCloud: boolean;
  error?: string;
}

export function validateOfferForBooking(
  offer: ManagedOffer,
  ctx: OfferValidationContext
): OfferValidationResult {
  if (!offer.active) {
    return {
      ok: false,
      discountAmount: 0,
      reasonAr: 'هذا العرض أو الكود متوقف حالياً.',
      reasonEn: 'This offer or code is currently paused.',
    };
  }
  if (!offer.applyInBooking) {
    return {
      ok: false,
      discountAmount: 0,
      reasonAr: 'هذا العرض غير مفعّل للتطبيق في صفحة الحجز.',
      reasonEn: 'This offer is not enabled for checkout.',
    };
  }
  if (offer.discountValue <= 0) {
    return {
      ok: false,
      discountAmount: 0,
      reasonAr: 'قيمة الخصم لهذا العرض غير صالحة.',
      reasonEn: 'This offer discount value is invalid.',
    };
  }
  if (offer.limit > 0 && offer.used >= offer.limit) {
    return {
      ok: false,
      discountAmount: 0,
      reasonAr: 'تم استنفاد الحد الأقصى لاستخدام هذا الكود.',
      reasonEn: 'Usage limit reached for this code.',
    };
  }
  const refDate = ctx.checkInIso || new Date().toISOString().slice(0, 10);
  if (offer.validFrom && refDate < offer.validFrom) {
    return {
      ok: false,
      discountAmount: 0,
      reasonAr: `يبدأ هذا العرض في ${offer.validFrom}.`,
      reasonEn: `This offer starts on ${offer.validFrom}.`,
    };
  }
  if (offer.validTo && refDate > offer.validTo) {
    return {
      ok: false,
      discountAmount: 0,
      reasonAr: 'انتهت صلاحية هذا العرض أو الكود.',
      reasonEn: 'This offer or code has expired.',
    };
  }
  if (ctx.nights < offer.minNights) {
    return {
      ok: false,
      discountAmount: 0,
      reasonAr: `الحد الأدنى للاستفادة هو ${offer.minNights} ليالٍ.`,
      reasonEn: `Minimum stay required is ${offer.minNights} nights.`,
    };
  }
  if (!doesOfferMatchApartments(offer, ctx.apartments)) {
    return {
      ok: false,
      discountAmount: 0,
      reasonAr: 'هذا العرض غير مخصص للشقة أو الفئة المختارة.',
      reasonEn: 'This offer does not apply to the selected apartment.',
    };
  }
  const discountAmount = calculateOfferDiscountAmount(offer, ctx.subtotal);
  if (discountAmount <= 0) {
    return {
      ok: false,
      discountAmount: 0,
      reasonAr: 'لا يوجد خصم متاح لهذا الحجز.',
      reasonEn: 'No discount available for this booking.',
    };
  }
  return { ok: true, discountAmount };
}

function ensureIsoDate(raw: string, fallback: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  return fallback;
}

function serializeOfferConfigForCloud(offer: ManagedOffer): Record<string, unknown> {
  const todayIso = new Date().toISOString().slice(0, 10);
  const validFrom = ensureIsoDate(offer.validFrom, todayIso);
  const rawTo = ensureIsoDate(offer.validTo, validFrom);
  const validTo = rawTo >= validFrom ? rawTo : validFrom;
  return {
    kind: offer.kind,
    code: offer.code.trim().toUpperCase().slice(0, 40),
    titleAr: offer.titleAr.slice(0, 160),
    titleEn: offer.titleEn.slice(0, 160),
    discountType: offer.discountType,
    discountValue:
      offer.discountType === 'percent'
        ? Math.max(0, Math.min(100, Number(offer.discountValue) || 0))
        : Math.max(0, Math.min(100000, Number(offer.discountValue) || 0)),
    scope: offer.scope,
    categories: offer.categories.slice(0, 30),
    apartmentIds: offer.apartmentIds.slice(0, 200),
    applyInBooking: Boolean(offer.applyInBooking),
    showBadgeOnCards: Boolean(offer.showBadgeOnCards),
    validFrom,
    validTo,
    minNights: Math.max(1, Math.min(365, Math.round(offer.minNights || 1))),
    limit: Math.max(0, Math.min(1000000, Math.round(offer.limit || 0))),
    active: Boolean(offer.active),
    updatedAt: serverTimestamp(),
  };
}

function serializeOfferForCloud(offer: ManagedOffer): Record<string, unknown> {
  const safeId = sanitizeFirestoreId(offer.id, 'offer');
  return {
    id: safeId,
    ...serializeOfferConfigForCloud(offer),
    used: Math.max(0, Math.min(1000000, Math.round(offer.used || 0))),
  };
}

export interface OffersContextValue {
  offers: ManagedOffer[];
  hasCloudOffers: boolean;
  isOffersCloudReady: boolean;
  offersSyncError: boolean;
  saveOffer: (offer: ManagedOffer) => Promise<OfferActionResult>;
  deleteOffer: (id: string) => Promise<OfferActionResult>;
  toggleOfferActive: (id: string) => Promise<OfferActionResult>;
  syncOfferUsedCount: (id: string, nextUsed: number) => Promise<OfferActionResult>;
  resetOffers: () => Promise<OfferActionResult>;
  seedOffersToCloud: () => Promise<void>;
  retryOffersSync: () => void;
  findCouponByCode: (rawCode: string) => ManagedOffer | null;
  findBestAutoOffer: (ctx: OfferValidationContext) => { offer: ManagedOffer; discountAmount: number } | null;
  getCardOfferForApartment: (apt: Pick<ApartmentItem, 'id' | 'category'>) => ManagedOffer | null;
}

const OffersContext = createContext<OffersContextValue | null>(null);

export function OffersProvider({ children }: { children: ReactNode }) {
  const { isAdmin } = useFirebaseAuth();
  const [offers, setOffers] = useState<ManagedOffer[]>([]);
  const [hasCloudOffers, setHasCloudOffers] = useState(false);
  const [isOffersCloudReady, setIsOffersCloudReady] = useState(false);
  const [offersSyncError, setOffersSyncError] = useState(false);
  const [syncNonce, setSyncNonce] = useState(0);
  const offersRef = useRef<ManagedOffer[]>([]);

  useEffect(() => {
    offersRef.current = offers;
  }, [offers]);

  // Drop any legacy cached demo offers on startup so visitors only ever see live Firestore data
  useEffect(() => {
    clearStaleOffersCache();
  }, []);

  const persist = useCallback((next: ManagedOffer[]) => {
    offersRef.current = next;
    setOffers(next);
  }, []);

  const retryOffersSync = useCallback(() => {
    setOffersSyncError(false);
    setIsOffersCloudReady(false);
    setSyncNonce((n) => n + 1);
  }, []);

  // Real-time public read subscription (Firestore is the sole source of truth)
  useEffect(() => {
    const unsub = onSnapshot(
      query(collection(db, 'offers'), limit(100)),
      { includeMetadataChanges: true },
      (snap) => {
        if (snap.metadata.hasPendingWrites) {
          return;
        }
        setOffersSyncError(false);
        setIsOffersCloudReady(true);
        if (snap.empty) {
          setHasCloudOffers(false);
          persist([]);
          clearStaleOffersCache();
          return;
        }
        setHasCloudOffers(true);
        const docs = snap.docs.map((d, idx) => {
          const item = d.data() as Record<string, unknown>;
          return {
            id: typeof item.id === 'string' && item.id ? item.id : d.id || `offer-${idx + 1}`,
            kind: item.kind === 'offer' ? 'offer' : 'coupon',
            code: typeof item.code === 'string' ? item.code.toUpperCase().trim() : '',
            titleAr: typeof item.titleAr === 'string' ? item.titleAr : '',
            titleEn: typeof item.titleEn === 'string' ? item.titleEn : '',
            discountType: item.discountType === 'fixed' ? 'fixed' : 'percent',
            discountValue: Math.max(0, Number(item.discountValue) || 0),
            scope:
              item.scope === 'categories' || item.scope === 'apartments'
                ? item.scope
                : 'all',
            categories: Array.isArray(item.categories)
              ? item.categories.filter(
                  (c): c is OfferTargetCategory =>
                    typeof c === 'string' && c.trim().length > 0 && c !== 'all'
                )
              : [],
            apartmentIds: Array.isArray(item.apartmentIds)
              ? item.apartmentIds.filter((a): a is string => typeof a === 'string')
              : [],
            applyInBooking: typeof item.applyInBooking === 'boolean' ? item.applyInBooking : true,
            showBadgeOnCards: typeof item.showBadgeOnCards === 'boolean' ? item.showBadgeOnCards : false,
            validFrom: typeof item.validFrom === 'string' ? item.validFrom : '',
            validTo: typeof item.validTo === 'string' ? item.validTo : '',
            minNights: Math.max(1, Number(item.minNights) || 1),
            used: Math.max(0, Number(item.used) || 0),
            limit: Math.max(0, Number(item.limit) || 0),
            active: typeof item.active === 'boolean' ? item.active : true,
          } satisfies ManagedOffer;
        });
        persist(docs);
      },
      (err) => {
        setOffersSyncError(true);
        setIsOffersCloudReady(true);
        try {
          handleFirestoreError(err, OperationType.LIST, 'offers');
        } catch {
          // Logged
        }
      }
    );
    return () => unsub();
  }, [persist, syncNonce]);

  const saveOffer = useCallback(
    async (offer: ManagedOffer): Promise<OfferActionResult> => {
      if (!isAdmin) {
        return { ok: false, syncedToCloud: false, error: 'ADMIN_REQUIRED' };
      }
      const prev = offersRef.current;
      const safeId = sanitizeFirestoreId(offer.id, `offer-${Date.now().toString(36)}`);
      const existingOffer = prev.find((o) => o.id === safeId);
      const normalized: ManagedOffer = {
        ...offer,
        id: safeId,
        code: offer.kind === 'coupon' ? offer.code.trim().toUpperCase() : '',
        discountValue: Math.max(0, Number(offer.discountValue) || 0),
        minNights: Math.max(1, Number(offer.minNights) || 1),
        limit: Math.max(0, Number(offer.limit) || 0),
        // Preserve latest cloud usage count when editing existing offers; always start new real coupons/offers at 0
        used: existingOffer ? existingOffer.used : 0,
      };

      try {
        assertOnlineForWrite();
        if (existingOffer) {
          await runWithWriteTimeout(
            updateDoc(doc(db, 'offers', safeId), serializeOfferConfigForCloud(normalized)),
            20_000
          );
        } else {
          await runWithWriteTimeout(
            setDoc(doc(db, 'offers', safeId), serializeOfferForCloud(normalized)),
            20_000
          );
        }
        const next = existingOffer
          ? prev.map((o) => (o.id === normalized.id ? normalized : o))
          : [normalized, ...prev];
        persist(next);
        setHasCloudOffers(true);
        return { ok: true, syncedToCloud: true };
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.WRITE, `offers/${safeId}`);
        } catch {
          // Logged
        }
        return {
          ok: false,
          syncedToCloud: false,
          error: err instanceof Error ? err.message : 'CLOUD_SAVE_FAILED',
        };
      }
    },
    [persist, isAdmin]
  );

  const deleteOffer = useCallback(
    async (id: string): Promise<OfferActionResult> => {
      if (!isAdmin) {
        return { ok: false, syncedToCloud: false, error: 'ADMIN_REQUIRED' };
      }
      const prev = offersRef.current;
      const safeId = sanitizeFirestoreId(id);
      try {
        assertOnlineForWrite();
        await runWithWriteTimeout(deleteDoc(doc(db, 'offers', safeId)), 20_000);
        const next = prev.filter((o) => o.id !== id);
        persist(next);
        if (next.length === 0) {
          setHasCloudOffers(false);
        }
        return { ok: true, syncedToCloud: true };
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.DELETE, `offers/${safeId}`);
        } catch {
          // Logged
        }
        return {
          ok: false,
          syncedToCloud: false,
          error: err instanceof Error ? err.message : 'CLOUD_DELETE_FAILED',
        };
      }
    },
    [persist, isAdmin]
  );

  const toggleOfferActive = useCallback(
    async (id: string): Promise<OfferActionResult> => {
      if (!isAdmin) {
        return { ok: false, syncedToCloud: false, error: 'ADMIN_REQUIRED' };
      }
      const prev = offersRef.current;
      const target = prev.find((o) => o.id === id);
      if (!target) {
        return { ok: false, syncedToCloud: false, error: 'OFFER_NOT_FOUND' };
      }
      const nextActive = !target.active;
      const safeId = sanitizeFirestoreId(id);
      try {
        assertOnlineForWrite();
        await runWithWriteTimeout(
          updateDoc(doc(db, 'offers', safeId), {
            active: nextActive,
            updatedAt: serverTimestamp(),
          }),
          20_000
        );
        persist(prev.map((o) => (o.id === id ? { ...o, active: nextActive } : o)));
        return { ok: true, syncedToCloud: true };
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.UPDATE, `offers/${safeId}`);
        } catch {
          // Logged
        }
        return {
          ok: false,
          syncedToCloud: false,
          error: err instanceof Error ? err.message : 'CLOUD_TOGGLE_FAILED',
        };
      }
    },
    [persist, isAdmin]
  );

  const syncOfferUsedCount = useCallback(
    async (id: string, nextUsed: number): Promise<OfferActionResult> => {
      if (!isAdmin) {
        return { ok: false, syncedToCloud: false, error: 'ADMIN_REQUIRED' };
      }
      const prev = offersRef.current;
      const target = prev.find((o) => o.id === id);
      if (!target) {
        return { ok: false, syncedToCloud: false, error: 'OFFER_NOT_FOUND' };
      }
      const safeUsed = Math.max(0, Math.min(1000000, Math.round(nextUsed)));
      const safeId = sanitizeFirestoreId(id);
      try {
        assertOnlineForWrite();
        await runWithWriteTimeout(
          updateDoc(doc(db, 'offers', safeId), {
            used: safeUsed,
            updatedAt: serverTimestamp(),
          }),
          20_000
        );
        persist(prev.map((o) => (o.id === id ? { ...o, used: safeUsed } : o)));
        return { ok: true, syncedToCloud: true };
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.UPDATE, `offers/${safeId}`);
        } catch {
          // Logged
        }
        return {
          ok: false,
          syncedToCloud: false,
          error: err instanceof Error ? err.message : 'CLOUD_USAGE_SYNC_FAILED',
        };
      }
    },
    [persist, isAdmin]
  );

  // Disabled intentionally so real Firestore offers and usage stats can never be overwritten with demo data
  const resetOffers = useCallback(async (): Promise<OfferActionResult> => {
    return { ok: false, syncedToCloud: false, error: 'RESET_DISABLED' };
  }, []);

  // Strict safe no-op: never auto-seeds demo coupons or overwrites live usage stats in Firestore
  const seedOffersToCloud = useCallback(async () => {
    return;
  }, []);

  const findCouponByCode = useCallback(
    (rawCode: string) => {
      const clean = rawCode.trim().toUpperCase();
      if (!clean) return null;
      return offers.find((o) => o.kind === 'coupon' && o.code.toUpperCase() === clean) ?? null;
    },
    [offers]
  );

  const findBestAutoOffer = useCallback(
    (ctx: OfferValidationContext) => {
      let best: { offer: ManagedOffer; discountAmount: number } | null = null;
      for (const offer of offers) {
        if (offer.kind !== 'offer') continue;
        const res = validateOfferForBooking(offer, ctx);
        if (res.ok && (!best || res.discountAmount > best.discountAmount)) {
          best = { offer, discountAmount: res.discountAmount };
        }
      }
      return best;
    },
    [offers]
  );

  const getCardOfferForApartment = useCallback(
    (apt: Pick<ApartmentItem, 'id' | 'category'>) => {
      const todayIso = new Date().toISOString().slice(0, 10);
      for (const offer of offers) {
        if (!offer.active || !offer.showBadgeOnCards) continue;
        if (offer.discountValue <= 0) continue;
        if (offer.limit > 0 && offer.used >= offer.limit) continue;
        if (offer.validFrom && todayIso < offer.validFrom) continue;
        if (offer.validTo && todayIso > offer.validTo) continue;
        if (doesOfferMatchApartments(offer, [apt])) {
          return offer;
        }
      }
      return null;
    },
    [offers]
  );

  const value = useMemo<OffersContextValue>(
    () => ({
      offers,
      hasCloudOffers,
      isOffersCloudReady,
      offersSyncError,
      saveOffer,
      deleteOffer,
      toggleOfferActive,
      syncOfferUsedCount,
      resetOffers,
      seedOffersToCloud,
      retryOffersSync,
      findCouponByCode,
      findBestAutoOffer,
      getCardOfferForApartment,
    }),
    [
      offers,
      hasCloudOffers,
      isOffersCloudReady,
      offersSyncError,
      saveOffer,
      deleteOffer,
      toggleOfferActive,
      syncOfferUsedCount,
      resetOffers,
      seedOffersToCloud,
      retryOffersSync,
      findCouponByCode,
      findBestAutoOffer,
      getCardOfferForApartment,
    ]
  );

  return <OffersContext.Provider value={value}>{children}</OffersContext.Provider>;
}

export function useOffers(): OffersContextValue {
  const ctx = useContext(OffersContext);
  if (!ctx) {
    const fallbackResult: OfferActionResult = { ok: false, syncedToCloud: false, error: 'NO_PROVIDER' };
    return {
      offers: [],
      hasCloudOffers: false,
      isOffersCloudReady: false,
      offersSyncError: false,
      saveOffer: async () => fallbackResult,
      deleteOffer: async () => fallbackResult,
      toggleOfferActive: async () => fallbackResult,
      syncOfferUsedCount: async () => fallbackResult,
      resetOffers: async () => fallbackResult,
      seedOffersToCloud: async () => {},
      retryOffersSync: () => {},
      findCouponByCode: () => null,
      findBestAutoOffer: () => null,
      getCardOfferForApartment: () => null,
    };
  }
  return ctx;
}
