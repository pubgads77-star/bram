import { useEffect, useMemo, useRef, useState } from 'react';
import { collection, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import {
  Building2,
  CalendarDays,
  CalendarRange,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  CloudUpload,
  ConciergeBell,
  FileEdit,
  Globe,
  Landmark,
  LayoutDashboard,
  Loader2,
  LogOut,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Tag,
  X,
} from 'lucide-react';
import {
  ADMIN_NAV_GROUPS,
  ADMIN_NAV_ITEMS,
  type AdminLang,
  type AdminReservation,
  type AdminSectionId,
  type PaymentStatus,
  type ReservationStatus,
} from '../../data/adminMockData';
import { AdminViews } from './AdminViews';
import type { ContentFocusTarget } from './AdminContentManagerView';
import {
  FACILITY_IMAGE_URL_TOO_LONG_ERROR,
  INVALID_FACILITY_IMAGE_URL_ERROR,
  LOCAL_FACILITY_DATA_IMAGE_ERROR,
  getBankDetailsStatus,
  useSiteContent,
} from '../../context/SiteContentContext';
import {
  IMAGE_URL_TOO_LONG_ERROR,
  LOCAL_DATA_IMAGE_ERROR,
  useApartments,
} from '../../context/ApartmentsContext';
import { useOffers } from '../../context/OffersContext';
import { usePeriodRules } from '../../context/PeriodRulesContext';
import { useFirebaseAuth } from '../../context/FirebaseAuthContext';
import { db, handleFirestoreError, OperationType } from '../../firebase';
import {
  AVAILABILITY_PAGE_SIZE,
  createAtomicBooking,
  deleteReservationCloud,
  fetchAllReservationsPaginated,
  fetchAvailabilityAptMapPaginated,
  fetchReservationsCount,
  fetchReservationsPage,
  mergeReservationsSources,
  normalizeAptNumbers,
  parseReservationDoc,
  RESERVATIONS_PAGE_SIZE,
  sortReservationsNewestFirst,
  toReservationMutationError,
  updateReservationAdmin,
  updateReservationPaymentCloud,
  updateReservationStatusCloud,
  type ReservationMutationResult,
} from '../../utils/firestoreSync';

export interface AdminPanelProps {
  onExit: () => void;
  onPreviewSite?: (target: 'home' | 'cars' | 'offers' | 'contact' | 'booking') => void;
}

const SECTION_ICONS: Record<AdminSectionId, typeof LayoutDashboard> = {
  dashboard: LayoutDashboard,
  reservations: ClipboardList,
  calendar: CalendarDays,
  apartments: Building2,
  pricing: CalendarRange,
  offers: Tag,
  services: ConciergeBell,
  content: FileEdit,
  management: Settings,
};

/** Exact curved ivory wing + gleaming antique-gold arc matching Navbar.tsx */
function AdminCapsuleArc() {
  return (
    <svg
      viewBox="0 0 460 200"
      preserveAspectRatio="xMaxYMid meet"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="block h-full w-auto"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="bramAdminIvoryWing" x1="0" y1="0" x2="0" y2="200" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="58%" stopColor="#FAF7F1" />
          <stop offset="100%" stopColor="#F2ECE0" />
        </linearGradient>
        <linearGradient id="bramAdminArcShadow" x1="250" y1="100" x2="350" y2="100" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1B1B1D" stopOpacity="0" />
          <stop offset="100%" stopColor="#1B1B1D" stopOpacity="0.28" />
        </linearGradient>
        <linearGradient id="bramAdminGoldHairline" x1="210" y1="200" x2="430" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#946303" />
          <stop offset="28%" stopColor="#C89119" />
          <stop offset="54%" stopColor="#F2D785" />
          <stop offset="80%" stopColor="#C89119" />
          <stop offset="100%" stopColor="#946303" />
        </linearGradient>
      </defs>

      <path
        d="M196 200 C306 200, 336 0, 434 0 L452 0 C354 0, 324 200, 214 200 Z"
        fill="url(#bramAdminArcShadow)"
      />
      <path
        d="M214 200 C324 200, 354 0, 452 0 L460 0 L460 200 Z"
        fill="url(#bramAdminIvoryWing)"
      />
      <path
        d="M212 200 C322 200, 352 0, 450 0"
        stroke="url(#bramAdminGoldHairline)"
        strokeWidth="6"
        strokeLinecap="round"
      />
      <path
        d="M225 200 C335 200, 365 0, 460 0"
        stroke="#C89119"
        strokeOpacity="0.28"
        strokeWidth="1.5"
      />
    </svg>
  );
}

export function AdminPanel({ onExit, onPreviewSite }: AdminPanelProps) {
  const { user, authReady, isAdmin, signOutAdmin } = useFirebaseAuth();
  const {
    content,
    modifiedCount,
    isCloudSynced,
    isSiteConfigCloudReady,
    contentSyncError,
    facilitiesSyncError,
    syncSiteConfigToCloud,
  } = useSiteContent();
  const { hasCloudApartments, hasCloudCategories, seedApartmentsToCloud } = useApartments();
  const { offersSyncError } = useOffers();
  const { periodRulesSyncError, seedPeriodRulesToCloud } = usePeriodRules();

  const bankStatus = useMemo(() => getBankDetailsStatus(content.shared), [content.shared]);

  const [section, setSection] = useState<AdminSectionId>('dashboard');
  const [contentFocus, setContentFocus] = useState<ContentFocusTarget | null>(null);
  const [lang, setLang] = useState<AdminLang>('ar');
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [liveReservations, setLiveReservations] = useState<AdminReservation[]>([]);
  const [olderReservations, setOlderReservations] = useState<AdminReservation[]>([]);
  const [totalReservationsCount, setTotalReservationsCount] = useState<number | null>(null);
  const [hasMoreReservations, setHasMoreReservations] = useState(false);
  const [isLoadingMoreReservations, setIsLoadingMoreReservations] = useState(false);
  const [liveAvailMap, setLiveAvailMap] = useState<Record<string, number[]>>({});
  const [pagedAvailMap, setPagedAvailMap] = useState<Record<string, number[]>>({});
  const [reservationsSyncError, setReservationsSyncError] = useState<string | null>(null);
  const [cloudActionState, setCloudActionState] = useState<'idle' | 'syncing' | 'done' | 'error'>('idle');
  const [cloudActionError, setCloudActionError] = useState<string | null>(null);
  const inFlightRefs = useRef<Set<string>>(new Set());
  const deletedRefsRef = useRef<Set<string>>(new Set());
  const nextResCursorRef = useRef<unknown>(undefined);
  const livePageCursorRef = useRef<unknown>(undefined);
  const loadingMoreRef = useRef(false);
  const availOverflowReqRef = useRef(0);
  const langRef = useRef<AdminLang>(lang);
  langRef.current = lang;

  // Combined live page + paginated older pages (zero duplicate refs, deleted refs never resurrect)
  const rawReservations = useMemo<AdminReservation[]>(() => {
    return mergeReservationsSources(liveReservations, olderReservations, deletedRefsRef.current);
  }, [liveReservations, olderReservations]);

  // Combined availability apt map (older paged entries overridden by latest live entries)
  const availabilityAptMap = useMemo<Record<string, number[]>>(() => {
    return { ...pagedAvailMap, ...liveAvailMap };
  }, [pagedAvailMap, liveAvailMap]);

  useEffect(() => {
    if (!authReady || !isAdmin) return;
    let active = true;
    setReservationsSyncError(null);

    // Fetch exact total count via getCountFromServer (1 read unit total)
    void fetchReservationsCount()
      .then((count) => {
        if (!active) return;
        setTotalReservationsCount(count);
      })
      .catch(() => {
        // Non-fatal: fallback to loaded count in UI
      });

    const unsubRes = onSnapshot(
      query(
        collection(db, 'reservations'),
        orderBy('serverCreatedAt', 'desc'),
        limit(RESERVATIONS_PAGE_SIZE)
      ),
      { includeMetadataChanges: true },
      (snap) => {
        // Ignore unconfirmed local latency-compensated echoes until server ACK.
        if (snap.metadata.hasPendingWrites) return;
        setReservationsSyncError(null);
        const list = sortReservationsNewestFirst(
          snap.docs.map((d) => parseReservationDoc(d.id, d.data() as Record<string, unknown>))
        );
        const lastDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : undefined;
        livePageCursorRef.current = lastDoc;
        if (nextResCursorRef.current === undefined) {
          nextResCursorRef.current = lastDoc;
          setHasMoreReservations(snap.docs.length >= RESERVATIONS_PAGE_SIZE);
        }
        setLiveReservations(list);
        if (snap.docs.length < RESERVATIONS_PAGE_SIZE) {
          setTotalReservationsCount(list.length);
          setHasMoreReservations(false);
        } else {
          setTotalReservationsCount((prev) =>
            prev === null ? null : Math.max(prev, list.length)
          );
        }
      },
      (err) => {
        setReservationsSyncError(
          langRef.current === 'ar'
            ? 'تعذّرت مزامنة قائمة الحجوزات مع Firestore. قد لا تكون البيانات الظاهرة محدّثة.'
            : 'Failed to sync reservations from Firestore. Displayed data may be outdated.'
        );
        try {
          handleFirestoreError(err, OperationType.LIST, 'reservations');
        } catch {
          // Logged with FirestoreErrorInfo
        }
      }
    );

    const unsubAvail = onSnapshot(
      query(
        collection(db, 'availability'),
        orderBy('checkOut', 'desc'),
        limit(AVAILABILITY_PAGE_SIZE)
      ),
      { includeMetadataChanges: true },
      (snap) => {
        if (snap.metadata.hasPendingWrites) return;
        const nextMap: Record<string, number[]> = {};
        for (const d of snap.docs) {
          const raw = d.data() as Record<string, unknown>;
          const refKey = typeof raw.ref === 'string' && raw.ref ? raw.ref : d.id;
          const aptNum = typeof raw.aptNumber === 'number' ? raw.aptNumber : 1;
          const aptNums = Array.isArray(raw.aptNumbers)
            ? raw.aptNumbers.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 1)
            : [];
          nextMap[refKey] = normalizeAptNumbers(aptNum, aptNums);
        }
        setLiveAvailMap(nextMap);

        // If availability collection exceeds page ceiling, drain ALL remaining pages via startAfter
        if (snap.docs.length >= AVAILABILITY_PAGE_SIZE) {
          const reqId = availOverflowReqRef.current + 1;
          availOverflowReqRef.current = reqId;
          void fetchAvailabilityAptMapPaginated()
            .then((fullMap) => {
              if (!active || availOverflowReqRef.current !== reqId) return;
              setPagedAvailMap(fullMap);
            })
            .catch(() => {
              // Keep live map entries if overflow fetch temporarily fails
            });
        } else {
          availOverflowReqRef.current += 1;
          setPagedAvailMap({});
        }
      },
      (err) => {
        setReservationsSyncError(
          langRef.current === 'ar'
            ? 'تعذّرت مزامنة بيانات التوفر مع Firestore. يرجى التحقق من الاتصال.'
            : 'Failed to sync availability from Firestore. Please check your connection.'
        );
        try {
          handleFirestoreError(err, OperationType.LIST, 'availability');
        } catch {
          // Logged with FirestoreErrorInfo
        }
      }
    );

    return () => {
      active = false;
      unsubRes();
      unsubAvail();
    };
  }, [authReady, isAdmin]);

  async function handleLoadMoreReservations(): Promise<void> {
    if (!hasMoreReservations || loadingMoreRef.current) return;
    const cursor = nextResCursorRef.current ?? livePageCursorRef.current;
    if (!cursor) return;
    loadingMoreRef.current = true;
    setIsLoadingMoreReservations(true);
    try {
      const page = await fetchReservationsPage({
        pageSize: RESERVATIONS_PAGE_SIZE,
        cursor,
      });
      nextResCursorRef.current = page.lastCursor;
      setHasMoreReservations(page.hasMore);
      if (page.items.length > 0) {
        setOlderReservations((prev) => mergeReservationsSources(page.items, prev, deletedRefsRef.current));
      }
      if (!page.hasMore) {
        const mergedLen = mergeReservationsSources(
          liveReservations,
          mergeReservationsSources(page.items, olderReservations, deletedRefsRef.current),
          deletedRefsRef.current
        ).length;
        setTotalReservationsCount(mergedLen);
      }
    } catch {
      setReservationsSyncError(
        langRef.current === 'ar'
          ? 'تعذّر تحميل دفعة الحجوزات التالية من Firestore. يرجى المحاولة مجدداً.'
          : 'Failed to load the next page of reservations from Firestore. Please retry.'
      );
    } finally {
      loadingMoreRef.current = false;
      setIsLoadingMoreReservations(false);
    }
  }

  async function handleLoadAllReservations(): Promise<void> {
    if (!hasMoreReservations || loadingMoreRef.current) return;
    const startCursor = nextResCursorRef.current ?? livePageCursorRef.current;
    if (!startCursor) return;
    loadingMoreRef.current = true;
    setIsLoadingMoreReservations(true);
    try {
      const result = await fetchAllReservationsPaginated({
        pageSize: RESERVATIONS_PAGE_SIZE,
        startCursor,
        initialItems: olderReservations,
        onProgress: (loaded) => {
          setOlderReservations(loaded.filter((r) => !deletedRefsRef.current.has(r.ref)));
        },
      });
      nextResCursorRef.current = result.lastCursor;
      setHasMoreReservations(result.truncated);
      setOlderReservations(result.reservations.filter((r) => !deletedRefsRef.current.has(r.ref)));
      if (!result.truncated) {
        const mergedCount = mergeReservationsSources(
          liveReservations,
          result.reservations,
          deletedRefsRef.current
        ).length;
        setTotalReservationsCount(mergedCount);
      }
    } catch {
      setReservationsSyncError(
        langRef.current === 'ar'
          ? 'تعذّر تحميل جميع الحجوزات من Firestore. يرجى التحقق من الاتصال والمحاولة مجدداً.'
          : 'Failed to load all reservations from Firestore. Please check your connection and retry.'
      );
    } finally {
      loadingMoreRef.current = false;
      setIsLoadingMoreReservations(false);
    }
  }

  const reservations = useMemo<AdminReservation[]>(() => {
    return rawReservations.map((r) => {
      const fromDoc = r.aptNumbers && r.aptNumbers.length > 0 ? r.aptNumbers : undefined;
      const fromAvail = availabilityAptMap[r.ref];
      const mergedApts = normalizeAptNumbers(r.aptNumber, fromDoc ?? fromAvail);
      return {
        ...r,
        aptNumber: mergedApts[0],
        aptNumbers: mergedApts,
        apartmentsCount: Math.max(mergedApts.length, r.apartmentsCount || 1),
      };
    });
  }, [rawReservations, availabilityAptMap]);

  function patchLocalReservation(
    ref: string,
    updater: (r: AdminReservation) => AdminReservation
  ) {
    setLiveReservations((prev) => (prev.some((r) => r.ref === ref) ? prev.map((r) => (r.ref === ref ? updater(r) : r)) : prev));
    setOlderReservations((prev) => (prev.some((r) => r.ref === ref) ? prev.map((r) => (r.ref === ref ? updater(r) : r)) : prev));
  }

  async function handleUpdateReservationStatus(
    ref: string,
    status: ReservationStatus
  ): Promise<ReservationMutationResult> {
    const existing = rawReservations.find((r) => r.ref === ref);
    if (existing && existing.status === status) return { ok: true };
    if (inFlightRefs.current.has(ref)) {
      return {
        ok: false,
        errorAr: 'هناك عملية قيد الحفظ لهذا الحجز حالياً، يرجى الانتظار.',
        errorEn: 'Another update is currently saving for this booking. Please wait.',
      };
    }

    const previousStatus = existing?.status;
    inFlightRefs.current.add(ref);
    try {
      await updateReservationStatusCloud(ref, status);
      if (existing) {
        patchLocalReservation(ref, (r) => ({ ...r, status }));
      }
      return { ok: true };
    } catch (err) {
      if (previousStatus) {
        patchLocalReservation(ref, (r) => ({ ...r, status: previousStatus }));
      }
      return toReservationMutationError(err, 'status');
    } finally {
      inFlightRefs.current.delete(ref);
    }
  }

  async function handleUpdateReservationPayment(
    ref: string,
    payment: PaymentStatus
  ): Promise<ReservationMutationResult> {
    const existing = rawReservations.find((r) => r.ref === ref);
    if (existing && existing.payment === payment) return { ok: true };
    if (inFlightRefs.current.has(ref)) {
      return {
        ok: false,
        errorAr: 'هناك عملية قيد الحفظ لهذا الحجز حالياً، يرجى الانتظار.',
        errorEn: 'Another update is currently saving for this booking. Please wait.',
      };
    }

    const previousPayment = existing?.payment;
    inFlightRefs.current.add(ref);
    try {
      await updateReservationPaymentCloud(ref, payment);
      if (existing) {
        patchLocalReservation(ref, (r) => ({ ...r, payment }));
      }
      return { ok: true };
    } catch (err) {
      if (previousPayment) {
        patchLocalReservation(ref, (r) => ({ ...r, payment: previousPayment }));
      }
      return toReservationMutationError(err, 'payment');
    } finally {
      inFlightRefs.current.delete(ref);
    }
  }

  async function handleSaveReservation(
    saved: AdminReservation,
    mode?: 'create' | 'edit'
  ): Promise<ReservationMutationResult> {
    const resolvedApts = normalizeAptNumbers(saved.aptNumber, saved.aptNumbers);
    const normalizedBooking: AdminReservation = {
      ...saved,
      aptNumber: resolvedApts[0],
      aptNumbers: resolvedApts,
      apartmentsCount: resolvedApts.length,
    };

    const ref = normalizedBooking.ref;
    if (inFlightRefs.current.has(ref)) {
      return {
        ok: false,
        errorAr: 'هناك عملية قيد الحفظ لهذا الحجز حالياً، يرجى الانتظار.',
        errorEn: 'Another update is currently saving for this booking. Please wait.',
      };
    }

    const previousRecord = rawReservations.find((r) => r.ref === ref);
    const exists =
      mode === 'edit' ? true : mode === 'create' ? false : Boolean(previousRecord);
    const previousAvail = availabilityAptMap[ref];

    inFlightRefs.current.add(ref);
    try {
      if (exists) {
        await updateReservationAdmin(normalizedBooking, resolvedApts);
        patchLocalReservation(ref, () => normalizedBooking);
        setLiveAvailMap((prev) => ({
          ...prev,
          [ref]: resolvedApts,
        }));
        return { ok: true };
      }

      const createResult = await createAtomicBooking(normalizedBooking, resolvedApts);
      deletedRefsRef.current.delete(ref);
      setLiveReservations((prev) => {
        if (prev.some((r) => r.ref === ref)) {
          return prev.map((r) => (r.ref === ref ? normalizedBooking : r));
        }
        return sortReservationsNewestFirst([
          { ...normalizedBooking, serverCreatedAtMs: Date.now() },
          ...prev,
        ]);
      });
      setTotalReservationsCount((prev) => (prev === null ? null : prev + 1));
      setLiveAvailMap((prev) => ({
        ...prev,
        [ref]: resolvedApts,
      }));
      return {
        ok: true,
        concurrentConflictAptNumbers: createResult.concurrentConflictAptNumbers,
      };
    } catch (err) {
      if (exists && previousRecord) {
        patchLocalReservation(ref, () => previousRecord);
      } else if (!exists) {
        setLiveReservations((prev) => prev.filter((r) => r.ref !== ref));
      }
      setLiveAvailMap((prev) => {
        const next = { ...prev };
        if (previousAvail) {
          next[ref] = previousAvail;
        } else {
          delete next[ref];
        }
        return next;
      });
      return toReservationMutationError(err, 'save');
    } finally {
      inFlightRefs.current.delete(ref);
    }
  }

  async function handleDeleteReservation(ref: string): Promise<ReservationMutationResult> {
    if (inFlightRefs.current.has(ref)) {
      return {
        ok: false,
        errorAr: 'هناك عملية قيد الحفظ لهذا الحجز حالياً، يرجى الانتظار.',
        errorEn: 'Another update is currently saving for this booking. Please wait.',
      };
    }

    const previousRecord = rawReservations.find((r) => r.ref === ref);
    const previousAvail = availabilityAptMap[ref];

    inFlightRefs.current.add(ref);
    try {
      await deleteReservationCloud(ref);
      deletedRefsRef.current.add(ref);
      setLiveReservations((prev) => prev.filter((r) => r.ref !== ref));
      setOlderReservations((prev) => prev.filter((r) => r.ref !== ref));
      setTotalReservationsCount((prev) => (prev === null ? null : Math.max(0, prev - 1)));
      setLiveAvailMap((prev) => {
        const next = { ...prev };
        delete next[ref];
        return next;
      });
      setPagedAvailMap((prev) => {
        const next = { ...prev };
        delete next[ref];
        return next;
      });
      return { ok: true };
    } catch (err) {
      // Ensure the deleted target stays intact in UI when deletion fails.
      deletedRefsRef.current.delete(ref);
      if (previousRecord) {
        setLiveReservations((prev) => {
          if (prev.some((r) => r.ref === ref)) return prev;
          return sortReservationsNewestFirst([previousRecord, ...prev]);
        });
      }
      if (previousAvail) {
        setLiveAvailMap((prev) => ({
          ...prev,
          [ref]: previousAvail,
        }));
      }
      return toReservationMutationError(err, 'delete');
    } finally {
      inFlightRefs.current.delete(ref);
    }
  }

  const needsInitialCloudSeed =
    authReady &&
    isAdmin &&
    (!isCloudSynced ||
      contentSyncError ||
      facilitiesSyncError ||
      !hasCloudApartments ||
      !hasCloudCategories ||
      offersSyncError ||
      periodRulesSyncError);

  async function handleSeedAllToCloud() {
    if (cloudActionState === 'syncing') return;
    setCloudActionState('syncing');
    setCloudActionError(null);
    try {
      await syncSiteConfigToCloud();
      await seedApartmentsToCloud();
      await seedPeriodRulesToCloud();
      setCloudActionState('done');
    } catch (err) {
      setCloudActionState('error');
      const code = err instanceof Error ? err.message : '';
      if (code === LOCAL_DATA_IMAGE_ERROR || code === LOCAL_FACILITY_DATA_IMAGE_ERROR) {
        setCloudActionError(
          lang === 'ar'
            ? 'تعذّرت المزامنة لوجود صور محلية غير مرفوعة (data:image/ أو blob:) في إحدى الشقق أو المرافق. استبدلها سحابياً أولاً ثم أعد المحاولة.'
            : 'Sync blocked: an un-uploaded local image was found in apartments or facilities. Replace it with a cloud image first, then retry.'
        );
      } else if (
        code === IMAGE_URL_TOO_LONG_ERROR ||
        code === FACILITY_IMAGE_URL_TOO_LONG_ERROR
      ) {
        setCloudActionError(
          lang === 'ar'
            ? 'تعذّرت المزامنة لأن أحد روابط الصور يتجاوز 1000 حرف. استبدل الصورة وارفعها مجدداً.'
            : 'Sync blocked: an image URL exceeds 1000 characters. Replace and re-upload it.'
        );
      } else if (code === INVALID_FACILITY_IMAGE_URL_ERROR) {
        setCloudActionError(
          lang === 'ar'
            ? 'تعذّرت المزامنة لوجود رابط صورة غير صالح في أحد المرافق. راجع قسم الخدمات والمرافق وأعد المحاولة.'
            : 'Sync blocked: an invalid image URL was found in facilities. Fix it in Services & Facilities and retry.'
        );
      } else {
        setCloudActionError(
          lang === 'ar'
            ? 'تعذّر إكمال المزامنة السحابية. تحقّق من الاتصال والصلاحيات وحاول مجدداً.'
            : 'Failed to complete cloud sync. Check your connection and permissions, then retry.'
        );
      }
    }
  }

  async function handleSignOut() {
    try {
      await signOutAdmin();
    } finally {
      onExit();
    }
  }

  const isAr = lang === 'ar';
  const ChevronDir = isAr ? ChevronLeft : ChevronRight;
  const activeMeta = ADMIN_NAV_ITEMS.find((n) => n.id === section) ?? ADMIN_NAV_ITEMS[0];

  function selectSection(id: AdminSectionId) {
    setSection(id);
    setIsDrawerOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openBankDetailsEditor() {
    setContentFocus({ section: 'shared', groupId: 'shared-bank', nonce: Date.now() });
    setSection('content');
    setIsDrawerOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function renderSidebarContent(isMobile = false) {
    return (
      <div className="flex h-full flex-col bg-white text-[#232427]">
        {/* Signature Top Accent Strip (EXACT match to Navbar.tsx drawer) */}
        <div
          className="h-1.5 w-full shrink-0"
          style={{
            background: 'linear-gradient(90deg, #D8A430 0%, #4F5055 58%, #303034 100%)',
          }}
          aria-hidden="true"
        />

        {/* Drawer / Sidebar Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#EFEBE3] px-5 py-4">
          <div className="min-w-0">
            <img
              src="/assets/aistudio/image_21a0227c.png"
              alt="Bram Hotel & Suites"
              className="h-auto w-[112px] object-contain"
            />
            <p className="mt-1 text-[11.5px] font-bold text-[#9E6D08]">
              {isAr ? 'لوحة الإدارة الفندقية' : 'Hotel Management Panel'}
            </p>
            {user?.email && (
              <p className="mt-0.5 truncate text-[10.5px] font-semibold text-[#6E6F75]" dir="ltr">
                {user.email}
              </p>
            )}
          </div>
          {isMobile && (
            <button
              type="button"
              onClick={() => setIsDrawerOpen(false)}
              aria-label={isAr ? 'إغلاق القائمة' : 'Close menu'}
              className="alsadara-menu-btn h-10 w-10 shrink-0"
            >
              <X className="h-5 w-5 text-[#EBC35F]" strokeWidth={2.2} />
            </button>
          )}
        </div>

        {/* 18 Navigation Items — EXACT Navbar Drawer Style */}
        <nav className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
          {ADMIN_NAV_GROUPS.map((grp) => {
            const items = ADMIN_NAV_ITEMS.filter((it) => it.group === grp.id);
            return (
              <div key={grp.id}>
                <p className="mb-2 px-2 text-[11px] font-extrabold tracking-wide text-[#8F6309]">
                  {isAr ? grp.ar : grp.en}
                </p>
                <ul className="space-y-1.5">
                  {items.map((item) => {
                    const Icon = SECTION_ICONS[item.id];
                    const active = item.id === section;
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => selectSection(item.id)}
                          aria-current={active ? 'page' : undefined}
                          className={`group flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-2xl border p-2.5 text-start transition-all duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C89119] ${
                            active
                              ? 'border-[#A87B1F] bg-[#414145] text-white shadow-[0_12px_24px_-14px_rgba(24,24,26,0.48)]'
                              : 'border-[#EFEBE3] bg-[#FAF8F4] text-[#3A3A3E] hover:border-[#C89119]/50 hover:bg-white hover:shadow-[0_8px_18px_-14px_rgba(24,24,26,0.22)]'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            <span
                              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl transition-colors ${
                                active
                                  ? 'bg-[#D8A430] text-[#1F1F21]'
                                  : 'bg-white text-[#414145] shadow-xs group-hover:bg-[#F7F0DF] group-hover:text-[#9E6D08]'
                              }`}
                            >
                              <Icon className="h-4 w-4" strokeWidth={2.2} />
                            </span>
                            <span
                              className={`truncate text-[13px] font-extrabold ${
                                active ? 'text-[#EBC35F]' : 'text-[#3A3A3E]'
                              }`}
                            >
                              {isAr ? item.ar : item.en}
                            </span>
                          </span>

                          <span className="flex shrink-0 items-center gap-1.5">
                            {(() => {
                              if (item.id === 'content' && isSiteConfigCloudReady && !bankStatus.isComplete) {
                                return (
                                  <span
                                    title={isAr ? 'البيانات البنكية غير مكتملة' : 'Bank details incomplete'}
                                    className={`inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-extrabold ${
                                      active
                                        ? 'bg-[#EBC35F]/20 text-[#F5DE96]'
                                        : 'border border-[#C89119] bg-[#FBF3DC] text-[#8F6309]'
                                    }`}
                                  >
                                    {isAr ? 'بنك!' : '!'}
                                  </span>
                                );
                              }
                              const badgeCount =
                                item.id === 'reservations'
                                  ? (totalReservationsCount ?? reservations.length)
                                  : item.id === 'content'
                                    ? modifiedCount > 0
                                      ? modifiedCount
                                      : undefined
                                    : item.badge;
                              if (!badgeCount) return null;
                              return (
                                <span
                                  className={`inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-extrabold tabular-nums ${
                                    active
                                      ? 'bg-[#EBC35F]/20 text-[#F5DE96]'
                                      : 'border border-[#C89119]/45 bg-[#FBF3DC] text-[#8F6309]'
                                  }`}
                                >
                                  {badgeCount}
                                </span>
                              );
                            })()}
                            <ChevronDir
                              className={`h-3.5 w-3.5 transition-transform duration-150 ${
                                active
                                  ? 'text-[#EBC35F]'
                                  : 'text-[#4F5055]/35 group-hover:text-[#9E6D08]'
                              }`}
                              strokeWidth={2.4}
                            />
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </nav>

        {/* Drawer / Sidebar Footer */}
        <div className="shrink-0 space-y-2 border-t border-[#EFEBE3] bg-[#FAF8F4] px-4 py-4">
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="alsadara-book-btn h-[46px] w-full gap-2 px-5"
          >
            <LogOut className="h-4 w-4 text-[#1B1B1D]" strokeWidth={2.5} />
            <span className="whitespace-nowrap text-[14px] font-extrabold text-[#1B1B1D]">
              {isAr ? 'العودة للموقع العام' : 'Back to Public Site'}
            </span>
          </button>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="inline-flex h-[40px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[#D7D1C5] bg-white px-4 text-[12px] font-bold text-[#6E3B3F] transition-colors hover:border-[#C93B47] hover:bg-[#FDF0F1]"
          >
            <LogOut className="h-3.5 w-3.5" strokeWidth={2.2} />
            <span>{isAr ? 'تسجيل الخروج' : 'Sign Out'}</span>
          </button>
          <p className="pt-0.5 text-center text-[11px] font-semibold text-[#4F5055]/60">
            {isAr ? 'برام 2027' : 'Bram 2027'}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      dir={isAr ? 'rtl' : 'ltr'}
      className="min-h-screen w-full overflow-x-clip bg-white text-[#232427]"
      style={{
        fontFamily: isAr
          ? '"Cairo", system-ui, -apple-system, sans-serif'
          : '"Inter", system-ui, -apple-system, sans-serif',
      }}
    >
      {/* 1. EXACT BRAM FLOATING CAPSULE TOP HEADER */}
      <header className="alsadara-nav-wrapper" dir="rtl">
        <div className="alsadara-nav-capsule !max-w-[1360px]">
          <div className="alsadara-nav-glow" aria-hidden="true" />

          {/* Ivory showcase wing + antique-gold dividing arc (EXACT match to public Navbar) */}
          <div className="alsadara-edge-accent" aria-hidden="true">
            <div className="absolute inset-y-0 right-0 w-[86px] bg-gradient-to-b from-white via-[#FAF7F1] to-[#F2ECE0] sm:w-[110px] md:w-[134px] lg:w-[158px]" />
            <div className="absolute inset-y-0 right-[82px] flex justify-end sm:right-[106px] md:right-[130px] lg:right-[154px]">
              <AdminCapsuleArc />
            </div>
          </div>

          <div className="relative z-10 flex h-full w-full items-center justify-between pr-3.5 pl-1.5 sm:pr-4 sm:pl-2.5 md:pr-5 md:pl-3 lg:pr-7 lg:pl-3.5">
            {/* Far Right — Official Bram Logo on Ivory Wing */}
            <button
              type="button"
              onClick={() => selectSection('dashboard')}
              className="flex shrink-0 cursor-pointer items-center rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C89119]"
              aria-label="برام للشقق الفندقية — لوحة الإدارة"
            >
              <img
                src="/assets/aistudio/image_21a0227c.png"
                alt="Bram Hotel & Suites"
                className="h-auto w-[80px] -translate-y-[2px] object-contain select-none sm:w-[98px] md:w-[114px] lg:w-[132px]"
              />
            </button>

            {/* Controls inside Gunmetal Capsule */}
            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5 md:gap-3.5">
              {/* Admin Badge (desktop/tablet) */}
              <span className="hidden items-center gap-1.5 rounded-full border border-[#C89119]/65 bg-[#3A3B3F]/88 px-3.5 py-1.5 text-[11.5px] font-bold text-[#F2D785] md:inline-flex">
                <ShieldCheck className="h-3.5 w-3.5 text-[#EBC35F]" />
                <span>{isAr ? 'لوحة الإدارة' : 'Admin Panel'}</span>
              </span>

              {/* Language Switcher Pill matching Navbar */}
              <button
                type="button"
                onClick={() => setLang((l) => (l === 'ar' ? 'en' : 'ar'))}
                className="inline-flex h-[32px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[#C89119]/65 bg-[#3A3B3F]/88 px-2.5 text-[11px] font-bold text-[#F4EFE6] transition-colors hover:border-[#EBC35F] hover:text-[#F2D785] sm:h-[36px] sm:px-3.5 sm:text-[12px] md:h-[40px] lg:h-[44px]"
              >
                <Globe className="h-3.5 w-3.5 text-[#EBC35F]" strokeWidth={2} />
                <span>{isAr ? 'EN' : 'AR'}</span>
              </button>

              {/* Exit Gold Pill matching Navbar "احجز الآن" */}
              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="alsadara-book-btn h-[32px] shrink-0 gap-1.5 px-3 whitespace-nowrap sm:h-[36px] sm:px-4 md:h-[40px] md:px-5 lg:h-[44px]"
              >
                <LogOut className="h-3.5 w-3.5 text-[#1B1B1D]" strokeWidth={2.5} />
                <span className="text-[11px] font-extrabold text-[#1B1B1D] sm:text-[12.5px] md:text-[13.5px]">
                  {isAr ? 'الموقع العام' : 'Public Site'}
                </span>
              </button>

              {/* Circular Gunmetal & Gold Hamburger Button matching Navbar */}
              <button
                type="button"
                onClick={() => setIsDrawerOpen(true)}
                aria-label={isAr ? 'فتح أقسام الإدارة' : 'Open admin menu'}
                className="alsadara-menu-btn h-[32px] w-[32px] shrink-0 sm:h-[38px] sm:w-[38px] md:h-[40px] md:w-[40px] lg:hidden"
              >
                <span className="flex flex-col items-center justify-center gap-[3px]" aria-hidden="true">
                  <span className="block h-[2px] w-[13px] rounded-full bg-[#EBC35F]" />
                  <span className="block h-[2px] w-[13px] rounded-full bg-[#EBC35F]" />
                  <span className="block h-[2px] w-[13px] rounded-full bg-[#EBC35F]" />
                </span>
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* 2. BODY: Architectural Sidebar + Pure White Workspace */}
      <div className="mx-auto flex w-full max-w-[1400px] items-start gap-6 px-3 pt-6 pb-12 sm:px-6 sm:pt-8 lg:px-8">
        {/* Desktop Rounded Sidebar Frame matching Bram's border-2 #C6C0B4 signature */}
        <aside className="sticky top-[104px] hidden h-[calc(100vh-124px)] w-[280px] shrink-0 overflow-hidden rounded-3xl border-2 border-[#C6C0B4] bg-white shadow-[0_18px_40px_-24px_rgba(35,36,39,0.28)] lg:block">
          {renderSidebarContent(false)}
        </aside>

        {/* Mobile Drawer Sidebar */}
        {isDrawerOpen && (
          <div className="fixed inset-0 z-[150] lg:hidden" role="dialog" aria-modal="true">
            <div
              className="fixed inset-0 bg-[#1F1F21]/55 backdrop-blur-[2px]"
              onClick={() => setIsDrawerOpen(false)}
            />
            <aside className="fixed inset-y-0 start-0 z-10 flex w-[min(320px,86vw)] flex-col overflow-hidden border-e-2 border-[#C6C0B4] bg-white shadow-2xl">
              {renderSidebarContent(true)}
            </aside>
          </div>
        )}

        {/* Main Content Workspace on Pure White Canvas */}
        <main className="min-w-0 flex-1">
          {/* Signature Centered / Editorial Page Header (exact HomePage/BookingPage feel) */}
          <div className="mb-5 flex flex-col items-center rounded-3xl border-2 border-[#C6C0B4] bg-[#FAF9F6] px-4 py-5 text-center sm:mb-7 sm:px-6 sm:py-7">
            <p className="text-[12.5px] font-bold tracking-wide text-[#8F6309]">
              {isAr ? 'برام للشقق الفندقية' : 'Bram Hotel & Suites'}
            </p>
            <h1
              className="mt-1.5 font-bold tracking-tight text-[#232427]"
              style={{
                fontSize: 'clamp(1.45rem, 2.8vw, 2.3rem)',
                lineHeight: isAr ? 1.3 : 1.18,
              }}
            >
              {isAr ? activeMeta.ar : activeMeta.en}
            </h1>
            <span
              aria-hidden="true"
              className="mt-3 h-[2px] w-20 rounded-full bg-gradient-to-r from-transparent via-[#BD7F01] to-transparent"
            />
            <p className="mt-3 max-w-[600px] text-[12.5px] font-semibold leading-relaxed text-[#55565C] sm:text-[13.5px]">
              {isAr
                ? 'تابع تفاصيل شققك، وأدر تقارير الحجوزات والخدمات بكل سهولة من مكان واحد.'
                : 'Track your apartments, and manage booking reports and services effortlessly from one place.'}
            </p>
          </div>

          {(needsInitialCloudSeed || cloudActionState === 'done') && (
            <div className="mb-5 rounded-2xl border-2 border-[#C89119] bg-[#FBF3DC] p-4 sm:mb-6 sm:rounded-3xl sm:p-5">
              <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
                <div className="flex items-start gap-3">
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#C89119] bg-white text-[#8F6309]">
                    {cloudActionState === 'done' ? (
                      <CheckCircle2 className="h-5 w-5 text-[#2F8046]" strokeWidth={2.4} />
                    ) : (
                      <CloudUpload className="h-5 w-5" strokeWidth={2.3} />
                    )}
                  </span>
                  <div>
                    <p className="text-[14px] font-extrabold text-[#232427]">
                      {cloudActionState === 'done'
                        ? isAr
                          ? 'تمت مزامنة البيانات الأولية مع السحابة بنجاح'
                          : 'Initial data synced to cloud successfully'
                        : isAr
                          ? 'مزامنة البيانات الأولية مع السحابة (مرة واحدة)'
                          : 'One-time initial cloud sync'}
                    </p>
                    <p className="mt-0.5 text-[12.5px] font-semibold leading-relaxed text-[#5C4005]">
                      {cloudActionState === 'done'
                        ? isAr
                          ? 'جميع الشقق والفئات وأسعار الفترات والإغلاق والمرافق أصبحت محفوظة ومزامَنة فورياً عبر Firebase.'
                          : 'All apartments, categories, period pricing, closures, and facilities are live-synced in Firebase.'
                        : isAr
                          ? 'ارفع جميع الشقق (77) والفئات وقواعد أسعار الفترات والإغلاق والمرافق إلى قاعدة بيانات Firebase لتظهر لجميع الزوار فورياً. (الكوبونات لا تُنشأ تلقائياً.)'
                          : 'Upload all 77 apartments, categories, period rules, and facilities to Firebase so visitors see live data. (Coupons are never auto-seeded.)'}
                    </p>
                    {cloudActionError && (
                      <p className="mt-1.5 flex items-center gap-1.5 text-[12px] font-bold text-[#8F212B]">
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                        <span>{cloudActionError}</span>
                      </p>
                    )}
                  </div>
                </div>

                {needsInitialCloudSeed && (
                  <button
                    type="button"
                    onClick={() => void handleSeedAllToCloud()}
                    disabled={cloudActionState === 'syncing'}
                    className="inline-flex min-h-[44px] w-full shrink-0 cursor-pointer items-center justify-center gap-2 rounded-full border-2 border-[#8F6309] bg-[linear-gradient(180deg,#E6BF5A_0%,#C89119_55%,#A27008_100%)] px-5 py-2 text-[13px] font-extrabold text-[#1B1B1D] transition-transform hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
                  >
                    {cloudActionState === 'syncing' ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>{isAr ? 'جاري الرفع...' : 'Syncing...'}</span>
                      </>
                    ) : (
                      <>
                        <CloudUpload className="h-4 w-4" strokeWidth={2.4} />
                        <span>
                          {isAr
                            ? 'رفع ومزامنة البيانات الأولية للسحابة'
                            : 'Sync Initial Data to Cloud'}
                        </span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Persistent Admin Warning when Official Bank Details Are Incomplete */}
          {isSiteConfigCloudReady && !bankStatus.isComplete && section !== 'content' && (
            <div
              role="status"
              className="mb-5 rounded-2xl border-2 border-[#C89119] bg-[#FBF3DC] p-4 sm:mb-6 sm:rounded-3xl sm:p-5"
            >
              <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
                <div className="flex items-start gap-3">
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#C89119] bg-white text-[#8F6309]">
                    <Landmark className="h-5 w-5" strokeWidth={2.2} />
                  </span>
                  <div>
                    <p className="text-[14px] font-extrabold text-[#232427]">
                      {isAr
                        ? 'البيانات البنكية غير مكتملة'
                        : 'Official bank details are incomplete'}
                    </p>
                    <p className="mt-0.5 text-[12.5px] font-semibold leading-relaxed text-[#5C4005]">
                      {isAr
                        ? `يرجى استكمال الحقول التالية في إدارة المحتوى: ${bankStatus.missingFields.map((f) => f.labelAr).join('، ')}. لا يتم عرض أي بيانات بنكية وهمية للضيوف أو داخل عقود PDF.`
                        : `Please complete these fields in Website Content: ${bankStatus.missingFields.map((f) => f.labelEn).join(', ')}. No placeholder bank details are shown to guests or in PDF contracts.`}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={openBankDetailsEditor}
                  className="inline-flex min-h-[42px] w-full shrink-0 cursor-pointer items-center justify-center gap-2 rounded-full border-2 border-[#8F6309] bg-white px-5 py-2 text-[12.5px] font-extrabold text-[#8F6309] transition-colors hover:bg-[#F5E7C1] sm:w-auto"
                >
                  <FileEdit className="h-4 w-4" strokeWidth={2.3} />
                  <span>{isAr ? 'إكمال البيانات البنكية' : 'Complete Bank Details'}</span>
                </button>
              </div>
            </div>
          )}

          <AdminViews
            section={section}
            lang={lang}
            reservations={reservations}
            totalReservationsCount={totalReservationsCount}
            hasMoreReservations={hasMoreReservations}
            isLoadingMoreReservations={isLoadingMoreReservations}
            onLoadMoreReservations={handleLoadMoreReservations}
            onLoadAllReservations={handleLoadAllReservations}
            availabilityAptMap={availabilityAptMap}
            reservationsSyncError={reservationsSyncError}
            focusContentSection={contentFocus}
            onSelectSection={selectSection}
            onPreviewSite={onPreviewSite}
            onUpdateReservationStatus={handleUpdateReservationStatus}
            onUpdateReservationPayment={handleUpdateReservationPayment}
            onSaveReservation={handleSaveReservation}
            onDeleteReservation={handleDeleteReservation}
            onSignOut={handleSignOut}
          />

          {/* Clean Bram Admin Footer */}
          <footer className="mt-8 rounded-2xl border-2 border-[#C6C0B4] bg-[#FAF9F6] px-5 py-4 text-center text-[12px] font-bold text-[#55565C]">
            {content[lang].footer.copyright}
          </footer>
        </main>
      </div>
    </div>
  );
}

export default AdminPanel;
