import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  Edit3,
  Eye,
  FileCheck2,
  FileText,
  Loader2,
  MessageCircle,
  Phone,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  User,
  Users,
  X,
} from 'lucide-react';
import {
  type AdminLang,
  type AdminReservation,
  type PaymentStatus,
  type ReservationStatus,
} from '../../data/adminMockData';
import { useSiteContent } from '../../context/SiteContentContext';
import { downloadBramContractPDF } from '../../utils/bramContractPdf';
import {
  normalizeAptNumbers,
  type ReservationMutationResult,
} from '../../utils/firestoreSync';
import {
  BookingDetailsModal,
  BramDropdownSelect,
  ContractLoadingOverlay,
  DeleteBookingModal,
  EditBookingModal,
  PAYMENT_STATUS_META,
  RES_STATUS_META,
  buildWhatsAppHref,
  formatApartmentsCount,
  formatAptNumbersInline,
} from './AdminReservationModals';

export interface AdminReservationsViewProps {
  reservations: AdminReservation[];
  totalReservationsCount?: number | null;
  hasMoreReservations?: boolean;
  isLoadingMoreReservations?: boolean;
  onLoadMoreReservations?: () => Promise<void>;
  onLoadAllReservations?: () => Promise<void>;
  reservationsSyncError?: string | null;
  lang: AdminLang;
  onUpdateStatus: (
    ref: string,
    status: ReservationStatus
  ) => Promise<ReservationMutationResult>;
  onUpdatePayment: (
    ref: string,
    payment: PaymentStatus
  ) => Promise<ReservationMutationResult>;
  onSaveReservation: (saved: AdminReservation) => Promise<ReservationMutationResult>;
  onDeleteReservation: (ref: string) => Promise<ReservationMutationResult>;
}

const OUTER_BOX =
  'rounded-2xl border-2 border-[#C6C0B4] bg-[#FAF9F6] p-3.5 sm:rounded-3xl sm:p-6';
const INNER_CARD = 'rounded-2xl border-2 border-[#C6C0B4] bg-white';
const GOLD_BTN =
  'inline-flex min-h-[42px] cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full border-2 border-[#8F6309] bg-[linear-gradient(180deg,#E6BF5A_0%,#C89119_55%,#A27008_100%)] px-5 py-1.5 text-[13px] font-bold text-[#1B1B1D] shadow-[0_8px_20px_-10px_rgba(166,114,10,0.45)] transition-transform duration-150 hover:-translate-y-0.5 active:scale-[0.985]';
const WHITE_BTN =
  'inline-flex min-h-[42px] cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full border-2 border-[#C6C0B4] bg-white px-4 py-1.5 text-[12.5px] font-bold text-[#232427] transition-colors hover:border-[#8F6309] hover:bg-[#FAF9F6]';

export function AdminReservationsView({
  reservations,
  totalReservationsCount = null,
  hasMoreReservations = false,
  isLoadingMoreReservations = false,
  onLoadMoreReservations,
  onLoadAllReservations,
  reservationsSyncError = null,
  lang,
  onUpdateStatus,
  onUpdatePayment,
  onSaveReservation,
  onDeleteReservation,
}: AdminReservationsViewProps) {
  const isAr = lang === 'ar';
  const { content } = useSiteContent();

  const [statusFilter, setStatusFilter] = useState<'all' | ReservationStatus>('all');
  const [paymentFilter, setPaymentFilter] = useState<'all' | PaymentStatus>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const autoLoadTriggeredRef = useRef(false);

  // Ensure search and filters always run against the complete Firestore dataset.
  useEffect(() => {
    const isFiltering =
      searchQuery.trim().length > 0 || statusFilter !== 'all' || paymentFilter !== 'all';
    if (!isFiltering) {
      autoLoadTriggeredRef.current = false;
      return;
    }
    if (
      hasMoreReservations &&
      !isLoadingMoreReservations &&
      onLoadAllReservations &&
      !autoLoadTriggeredRef.current
    ) {
      autoLoadTriggeredRef.current = true;
      void onLoadAllReservations();
    }
  }, [
    searchQuery,
    statusFilter,
    paymentFilter,
    hasMoreReservations,
    isLoadingMoreReservations,
    onLoadAllReservations,
  ]);

  const [detailsBooking, setDetailsBooking] = useState<AdminReservation | null>(null);
  const [detailsActionError, setDetailsActionError] = useState<string | null>(null);
  const [editModal, setEditModal] = useState<{
    open: boolean;
    mode: 'create' | 'edit';
    booking: AdminReservation | null;
  }>({ open: false, mode: 'create', booking: null });
  const [deleteTarget, setDeleteTarget] = useState<AdminReservation | null>(null);

  // Per-reservation in-flight mutation tracker to show spinners & prevent duplicate clicks
  const [pendingByRef, setPendingByRef] = useState<
    Record<string, 'status' | 'payment' | 'delete' | 'save'>
  >({});
  const pendingRefs = useRef<Set<string>>(new Set());

  // Electronic contract PDF generation state
  const [contractLoadingRef, setContractLoadingRef] = useState<string | null>(null);

  // Filter tabs horizontal scroll bar state
  const tabsTrackRef = useRef<HTMLDivElement>(null);
  const [scrollState, setScrollState] = useState({
    canScroll: false,
    progress: 0,
    thumbRatio: 1,
  });

  const updateScrollState = useCallback(() => {
    const el = tabsTrackRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    if (maxScroll <= 2) {
      setScrollState({ canScroll: false, progress: 0, thumbRatio: 1 });
      return;
    }
    const ratio = Math.min(1, Math.max(0.22, el.clientWidth / el.scrollWidth));
    const rawProgress = Math.abs(el.scrollLeft) / maxScroll;
    setScrollState({
      canScroll: true,
      progress: Math.min(1, Math.max(0, rawProgress)),
      thumbRatio: ratio,
    });
  }, []);

  useEffect(() => {
    updateScrollState();
    window.addEventListener('resize', updateScrollState);
    return () => window.removeEventListener('resize', updateScrollState);
  }, [updateScrollState, reservations.length]);

  const nudgeTabs = (dir: 'prev' | 'next') => {
    const el = tabsTrackRef.current;
    if (!el) return;
    const step = 170;
    const delta = isAr ? (dir === 'next' ? -step : step) : dir === 'next' ? step : -step;
    el.scrollBy({ left: delta, behavior: 'smooth' });
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  function showToast(text: string, tone: 'ok' | 'err' = 'ok') {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ text, tone });
    toastTimerRef.current = window.setTimeout(
      () => {
        setToast((prev) => (prev?.text === text ? null : prev));
        toastTimerRef.current = null;
      },
      tone === 'err' ? 6000 : 3200
    );
  }

  function clearPending(ref: string) {
    pendingRefs.current.delete(ref);
    setPendingByRef((prev) => {
      if (!(ref in prev)) return prev;
      const next = { ...prev };
      delete next[ref];
      return next;
    });
  }

  function markPending(ref: string, action: 'status' | 'payment' | 'delete' | 'save') {
    pendingRefs.current.add(ref);
    setPendingByRef((prev) => ({ ...prev, [ref]: action }));
  }

  async function handleStatusUpdate(ref: string, next: ReservationStatus) {
    const current = reservations.find((r) => r.ref === ref);
    if (!current || current.status === next) return;
    if (pendingRefs.current.has(ref)) return;

    setDetailsActionError(null);
    markPending(ref, 'status');
    try {
      const res = await onUpdateStatus(ref, next);
      if (!res.ok) {
        const msg = isAr
          ? res.errorAr ||
            `لم يتم حفظ تغيير حالة الحجز ${ref} في Firestore. أُعيدت الحالة السابقة.`
          : res.errorEn ||
            `Failed to save status for ${ref} in Firestore. Previous status restored.`;
        showToast(msg, 'err');
        if (detailsBooking?.ref === ref) {
          setDetailsActionError(msg);
        }
        return;
      }
      showToast(
        isAr
          ? `تم تأكيد تحديث حالة ${ref} إلى "${RES_STATUS_META[next].ar}"`
          : `Confirmed status update for ${ref} to "${RES_STATUS_META[next].en}"`,
        'ok'
      );
    } catch {
      const msg = isAr
        ? `تعذّر حفظ حالة الحجز ${ref} في Firestore. أُعيدت الحالة السابقة.`
        : `Failed to save status for ${ref} in Firestore. Previous status restored.`;
      showToast(msg, 'err');
      if (detailsBooking?.ref === ref) {
        setDetailsActionError(msg);
      }
    } finally {
      clearPending(ref);
    }
  }

  async function handlePaymentUpdate(ref: string, next: PaymentStatus) {
    const current = reservations.find((r) => r.ref === ref);
    if (!current || current.payment === next) return;
    if (pendingRefs.current.has(ref)) return;

    setDetailsActionError(null);
    markPending(ref, 'payment');
    try {
      const res = await onUpdatePayment(ref, next);
      if (!res.ok) {
        const msg = isAr
          ? res.errorAr ||
            `لم يتم حفظ تغيير حالة الدفع للحجز ${ref} في Firestore. أُعيدت الحالة السابقة.`
          : res.errorEn ||
            `Failed to save payment status for ${ref} in Firestore. Previous status restored.`;
        showToast(msg, 'err');
        if (detailsBooking?.ref === ref) {
          setDetailsActionError(msg);
        }
        return;
      }
      showToast(
        isAr
          ? `تم تأكيد تحديث الدفع للحجز ${ref} إلى "${PAYMENT_STATUS_META[next].ar}"`
          : `Confirmed payment update for ${ref} to "${PAYMENT_STATUS_META[next].en}"`,
        'ok'
      );
    } catch {
      const msg = isAr
        ? `تعذّر حفظ حالة الدفع للحجز ${ref} في Firestore. أُعيدت الحالة السابقة.`
        : `Failed to save payment status for ${ref} in Firestore. Previous status restored.`;
      showToast(msg, 'err');
      if (detailsBooking?.ref === ref) {
        setDetailsActionError(msg);
      }
    } finally {
      clearPending(ref);
    }
  }

  async function handleSaveBooking(saved: AdminReservation): Promise<ReservationMutationResult> {
    if (pendingRefs.current.has(saved.ref)) {
      return {
        ok: false,
        errorAr: 'هناك عملية قيد الحفظ لهذا الحجز حالياً، يرجى الانتظار.',
        errorEn: 'Another operation is currently saving for this booking. Please wait.',
      };
    }

    markPending(saved.ref, 'save');
    try {
      const res = await onSaveReservation(saved);
      if (!res.ok) {
        const msg = isAr
          ? res.errorAr || 'تعذّر حفظ الحجز في Firestore. أُعيدت الواجهة للحالة السابقة.'
          : res.errorEn || 'Failed to save booking in Firestore. Previous state restored.';
        showToast(msg, 'err');
        return res;
      }
      showToast(
        editModal.mode === 'edit'
          ? isAr
            ? `تم تأكيد حفظ تعديلات الحجز ${saved.ref}`
            : `Confirmed changes to ${saved.ref}`
          : isAr
            ? `تم تأكيد إضافة الحجز ${saved.ref}`
            : `Confirmed booking ${saved.ref}`,
        'ok'
      );
      return res;
    } catch {
      const msg = isAr
        ? 'تعذّر حفظ الحجز في Firestore. لم تُحفظ التغييرات، يرجى المحاولة مجدداً.'
        : 'Failed to save booking in Firestore. Changes were not saved—please retry.';
      showToast(msg, 'err');
      return { ok: false, errorAr: msg, errorEn: msg };
    } finally {
      clearPending(saved.ref);
    }
  }

  async function handleConfirmDelete(ref: string): Promise<ReservationMutationResult> {
    if (pendingRefs.current.has(ref)) {
      return {
        ok: false,
        errorAr: 'هناك عملية قيد التنفيذ لهذا الحجز حالياً، يرجى الانتظار.',
        errorEn: 'Another operation is currently running for this booking. Please wait.',
      };
    }

    markPending(ref, 'delete');
    try {
      const res = await onDeleteReservation(ref);
      if (!res.ok) {
        const msg = isAr
          ? res.errorAr || `لم يُحذف الحجز ${ref} من Firestore. أُبقي السجل كما هو.`
          : res.errorEn || `Booking ${ref} was not deleted from Firestore. Record kept intact.`;
        showToast(msg, 'err');
        return res;
      }
      if (detailsBooking?.ref === ref) {
        setDetailsBooking(null);
        setDetailsActionError(null);
      }
      setDeleteTarget(null);
      showToast(
        isAr ? `تم تأكيد حذف الحجز ${ref}` : `Confirmed deletion of ${ref}`,
        'ok'
      );
      return res;
    } catch {
      const msg = isAr
        ? `تعذّر حذف الحجز ${ref} من Firestore. أُبقي السجل كما هو.`
        : `Failed to delete ${ref} from Firestore. Record kept intact.`;
      showToast(msg, 'err');
      return { ok: false, errorAr: msg, errorEn: msg };
    } finally {
      clearPending(ref);
    }
  }

  async function handleGenerateContract(booking: AdminReservation) {
    if (contractLoadingRef) return;
    setContractLoadingRef(booking.ref);
    try {
      const addressRows = content.ar.location.addressCard.rows ?? [];
      const checkInRow = addressRows.find((row) => row.label.includes('دخول'));
      const checkOutRow = addressRows.find((row) => row.label.includes('مغادرة'));
      const livePhones = [content.shared.phone1Local, content.shared.phone2Local]
        .map((p) => p.trim())
        .filter(Boolean)
        .join('  |  ');

      await downloadBramContractPDF(booking, {
        brandNameAr: content.shared.brandNameAr?.trim() || undefined,
        brandNameEn: content.shared.brandNameEn?.trim() || undefined,
        addressAr: content.ar.location.addressText?.trim() || undefined,
        phone: livePhones || undefined,
        email: content.shared.email?.trim() || undefined,
        bankNameAr: content.shared.bankNameAr?.trim() || undefined,
        bankBeneficiary: content.shared.bankBeneficiaryAr?.trim() || undefined,
        bankAccount: content.shared.bankAccount?.trim() || undefined,
        bankIban: content.shared.bankIban?.trim() || undefined,
        checkInTime: checkInRow?.value?.trim() || undefined,
        checkOutTime: checkOutRow?.value?.trim() || undefined,
      });
      showToast(
        isAr
          ? `تم إنشاء وتنزيل العقد الإلكتروني للحجز ${booking.ref}`
          : `Contract PDF downloaded for ${booking.ref}`,
        'ok'
      );
    } catch {
      showToast(
        isAr
          ? 'تعذّر تجهيز ملف العقد حالياً، يرجى المحاولة مجدداً.'
          : 'Failed to generate contract PDF. Please try again.',
        'err'
      );
    } finally {
      setContractLoadingRef(null);
    }
  }

  const liveStats = useMemo(() => {
    const total = totalReservationsCount ?? reservations.length;
    const confirmed = reservations.filter((r) => r.status === 'confirmed').length;
    const pending = reservations.filter((r) => r.status === 'pending').length;
    const checkedIn = reservations.filter((r) => r.status === 'checked_in').length;
    const revenue = reservations
      .filter((r) => r.status !== 'cancelled')
      .reduce((sum, r) => sum + r.total, 0);
    return { total, confirmed, pending, checkedIn, revenue };
  }, [reservations, totalReservationsCount]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return reservations.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (paymentFilter !== 'all' && r.payment !== paymentFilter) return false;
      if (!q) return true;
      return (
        r.ref.toLowerCase().includes(q) ||
        r.guestAr.toLowerCase().includes(q) ||
        r.guestEn.toLowerCase().includes(q) ||
        r.phone.toLowerCase().includes(q) ||
        r.idNumber.toLowerCase().includes(q) ||
        r.apt.toLowerCase().includes(q) ||
        r.aptEn.toLowerCase().includes(q) ||
        String(r.aptNumber).includes(q) ||
        (r.aptNumbers?.some((n) => String(n).includes(q)) ?? false)
      );
    });
  }, [reservations, statusFilter, paymentFilter, searchQuery]);

  // Keep open details modal synced with live updates
  const syncedDetails = detailsBooking
    ? reservations.find((r) => r.ref === detailsBooking.ref) ?? null
    : null;

  const tabs: { id: 'all' | ReservationStatus; ar: string; en: string; count: number }[] = [
    { id: 'all', ar: 'الكل', en: 'All', count: totalReservationsCount ?? reservations.length },
    {
      id: 'pending',
      ar: 'بانتظار التأكيد',
      en: 'Pending',
      count: reservations.filter((r) => r.status === 'pending').length,
    },
    {
      id: 'confirmed',
      ar: 'مؤكد',
      en: 'Confirmed',
      count: reservations.filter((r) => r.status === 'confirmed').length,
    },
    {
      id: 'checked_in',
      ar: 'مقيم',
      en: 'Checked In',
      count: reservations.filter((r) => r.status === 'checked_in').length,
    },
    {
      id: 'checked_out',
      ar: 'مكتمل',
      en: 'Completed',
      count: reservations.filter((r) => r.status === 'checked_out').length,
    },
    {
      id: 'cancelled',
      ar: 'ملغى',
      en: 'Cancelled',
      count: reservations.filter((r) => r.status === 'cancelled').length,
    },
  ];

  const PrevIcon = isAr ? ChevronRight : ChevronLeft;
  const NextIcon = isAr ? ChevronLeft : ChevronRight;

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Live Feedback Toast */}
      {toast && (
        <div
          role={toast.tone === 'err' ? 'alert' : 'status'}
          aria-live={toast.tone === 'err' ? 'assertive' : 'polite'}
          className={`fixed bottom-6 left-1/2 z-[210] flex max-w-[92vw] -translate-x-1/2 items-center gap-2 rounded-2xl border-2 px-4 py-2.5 text-[12.5px] font-bold shadow-[0_14px_30px_-12px_rgba(35,36,39,0.3)] ${
            toast.tone === 'err'
              ? 'border-[#DA8A91] bg-[#FDEAEB] text-[#8F212B]'
              : 'border-[#79BE8C] bg-[#EBF7EE] text-[#165528]'
          }`}
        >
          {toast.tone === 'err' ? (
            <AlertCircle className="h-4 w-4 shrink-0" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          )}
          <span className="leading-snug">{toast.text}</span>
          {toast.tone === 'err' && (
            <button
              type="button"
              onClick={() => setToast(null)}
              aria-label={isAr ? 'إغلاق التنبيه' : 'Dismiss alert'}
              className="ms-1 inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#8F212B] hover:bg-[#FAD6D9]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Firestore Listener Sync Error Banner */}
      {reservationsSyncError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-2xl border-2 border-[#DA8A91] bg-[#FDEAEB] px-4 py-3 text-[12.5px] font-bold leading-relaxed text-[#8F212B]"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{reservationsSyncError}</span>
        </div>
      )}

      {/* Cursor Pagination Banner — never silently truncate past 200 bookings */}
      {(hasMoreReservations || isLoadingMoreReservations) && (
        <div
          role="status"
          className="flex flex-col items-start justify-between gap-3 rounded-2xl border-2 border-[#C89119] bg-[#FBF3DC] px-4 py-3 sm:flex-row sm:items-center"
        >
          <div className="flex items-start gap-2.5 text-[12.5px] font-bold leading-relaxed text-[#5C4005]">
            {isLoadingMoreReservations ? (
              <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-[#8F6309]" />
            ) : (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#8F6309]" />
            )}
            <span>
              {isLoadingMoreReservations
                ? isAr
                  ? `جارٍ تحميل المزيد من الحجوزات لضمان اكتمال البيانات (${reservations.length}${totalReservationsCount ? ` من ${totalReservationsCount}` : ''})...`
                  : `Loading remaining reservations for complete results (${reservations.length}${totalReservationsCount ? ` of ${totalReservationsCount}` : ''})...`
                : isAr
                  ? `تم عرض أحدث ${reservations.length}${totalReservationsCount ? ` من أصل ${totalReservationsCount}` : ''} حجز لسرعة الأداء. عند البحث أو التصفية يتم تحميل البقية تلقائياً.`
                  : `Showing latest ${reservations.length}${totalReservationsCount ? ` of ${totalReservationsCount}` : ''} bookings for speed. Searching or filtering automatically loads the rest.`}
            </span>
          </div>
          {!isLoadingMoreReservations && hasMoreReservations && (
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              {onLoadMoreReservations && (
                <button
                  type="button"
                  onClick={() => void onLoadMoreReservations()}
                  className={`${WHITE_BTN} min-h-[38px] flex-1 px-4 text-[12px] sm:flex-none`}
                >
                  {isAr ? 'تحميل المزيد (+200)' : 'Load More (+200)'}
                </button>
              )}
              {onLoadAllReservations && (
                <button
                  type="button"
                  onClick={() => void onLoadAllReservations()}
                  className={`${GOLD_BTN} min-h-[38px] flex-1 px-4 text-[12px] sm:flex-none`}
                >
                  {isAr ? 'تحميل جميع الحجوزات' : 'Load All'}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* 1. Live KPI Strip — NO text truncation on any screen */}
      <div className={OUTER_BOX}>
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3.5 lg:grid-cols-4">
          {[
            {
              label: isAr ? 'إجمالي الحجوزات' : 'Total Bookings',
              val: String(liveStats.total),
              sub: hasMoreReservations
                ? isAr
                  ? `${liveStats.checkedIn} مقيم (من ${reservations.length} محمّل)`
                  : `${liveStats.checkedIn} in-house (of ${reservations.length} loaded)`
                : isAr
                  ? `${liveStats.checkedIn} مقيم حالياً`
                  : `${liveStats.checkedIn} in-house`,
              icon: FileText,
            },
            {
              label: isAr ? 'بانتظار التأكيد' : 'Pending Review',
              val: String(liveStats.pending),
              sub: hasMoreReservations
                ? isAr
                  ? `من آخر ${reservations.length} حجز محمّل`
                  : `of ${reservations.length} loaded bookings`
                : isAr
                  ? 'تحتاج متابعة'
                  : 'Needs action',
              icon: Clock,
            },
            {
              label: isAr ? 'حجوزات مؤكدة' : 'Confirmed',
              val: String(liveStats.confirmed),
              sub: hasMoreReservations
                ? isAr
                  ? `من آخر ${reservations.length} حجز محمّل`
                  : `of ${reservations.length} loaded bookings`
                : isAr
                  ? 'جاهزة للاستقبال'
                  : 'Ready for check-in',
              icon: CheckCircle2,
            },
            {
              label: isAr ? 'إجمالي القيمة النشطة' : 'Active Value',
              val: `${liveStats.revenue.toLocaleString()} ${isAr ? 'ر.س' : 'SAR'}`,
              sub: hasMoreReservations
                ? isAr
                  ? `للحجوزات المحمّلة (${reservations.length})`
                  : `Loaded bookings (${reservations.length})`
                : isAr
                  ? 'باستثناء الملغاة'
                  : 'Excluding cancelled',
              icon: CreditCard,
            },
          ].map((k) => {
            const Icon = k.icon;
            return (
              <div
                key={k.label}
                className={`${INNER_CARD} flex min-w-0 flex-col justify-between gap-2 p-3 sm:flex-row sm:items-center sm:p-4`}
              >
                <div className="min-w-0">
                  <p className="text-[11px] font-bold leading-snug text-[#5D5E64] sm:text-[12px]">
                    {k.label}
                  </p>
                  <p className="mt-1 break-words text-[16px] font-extrabold leading-tight text-[#232427] tabular-nums sm:text-[21px]">
                    {k.val}
                  </p>
                  <p className="mt-0.5 text-[10.5px] font-semibold leading-snug text-[#8F6309] sm:text-[11px]">
                    {k.sub}
                  </p>
                </div>
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#D4C396] bg-[#FBF3DC] text-[#8F6309] sm:h-10 sm:w-10">
                  <Icon className="h-4 w-4 sm:h-4.5 sm:w-4.5" strokeWidth={2.2} />
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* 2. Main Reservations Manager */}
      <div className={OUTER_BOX}>
        {/* Header + New Booking CTA (NO CSV Export Button!) */}
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <p className="text-[12px] font-bold tracking-wide text-[#8F6309]">
              {isAr ? 'إدارة الطلبات' : 'Bookings Manager'}
            </p>
            <h2 className="mt-0.5 text-[18px] font-extrabold text-[#232427] sm:text-[22px]">
              {isAr ? 'إدارة وتعديل الحجوزات' : 'Manage & Edit Reservations'}
            </h2>
            <p className="mt-1 text-[12.5px] font-medium leading-relaxed text-[#55565C]">
              {isAr
                ? 'حدّث حالة الحجز والدفع مباشرة، أو أنشئ عقداً إلكترونياً بصيغة PDF لأي حجز بضغطة واحدة.'
                : 'Update booking and payment status inline, edit details, or generate a PDF rental contract in one click.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setEditModal({ open: true, mode: 'create', booking: null })}
            className={`${GOLD_BTN} w-full sm:w-auto`}
          >
            <Plus className="h-4 w-4" strokeWidth={2.6} />
            <span>{isAr ? 'حجز جديد' : 'New Booking'}</span>
          </button>
        </div>

        {/* Search + Upgraded Custom Payment Status Filter Dropdown */}
        <div className="mb-4 flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 start-3.5 h-4 w-4 -translate-y-1/2 text-[#5D5E64]"
              strokeWidth={2.2}
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={
                isAr
                  ? 'ابحث بالاسم، رقم الحجز، الجوال، الهوية أو الشقة...'
                  : 'Search guest, ref, phone, ID or apartment...'
              }
              className="h-[44px] w-full rounded-full border-2 border-[#C6C0B4] bg-white ps-10 pe-9 text-[13px] font-semibold text-[#232427] placeholder:text-[#787980] focus:border-[#8F6309] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label={isAr ? 'مسح البحث' : 'Clear search'}
                className="absolute top-1/2 end-3 -translate-y-1/2 cursor-pointer rounded-full p-1 text-[#5D5E64] hover:text-[#232427]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="w-full sm:w-[215px]">
            <BramDropdownSelect<'all' | PaymentStatus>
              value={paymentFilter}
              onChange={setPaymentFilter}
              rounded="full"
              align="end"
              ariaLabel={isAr ? 'تصفية حسب حالة الدفع' : 'Filter by payment status'}
              triggerClassName="h-[44px] border-[#C6C0B4] bg-white px-4 text-[13px] text-[#232427] hover:border-[#8F6309]"
              options={[
                {
                  value: 'all',
                  label: isAr ? 'كل حالات الدفع' : 'All Payment Status',
                  dotClass: 'bg-[#C89119]',
                },
                ...(Object.keys(PAYMENT_STATUS_META) as PaymentStatus[]).map((k) => ({
                  value: k,
                  label: isAr ? PAYMENT_STATUS_META[k].ar : PAYMENT_STATUS_META[k].en,
                  dotClass: PAYMENT_STATUS_META[k].dot,
                })),
              ]}
            />
          </div>
        </div>

        {/* Status Filter Tabs + Refined Gold Scroll Indicator Bar */}
        <div className="mb-5">
          <div
            ref={tabsTrackRef}
            onScroll={updateScrollState}
            className="flex items-center gap-2 overflow-x-auto pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {tabs.map((tb) => {
              const active = statusFilter === tb.id;
              return (
                <button
                  key={tb.id}
                  type="button"
                  onClick={() => setStatusFilter(tb.id)}
                  className={`inline-flex min-h-[38px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border-2 px-3.5 py-1 text-[12px] font-bold transition-all ${
                    active
                      ? 'border-[#8F6309] bg-[linear-gradient(180deg,#E6BF5A_0%,#C89119_55%,#A27008_100%)] text-[#1B1B1D] shadow-[0_6px_14px_-8px_rgba(166,114,10,0.45)]'
                      : 'border-[#C6C0B4] bg-white text-[#2B2C30] hover:border-[#8F6309] hover:text-[#8F6309]'
                  }`}
                >
                  <span>{isAr ? tb.ar : tb.en}</span>
                  <span
                    className={`inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 text-[10.5px] font-extrabold tabular-nums ${
                      active ? 'bg-white/80 text-[#1B1B1D]' : 'bg-[#FAF9F6] text-[#8F6309]'
                    }`}
                  >
                    {tb.count}
                  </span>
                </button>
              );
            })}
          </div>

          {hasMoreReservations && (
            <p className="mt-1.5 text-[11px] font-semibold text-[#8F6309]">
              {isAr
                ? `ملاحظة: تبويب "الكل" يعرض الإجمالي الفعلي (${totalReservationsCount ?? reservations.length})، بينما عدادات الحالات الأخرى محسوبة من آخر ${reservations.length} حجز محمّل.`
                : `Note: "All" shows the real total (${totalReservationsCount ?? reservations.length}), while other status counts reflect the ${reservations.length} loaded bookings.`}
            </p>
          )}

          {scrollState.canScroll && (
            <div className="mt-1 flex items-center gap-2">
              <button
                type="button"
                onClick={() => nudgeTabs('prev')}
                aria-label={isAr ? 'تمرير الفلاتر لليمين' : 'Scroll filters back'}
                className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[#C6C0B4] bg-white text-[#5C4005] transition-colors hover:border-[#8F6309] hover:bg-[#FBF3DC]"
              >
                <PrevIcon className="h-3.5 w-3.5" strokeWidth={2.5} />
              </button>
              <div className="relative h-2 flex-1 overflow-hidden rounded-full border border-[#D4CEC2] bg-[#ECE7DC]">
                <div
                  className="absolute top-0 h-full rounded-full bg-[linear-gradient(90deg,#A27008_0%,#C89119_50%,#E6BF5A_100%)] shadow-[0_1px_4px_rgba(162,112,8,0.35)] transition-all duration-150"
                  style={{
                    width: `${Math.round(scrollState.thumbRatio * 100)}%`,
                    insetInlineStart: `${Math.round(
                      scrollState.progress * (100 - scrollState.thumbRatio * 100)
                    )}%`,
                  }}
                />
              </div>
              <button
                type="button"
                onClick={() => nudgeTabs('next')}
                aria-label={isAr ? 'تمرير الفلاتر لليسار' : 'Scroll filters forward'}
                className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[#C6C0B4] bg-white text-[#5C4005] transition-colors hover:border-[#8F6309] hover:bg-[#FBF3DC]"
              >
                <NextIcon className="h-3.5 w-3.5" strokeWidth={2.5} />
              </button>
            </div>
          )}
        </div>

        {/* Empty State */}
        {filtered.length === 0 ? (
          <div className={`${INNER_CARD} flex flex-col items-center justify-center px-6 py-12 text-center`}>
            <FileText className="h-11 w-11 text-[#C6C0B4]" strokeWidth={1.8} />
            <p className="mt-3 text-[15px] font-bold text-[#232427]">
              {isAr ? 'لا توجد حجوزات مطابقة' : 'No matching reservations'}
            </p>
            <p className="mt-1 text-[12.5px] font-medium text-[#5D5E64]">
              {isAr ? 'جرّب تغيير كلمة البحث أو الفلتر.' : 'Try adjusting your search or filters.'}
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setStatusFilter('all');
                setPaymentFilter('all');
              }}
              className={`${WHITE_BTN} mt-4`}
            >
              {isAr ? 'إعادة ضبط الفلاتر' : 'Reset Filters'}
            </button>
          </div>
        ) : (
          <>
            {/* ============ MOBILE & TABLET CARD VIEW (ZERO truncation, ALL labels visible, Contract button opposite guest name) ============ */}
            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:hidden">
              {filtered.map((r) => {
                const stMeta = RES_STATUS_META[r.status];
                const payMeta = PAYMENT_STATUS_META[r.payment];
                const pendingAction = pendingByRef[r.ref];
                const isRowBusy = Boolean(pendingAction);
                return (
                  <article
                    key={r.ref}
                    aria-busy={isRowBusy || undefined}
                    className={`${INNER_CARD} flex min-w-0 flex-col justify-between p-3.5 sm:p-4`}
                  >
                    <div className="min-w-0">
                      {/* Card Top: Ref + Status/Payment Badges */}
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E4E0D7] pb-2.5">
                        <p dir="ltr" className="text-start text-[13px] font-extrabold text-[#8F6309] tabular-nums">
                          {r.ref}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`rounded-full border px-2.5 py-0.5 text-[10.5px] font-bold ${stMeta.badge}`}>
                            {isAr ? stMeta.ar : stMeta.en}
                          </span>
                          <span className={`rounded-full border px-2.5 py-0.5 text-[10.5px] font-bold ${payMeta.badge}`}>
                            {isAr ? payMeta.ar : payMeta.en}
                          </span>
                        </div>
                      </div>

                      {/* Guest Name Row WITH Electronic Contract Button Opposite It */}
                      <div className="mt-3 flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-start gap-2">
                          <User className="mt-0.5 h-4 w-4 shrink-0 text-[#8F6309]" />
                          <span className="break-words text-[14px] font-extrabold leading-snug text-[#232427]">
                            {isAr ? r.guestAr : r.guestEn}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleGenerateContract(r)}
                          title={isAr ? 'إنشاء عقد إلكتروني PDF' : 'Generate PDF Contract'}
                          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border-2 border-[#C89119] bg-[#FBF3DC] px-2.5 py-1 text-[10.5px] font-extrabold text-[#5C4005] transition-colors hover:bg-[#F2E1AF] active:scale-[0.97]"
                        >
                          <FileCheck2 className="h-3.5 w-3.5 shrink-0 text-[#8F6309]" strokeWidth={2.3} />
                          <span>{isAr ? 'عقد PDF' : 'Contract'}</span>
                        </button>
                      </div>

                      {/* Stay & Contact Details — NO truncation, strictly Apartments */}
                      <div className="mt-2.5 space-y-1.5 text-[12px] text-[#232427]">
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[#55565C]">
                          <span className="inline-flex items-center gap-1.5">
                            <Phone className="h-3.5 w-3.5 shrink-0 text-[#8F6309]" />
                            <span dir="ltr" className="font-semibold tabular-nums">
                              {r.phone}
                            </span>
                          </span>
                          {r.idNumber && (
                            <span className="inline-flex items-center gap-1.5">
                              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#8F6309]" />
                              <span dir="ltr" className="font-semibold tabular-nums">
                                {r.idNumber}
                              </span>
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="inline-flex items-center gap-1.5 font-bold">
                            <Building2 className="h-3.5 w-3.5 shrink-0 text-[#8F6309]" />
                            <span>
                              {(() => {
                                const aptList = normalizeAptNumbers(r.aptNumber, r.aptNumbers);
                                const aptCount = Math.max(aptList.length, r.apartmentsCount || 1);
                                const base = isAr ? r.apt : r.aptEn;
                                if (aptCount <= 1) return base;
                                const listPart = aptList.length > 1 ? ` · ${formatAptNumbersInline(r, isAr)}` : '';
                                return `${base} (${formatApartmentsCount(aptCount, isAr)}${listPart})`;
                              })()}
                            </span>
                          </span>
                          <span className="inline-flex items-center gap-1 font-semibold text-[#55565C]">
                            <Users className="h-3.5 w-3.5 shrink-0 text-[#8F6309]" />
                            <span>
                              {r.guestCount} {isAr ? 'ضيوف' : 'guests'}
                            </span>
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <Calendar className="h-3.5 w-3.5 shrink-0 text-[#8F6309]" />
                          <span dir="ltr" className="font-semibold text-[#4E4F54] tabular-nums">
                            {r.checkIn} → {r.checkOut}
                          </span>
                          <span className="text-[11px] font-bold text-[#8F6309]">
                            ({r.nights} {isAr ? 'ليالٍ' : 'n'})
                          </span>
                        </div>
                      </div>

                      {/* Total Highlight */}
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E4D8B4] bg-[#FBF6E8] px-3 py-2">
                        <span className="text-[11.5px] font-bold text-[#6B4A06]">
                          {isAr ? 'المبلغ الإجمالي' : 'Total Amount'}
                        </span>
                        <span className="text-[15.5px] font-extrabold text-[#232427] tabular-nums">
                          {r.total.toLocaleString()} {isAr ? 'ر.س' : 'SAR'}
                        </span>
                      </div>

                      {/* Inline Editable Custom Bram Dropdowns */}
                      <div className="mt-3 grid grid-cols-1 gap-2 min-[380px]:grid-cols-2">
                        <div>
                          <p className="mb-1 flex items-center gap-1 text-[10.5px] font-bold text-[#5D5E64]">
                            <span>{isAr ? 'حالة الحجز' : 'Booking Status'}</span>
                            {pendingAction === 'status' && (
                              <Loader2 className="h-3 w-3 animate-spin text-[#8F6309]" />
                            )}
                          </p>
                          <BramDropdownSelect
                            value={r.status}
                            disabled={isRowBusy}
                            isLoading={pendingAction === 'status'}
                            onChange={(next) => {
                              void handleStatusUpdate(r.ref, next);
                            }}
                            triggerClassName={`min-h-[38px] py-1 text-[11.5px] ${stMeta.select}`}
                            options={(Object.keys(RES_STATUS_META) as ReservationStatus[]).map((k) => ({
                              value: k,
                              label: isAr ? RES_STATUS_META[k].ar : RES_STATUS_META[k].en,
                              dotClass: RES_STATUS_META[k].dot,
                            }))}
                          />
                        </div>

                        <div>
                          <p className="mb-1 flex items-center gap-1 text-[10.5px] font-bold text-[#5D5E64]">
                            <span>{isAr ? 'حالة الدفع' : 'Payment Status'}</span>
                            {pendingAction === 'payment' && (
                              <Loader2 className="h-3 w-3 animate-spin text-[#8F6309]" />
                            )}
                          </p>
                          <BramDropdownSelect
                            value={r.payment}
                            align="end"
                            disabled={isRowBusy}
                            isLoading={pendingAction === 'payment'}
                            onChange={(next) => {
                              void handlePaymentUpdate(r.ref, next);
                            }}
                            triggerClassName={`min-h-[38px] py-1 text-[11.5px] ${payMeta.select}`}
                            options={(Object.keys(PAYMENT_STATUS_META) as PaymentStatus[]).map((k) => ({
                              value: k,
                              label: isAr ? PAYMENT_STATUS_META[k].ar : PAYMENT_STATUS_META[k].en,
                              dotClass: PAYMENT_STATUS_META[k].dot,
                            }))}
                          />
                        </div>
                      </div>
                    </div>

                    {/* 4 Upgraded Action Buttons — ALL TEXT VISIBLE ON MOBILE, ZERO BLACK BUTTONS */}
                    <div className="mt-3.5 grid grid-cols-2 gap-2 border-t border-[#E4E0D7] pt-3 sm:grid-cols-4">
                      <button
                        type="button"
                        onClick={() => {
                          setDetailsActionError(null);
                          setDetailsBooking(r);
                        }}
                        className="inline-flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border-2 border-[#C6C0B4] bg-white px-2 text-[11.5px] font-bold text-[#232427] transition-colors hover:border-[#8F6309] hover:bg-[#FAF9F6]"
                      >
                        <Eye className="h-3.5 w-3.5 shrink-0 text-[#8F6309]" strokeWidth={2.2} />
                        <span>{isAr ? 'التفاصيل' : 'Details'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isRowBusy}
                        onClick={() => setEditModal({ open: true, mode: 'edit', booking: r })}
                        className="inline-flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border-2 border-[#C89119] bg-[#FBF3DC] px-2 text-[11.5px] font-bold text-[#5C4005] transition-colors hover:bg-[#F3E2B3] disabled:cursor-not-allowed disabled:opacity-55"
                      >
                        <Edit3 className="h-3.5 w-3.5 shrink-0 text-[#8F6309]" strokeWidth={2.2} />
                        <span>{isAr ? 'تعديل' : 'Edit'}</span>
                      </button>

                      <a
                        href={buildWhatsAppHref(r, isAr)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border-2 border-[#79BE8C] bg-[#EBF7EE] px-2 text-[11.5px] font-bold text-[#165528] transition-colors hover:bg-[#DCF0E2]"
                      >
                        <MessageCircle className="h-3.5 w-3.5 shrink-0" strokeWidth={2.2} />
                        <span>{isAr ? 'واتساب' : 'WhatsApp'}</span>
                      </a>

                      <button
                        type="button"
                        disabled={isRowBusy}
                        onClick={() => setDeleteTarget(r)}
                        className="inline-flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border-2 border-[#DA8A91] bg-[#FDEAEB] px-2 text-[11.5px] font-bold text-[#8F212B] transition-colors hover:bg-[#FAD6D9] disabled:cursor-not-allowed disabled:opacity-55"
                      >
                        {pendingAction === 'delete' ? (
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" strokeWidth={2.4} />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5 shrink-0" strokeWidth={2.2} />
                        )}
                        <span>{isAr ? 'حذف' : 'Delete'}</span>
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>

            {/* ============ DESKTOP TABLE VIEW (xl+) — ZERO BLACK BUTTONS ============ */}
            <div className={`${INNER_CARD} hidden overflow-visible xl:block`}>
              <div className="overflow-x-auto">
                <table className="w-full text-start text-[12.5px]">
                  <thead className="border-b-2 border-[#C6C0B4] bg-[#FAF9F6] text-[12px] font-bold text-[#4E4F54]">
                    <tr>
                      <th className="px-4 py-3.5 text-start">{isAr ? 'رقم الحجز' : 'Ref'}</th>
                      <th className="px-4 py-3.5 text-start">{isAr ? 'الضيف والعقد' : 'Guest & Contract'}</th>
                      <th className="px-4 py-3.5 text-start">{isAr ? 'الشقة' : 'Apartment'}</th>
                      <th className="px-4 py-3.5 text-start">{isAr ? 'فترة الإقامة' : 'Dates'}</th>
                      <th className="px-4 py-3.5 text-start">{isAr ? 'الإجمالي' : 'Total'}</th>
                      <th className="px-4 py-3.5 text-start">{isAr ? 'الحالة والدفع' : 'Status & Payment'}</th>
                      <th className="px-4 py-3.5 text-center">{isAr ? 'الإجراءات' : 'Actions'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E4E0D7]">
                    {filtered.map((r) => {
                      const stMeta = RES_STATUS_META[r.status];
                      const payMeta = PAYMENT_STATUS_META[r.payment];
                      const pendingAction = pendingByRef[r.ref];
                      const isRowBusy = Boolean(pendingAction);
                      return (
                        <tr
                          key={r.ref}
                          aria-busy={isRowBusy || undefined}
                          className="transition-colors hover:bg-[#FAF9F6]"
                        >
                          <td className="px-4 py-3.5 align-middle">
                            <p dir="ltr" className="text-start font-extrabold text-[#8F6309] tabular-nums">
                              {r.ref}
                            </p>
                          </td>
                          <td className="px-4 py-3.5 align-middle">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <p className="font-extrabold text-[#232427]">
                                  {isAr ? r.guestAr : r.guestEn}
                                </p>
                                <p dir="ltr" className="text-start text-[11px] font-medium text-[#5D5E64] tabular-nums">
                                  {r.phone}
                                </p>
                                {r.idNumber && (
                                  <p dir="ltr" className="text-start text-[10.5px] font-medium text-[#787980] tabular-nums">
                                    {r.idNumber}
                                  </p>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => handleGenerateContract(r)}
                                title={isAr ? 'إنشاء عقد إلكتروني PDF' : 'Generate Contract PDF'}
                                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[#C89119] bg-[#FBF3DC] px-2.5 py-1 text-[10.5px] font-extrabold text-[#5C4005] transition-colors hover:bg-[#F2E1AF]"
                              >
                                <FileCheck2 className="h-3.5 w-3.5 text-[#8F6309]" />
                                <span>{isAr ? 'عقد' : 'PDF'}</span>
                              </button>
                            </div>
                          </td>
                          <td className="px-4 py-3.5 align-middle font-bold text-[#232427]">
                            <span>{isAr ? r.apt : r.aptEn}</span>
                            {(() => {
                              const aptList = normalizeAptNumbers(r.aptNumber, r.aptNumbers);
                              const aptCount = Math.max(aptList.length, r.apartmentsCount || 1);
                              if (aptCount <= 1) return null;
                              return (
                                <span className="block text-[10.5px] font-semibold text-[#8F6309]">
                                  {formatApartmentsCount(aptCount, isAr)}
                                  {aptList.length > 1
                                    ? ` · ${isAr ? 'أرقام' : '#'}: ${formatAptNumbersInline(r, isAr)}`
                                    : ''}
                                </span>
                              );
                            })()}
                          </td>
                          <td className="px-4 py-3.5 align-middle">
                            <p dir="ltr" className="text-start font-semibold text-[#4E4F54] tabular-nums whitespace-nowrap">
                              {r.checkIn} → {r.checkOut}
                            </p>
                            <p className="mt-0.5 text-[11px] font-bold text-[#8F6309]">
                              {r.nights} {isAr ? 'ليالٍ' : 'nights'} · {r.guestCount}{' '}
                              {isAr ? 'ضيوف' : 'guests'}
                            </p>
                          </td>
                          <td className="px-4 py-3.5 align-middle font-extrabold text-[#232427] tabular-nums whitespace-nowrap">
                            {r.total.toLocaleString()} {isAr ? 'ر.س' : 'SAR'}
                          </td>
                          <td className="px-4 py-3.5 align-middle">
                            <div className="flex min-w-[168px] flex-col gap-1.5">
                              <BramDropdownSelect
                                value={r.status}
                                disabled={isRowBusy}
                                isLoading={pendingAction === 'status'}
                                onChange={(next) => {
                                  void handleStatusUpdate(r.ref, next);
                                }}
                                triggerClassName={`min-h-[34px] py-1 text-[11.5px] ${stMeta.select}`}
                                options={(Object.keys(RES_STATUS_META) as ReservationStatus[]).map((k) => ({
                                  value: k,
                                  label: isAr ? RES_STATUS_META[k].ar : RES_STATUS_META[k].en,
                                  dotClass: RES_STATUS_META[k].dot,
                                }))}
                              />
                              <BramDropdownSelect
                                value={r.payment}
                                disabled={isRowBusy}
                                isLoading={pendingAction === 'payment'}
                                onChange={(next) => {
                                  void handlePaymentUpdate(r.ref, next);
                                }}
                                triggerClassName={`min-h-[32px] py-0.5 text-[11px] ${payMeta.select}`}
                                options={(Object.keys(PAYMENT_STATUS_META) as PaymentStatus[]).map((k) => ({
                                  value: k,
                                  label: isAr ? PAYMENT_STATUS_META[k].ar : PAYMENT_STATUS_META[k].en,
                                  dotClass: PAYMENT_STATUS_META[k].dot,
                                }))}
                              />
                            </div>
                          </td>
                          <td className="px-4 py-3.5 align-middle">
                            <div className="flex items-center justify-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setDetailsActionError(null);
                                  setDetailsBooking(r);
                                }}
                                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border-2 border-[#C6C0B4] bg-white text-[#8F6309] transition-colors hover:border-[#8F6309] hover:bg-[#FAF9F6]"
                                title={isAr ? 'عرض التفاصيل' : 'View Details'}
                                aria-label={isAr ? 'عرض التفاصيل' : 'View Details'}
                              >
                                <Eye className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={isRowBusy}
                                onClick={() => setEditModal({ open: true, mode: 'edit', booking: r })}
                                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border-2 border-[#C89119] bg-[#FBF3DC] text-[#5C4005] transition-colors hover:bg-[#F3E2B3] disabled:cursor-not-allowed disabled:opacity-55"
                                title={isAr ? 'تعديل الحجز' : 'Edit Booking'}
                                aria-label={isAr ? 'تعديل الحجز' : 'Edit Booking'}
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                              <a
                                href={buildWhatsAppHref(r, isAr)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border-2 border-[#79BE8C] bg-[#EBF7EE] text-[#165528] transition-colors hover:bg-[#DCF0E2]"
                                title={isAr ? 'واتساب الضيف' : 'WhatsApp Guest'}
                                aria-label={isAr ? 'واتساب الضيف' : 'WhatsApp Guest'}
                              >
                                <MessageCircle className="h-3.5 w-3.5" />
                              </a>
                              <button
                                type="button"
                                disabled={isRowBusy}
                                onClick={() => setDeleteTarget(r)}
                                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border-2 border-[#DA8A91] bg-[#FDEAEB] text-[#8F212B] transition-colors hover:bg-[#FAD6D9] disabled:cursor-not-allowed disabled:opacity-55"
                                title={isAr ? 'حذف الحجز' : 'Delete Booking'}
                                aria-label={isAr ? 'حذف الحجز' : 'Delete Booking'}
                              >
                                {pendingAction === 'delete' ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Trash2 className="h-3.5 w-3.5" />
                                )}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Professional PDF Contract Loading Screen */}
      <ContractLoadingOverlay
        isOpen={contractLoadingRef !== null}
        bookingRef={contractLoadingRef}
        lang={lang}
      />

      {/* Modals */}
      <BookingDetailsModal
        booking={syncedDetails}
        lang={lang}
        isMutatingStatus={Boolean(syncedDetails && pendingByRef[syncedDetails.ref] === 'status')}
        isMutatingPayment={Boolean(syncedDetails && pendingByRef[syncedDetails.ref] === 'payment')}
        actionError={detailsActionError}
        onClose={() => {
          setDetailsBooking(null);
          setDetailsActionError(null);
        }}
        onEdit={(b) => setEditModal({ open: true, mode: 'edit', booking: b })}
        onGenerateContract={handleGenerateContract}
        onStatusChange={handleStatusUpdate}
        onPaymentChange={handlePaymentUpdate}
      />

      <EditBookingModal
        isOpen={editModal.open}
        mode={editModal.mode}
        booking={editModal.booking}
        lang={lang}
        existingReservations={reservations}
        onClose={() => setEditModal({ open: false, mode: 'create', booking: null })}
        onSave={handleSaveBooking}
      />

      <DeleteBookingModal
        booking={deleteTarget}
        lang={lang}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}
