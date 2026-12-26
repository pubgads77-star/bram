import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import {
  AlertCircle,
  ArrowRightLeft,
  CalendarDays,
  CalendarRange,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock,
  LayoutList,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Tag,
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
import {
  CATEGORY_BADGE_TONES,
  useApartments,
  type ManagedApartment,
} from '../../context/ApartmentsContext';
import { usePeriodRules } from '../../context/PeriodRulesContext';
import { useFirebaseAuth } from '../../context/FirebaseAuthContext';
import {
  ReservationSyncError,
  fetchReservationsForRange,
  matchesCalendarRange,
  normalizeAptNumbers,
  type ReservationMutationResult,
} from '../../utils/firestoreSync';
import {
  BookingDetailsModal,
  EditBookingModal,
  PAYMENT_STATUS_META,
  RES_STATUS_META,
  calcNights,
  toLocalDateStr,
} from './AdminReservationModals';

export interface AdminBookingCalendarViewProps {
  /** Optional map from `availability` docs to enrich legacy multi-apartment bookings. */
  availabilityAptMap?: Record<string, number[]>;
  /** @deprecated Calendar now loads its visible date range directly from Firestore. */
  reservations?: AdminReservation[];
  lang: AdminLang;
  onUpdateStatus: (
    ref: string,
    status: ReservationStatus
  ) => Promise<ReservationMutationResult>;
  onUpdatePayment: (
    ref: string,
    payment: PaymentStatus
  ) => Promise<ReservationMutationResult>;
  onSaveReservation: (
    saved: AdminReservation,
    mode?: 'create' | 'edit'
  ) => Promise<ReservationMutationResult>;
}

const ARABIC_DAYS_SHORT = ['أحد', 'إثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'];
const ENGLISH_DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const ARABIC_MONTHS = [
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
];
const ENGLISH_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const ENGLISH_MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const GOLD_BTN =
  'inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full border-2 border-[#8F6309] bg-[linear-gradient(180deg,#E6BF5A_0%,#C89119_55%,#A27008_100%)] px-4 py-1.5 text-[12.5px] font-bold text-[#1B1B1D] shadow-[0_8px_20px_-10px_rgba(166,114,10,0.45)] transition-transform duration-150 hover:-translate-y-0.5 active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-50';

const WHITE_BTN =
  'inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full border-2 border-[#C6C0B4] bg-white px-4 py-1.5 text-[12.5px] font-bold text-[#232427] transition-colors hover:border-[#8F6309] hover:bg-[#FBF3DC]/60 disabled:cursor-not-allowed disabled:opacity-45';

const LANE_HEIGHT = 38;
const LANE_GAP = 6;
const ROW_PAD_Y = 7;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function getDaysInMonth(year: number, monthIndex: number): number {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function parseLocalIso(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y || 2026, (m || 1) - 1, d || 1);
}

function diffDays(fromIso: string, toIso: string): number {
  const a = parseLocalIso(fromIso).getTime();
  const b = parseLocalIso(toIso).getTime();
  return Math.round((b - a) / 86_400_000);
}

function formatIso(year: number, monthIndex: number, day: number): string {
  return `${year}-${pad2(monthIndex + 1)}-${pad2(day)}`;
}

interface PlacedBooking {
  booking: AdminReservation;
  lane: number;
  startPos: number;
  effectiveSpan: number;
  continuesFromPrev: boolean;
  continuesToNext: boolean;
  isCheckoutOnly: boolean;
}

/**
 * Packs month-visible bookings for a single apartment into non-overlapping
 * horizontal lanes using half-cell check-in / check-out boundaries so
 * same-day turnarounds share one clean row with zero overlap.
 */
function layoutApartmentBookings(
  bookings: AdminReservation[],
  monthStartIso: string,
  monthEndExclusiveIso: string,
  daysInMonth: number
): { placed: PlacedBooking[]; laneCount: number } {
  const candidates: Omit<PlacedBooking, 'lane'>[] = [];

  for (const booking of bookings) {
    if (!booking.checkIn || !booking.checkOut) continue;
    const isCheckoutOnly = booking.checkOut === monthStartIso;
    const rawStart = diffDays(monthStartIso, booking.checkIn);
    const rawEnd = diffDays(monthStartIso, booking.checkOut) - 1;
    const clampedStart = Math.max(0, rawStart);
    const clampedEnd = Math.min(daysInMonth - 1, rawEnd);

    let spanDays: number;
    if (isCheckoutOnly) {
      spanDays = 0;
    } else {
      spanDays = clampedEnd - clampedStart + 1;
      if (spanDays <= 0) continue;
    }

    const continuesFromPrev = rawStart < 0 || isCheckoutOnly;
    const continuesToNext = booking.checkOut >= monthEndExclusiveIso;
    // Exact half-cell boundaries: arrival begins at midpoint (0.5) of check-in day (14:00),
    // departure ends at midpoint (0.5) of check-out day (12:00).
    const startOffset = continuesFromPrev ? 0 : 0.5;
    const endOffset = continuesToNext ? 0 : 0.5;
    const startPos = isCheckoutOnly ? 0 : clampedStart + startOffset;
    const endPos = isCheckoutOnly ? 0.5 : clampedEnd + 1 + endOffset;
    const effectiveSpan = Math.max(0.5, endPos - startPos);

    candidates.push({
      booking,
      startPos,
      effectiveSpan,
      continuesFromPrev,
      continuesToNext,
      isCheckoutOnly,
    });
  }

  candidates.sort((a, b) => {
    const aCancelled = a.booking.status === 'cancelled' ? 1 : 0;
    const bCancelled = b.booking.status === 'cancelled' ? 1 : 0;
    if (aCancelled !== bCancelled) return aCancelled - bCancelled;
    return a.startPos - b.startPos || b.effectiveSpan - a.effectiveSpan;
  });

  const laneEnds: number[] = [];
  const placed: PlacedBooking[] = [];

  for (const item of candidates) {
    const endPos = item.startPos + item.effectiveSpan;
    let chosenLane = -1;
    for (let i = 0; i < laneEnds.length; i += 1) {
      if (laneEnds[i] <= item.startPos + 0.001) {
        chosenLane = i;
        break;
      }
    }
    if (chosenLane === -1) {
      chosenLane = laneEnds.length;
      laneEnds.push(endPos);
    } else {
      laneEnds[chosenLane] = endPos;
    }
    placed.push({ ...item, lane: chosenLane });
  }

  return { placed, laneCount: Math.max(1, laneEnds.length) };
}

/** Groups consecutive calendar days sharing the same closure or period price rule for compact mobile display. */
function buildMobileDateRanges<T>(
  days: { iso: string }[],
  getter: (iso: string) => T | null,
  getKey: (item: T) => string
): { item: T; fromIso: string; toIso: string; dayCount: number }[] {
  const ranges: { item: T; fromIso: string; toIso: string; dayCount: number }[] = [];
  for (const d of days) {
    const val = getter(d.iso);
    if (!val) continue;
    const key = getKey(val);
    const prev = ranges[ranges.length - 1];
    if (prev && getKey(prev.item) === key && diffDays(prev.toIso, d.iso) === 1) {
      prev.toIso = d.iso;
      prev.dayCount += 1;
    } else {
      ranges.push({ item: val, fromIso: d.iso, toIso: d.iso, dayCount: 1 });
    }
  }
  return ranges;
}

/* ======================= ERROR BOUNDARY ======================= */
interface BoundaryState {
  hasError: boolean;
  message: string;
}

class CalendarErrorBoundary extends Component<
  { children: ReactNode; isAr: boolean },
  BoundaryState
> {
  constructor(props: { children: ReactNode; isAr: boolean }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { hasError: true, message: error.message || '' };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Handled gracefully by fallback UI
  }

  render(): ReactNode {
    if (this.state.hasError) {
      const { isAr } = this.props;
      return (
        <div className="rounded-3xl border-2 border-[#DA8A91] bg-[#FAF9F6] p-8 text-center">
          <div className="mx-auto mb-3 inline-flex h-12 w-12 items-center justify-center rounded-2xl border-2 border-[#DA8A91] bg-[#FDEAEB] text-[#8F212B]">
            <AlertCircle className="h-6 w-6" />
          </div>
          <h3 className="text-[18px] font-extrabold text-[#232427]">
            {isAr ? 'تعذر عرض تقويم الحجوزات' : 'Unable to display booking calendar'}
          </h3>
          {this.state.message && (
            <p className="mx-auto mt-1.5 max-w-md text-[13px] font-medium text-[#5D5E64]">
              {this.state.message}
            </p>
          )}
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, message: '' })}
            className={`${GOLD_BTN} mt-5`}
          >
            {isAr ? 'المحاولة مرة أخرى' : 'Try Again'}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

/* ======================= BOOKING TRANSFER MODAL ======================= */
function TransferBookingsModal({
  isOpen,
  lang,
  reservations,
  apartments,
  onClose,
  onMoveBooking,
}: {
  isOpen: boolean;
  lang: AdminLang;
  reservations: AdminReservation[];
  apartments: ManagedApartment[];
  onClose: () => void;
  onMoveBooking: (
    booking: AdminReservation,
    sourceAptNumber: number,
    targetApt: ManagedApartment
  ) => Promise<ReservationMutationResult>;
}) {
  const isAr = lang === 'ar';
  const { categories } = useApartments();
  const { hasClosureInRange } = usePeriodRules();
  const [search, setSearch] = useState('');
  const [selectedSources, setSelectedSources] = useState<Record<string, number>>({});
  const [selectedTargets, setSelectedTargets] = useState<Record<string, number>>({});
  const [movingRef, setMovingRef] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setSearch('');
      setErrorMsg(null);
      setMovingRef(null);
      setSelectedSources({});
      setSelectedTargets({});
      return;
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, onClose]);

  const movableBookings = useMemo(() => {
    const q = search.trim().toLowerCase();
    return reservations
      .filter((b) => b.status !== 'cancelled' && b.status !== 'checked_out')
      .filter((b) => {
        if (!q) return true;
        const aptNums = normalizeAptNumbers(b.aptNumber, b.aptNumbers);
        return (
          b.ref.toLowerCase().includes(q) ||
          b.guestAr.toLowerCase().includes(q) ||
          b.guestEn.toLowerCase().includes(q) ||
          b.apt.toLowerCase().includes(q) ||
          b.aptEn.toLowerCase().includes(q) ||
          aptNums.some((n) => String(n).includes(q))
        );
      })
      .slice()
      .sort((a, b) => a.checkIn.localeCompare(b.checkIn));
  }, [reservations, search]);

  // Match BookingPage live conflict rules exactly: ignore cancelled & checked_out, check ALL aptNumbers
  const findConflictBooking = useCallback(
    (aptNumber: number, checkIn: string, checkOut: string, excludeRef: string) =>
      reservations.find((other) => {
        if (other.ref === excludeRef) return false;
        if (other.status === 'cancelled' || other.status === 'checked_out') return false;
        const otherApts = normalizeAptNumbers(other.aptNumber, other.aptNumbers);
        return otherApts.includes(aptNumber) && other.checkIn < checkOut && checkIn < other.checkOut;
      }) ?? null,
    [reservations]
  );

  const groupedApts = useMemo(() => {
    return categories
      .map((cat) => ({
        cat,
        items: apartments
          .filter((a) => a.category === cat.id)
          .slice()
          .sort((a, b) => a.number - b.number),
      }))
      .filter((g) => g.items.length > 0);
  }, [categories, apartments]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#232427]/45 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={isAr ? 'نقل الحجوزات بين الشقق' : 'Transfer Bookings'}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[28px] border-2 border-[#C89119] bg-[#FAF9F6] shadow-2xl sm:max-h-[86vh] sm:max-w-2xl sm:rounded-[28px]">
        {/* Header */}
        <div className="border-b-2 border-[#E4E0D7] bg-white px-4 py-4 sm:px-6">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border-2 border-[#C89119] bg-[#FBF3DC] text-[#8F6309]">
                <ArrowRightLeft className="h-5 w-5" strokeWidth={2.2} />
              </span>
              <div className="min-w-0">
                <h2 className="text-[17px] font-extrabold text-[#232427] sm:text-[19px]">
                  {isAr ? 'نقل الحجوزات بين الشقق' : 'Transfer Bookings'}
                </h2>
                <p className="mt-0.5 text-[12px] font-semibold text-[#5D5E64]">
                  {isAr
                    ? `${movableBookings.length} حجز نشط · فحص تلقائي للتعارض والإغلاق`
                    : `${movableBookings.length} active bookings · live conflict & closure check`}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={isAr ? 'إغلاق' : 'Close'}
              className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border-2 border-[#C6C0B4] bg-[#FAF9F6] text-[#232427] transition-colors hover:border-[#8F6309] hover:bg-[#FBF3DC]"
            >
              <X className="h-4.5 w-4.5" />
            </button>
          </div>

          <div className="relative mt-3">
            <Search className="pointer-events-none absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8F6309]" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setErrorMsg(null);
              }}
              placeholder={
                isAr
                  ? 'ابحث باسم الضيف أو رقم الحجز أو رقم الشقة...'
                  : 'Search by guest name, ref, or apartment number...'
              }
              className="h-[42px] w-full rounded-full border-2 border-[#C6C0B4] bg-[#FAF9F6] pe-9 ps-10 text-[12.5px] font-semibold text-[#232427] placeholder:text-[#7D786F] focus:border-[#8F6309] focus:bg-white focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label={isAr ? 'مسح البحث' : 'Clear search'}
                className="absolute end-3 top-1/2 -translate-y-1/2 cursor-pointer rounded-full p-1 text-[#5D5E64] hover:bg-[#E4E0D7]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {errorMsg && (
            <div className="mt-3 flex items-start gap-2 rounded-2xl border-2 border-[#DA8A91] bg-[#FDEAEB] px-3.5 py-2.5 text-[12px] font-bold text-[#8F212B]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 space-y-3 overflow-y-auto p-4 sm:p-5">
          {movableBookings.length === 0 ? (
            <div className="rounded-2xl border-2 border-[#D4CEC2] bg-white px-4 py-10 text-center">
              <p className="text-[14px] font-extrabold text-[#232427]">
                {isAr ? 'لا توجد حجوزات مطابقة للبحث' : 'No matching bookings found'}
              </p>
              <p className="mt-1 text-[12px] font-semibold text-[#5D5E64]">
                {isAr
                  ? 'تظهر هنا جميع الحجوزات النشطة القابلة للنقل (غير الملغاة).'
                  : 'All active non-cancelled bookings appear here for transfer.'}
              </p>
            </div>
          ) : (
            movableBookings.map((booking) => {
              const stMeta = RES_STATUS_META[booking.status];
              const bookingApts = normalizeAptNumbers(booking.aptNumber, booking.aptNumbers);
              const sourceAptNumber =
                selectedSources[booking.ref] && bookingApts.includes(selectedSources[booking.ref])
                  ? selectedSources[booking.ref]
                  : bookingApts[0];
              const currentApt = apartments.find((a) => a.number === sourceAptNumber);
              const chosenNum = selectedTargets[booking.ref] ?? 0;
              const targetApt = chosenNum
                ? apartments.find((a) => a.number === chosenNum) ?? null
                : null;
              const isAlreadyInBooking = targetApt ? bookingApts.includes(targetApt.number) : false;
              const conflictBooking =
                targetApt && !isAlreadyInBooking
                  ? findConflictBooking(
                      targetApt.number,
                      booking.checkIn,
                      booking.checkOut,
                      booking.ref
                    )
                  : null;
              const closedConflict =
                targetApt && !isAlreadyInBooking
                  ? hasClosureInRange(
                      targetApt.number,
                      targetApt.category,
                      booking.checkIn,
                      booking.checkOut
                    )
                  : false;
              const canTransfer = Boolean(
                targetApt && !isAlreadyInBooking && !conflictBooking && !closedConflict
              );

              return (
                <div
                  key={booking.ref}
                  className="rounded-2xl border-2 border-[#C6C0B4] bg-white p-3.5 sm:p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[14.5px] font-extrabold text-[#232427]">
                          {isAr ? booking.guestAr : booking.guestEn}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${stMeta.badge}`}
                        >
                          {isAr ? stMeta.ar : stMeta.en}
                        </span>
                        <span
                          dir="ltr"
                          className="text-[11px] font-extrabold text-[#8F6309] tabular-nums"
                        >
                          {booking.ref}
                        </span>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] font-semibold text-[#5D5E64]">
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <CalendarDays className="h-3.5 w-3.5 text-[#8F6309]" />
                          <span dir="ltr">
                            {booking.checkIn} → {booking.checkOut}
                          </span>
                          <span>
                            ({booking.nights || Math.max(1, calcNights(booking.checkIn, booking.checkOut))}{' '}
                            {isAr ? 'ليالٍ' : 'n'})
                          </span>
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <User className="h-3.5 w-3.5 text-[#8F6309]" />
                          <span>
                            {booking.guestCount} {isAr ? 'ضيف' : 'guests'}
                          </span>
                        </span>
                      </div>
                    </div>

                    <div className="shrink-0 text-end">
                      <p className="text-[10px] font-bold text-[#7D786F]">
                        {bookingApts.length > 1
                          ? isAr
                            ? `شقق الحجز (${bookingApts.length})`
                            : `Booked Apts (${bookingApts.length})`
                          : isAr
                            ? 'الشقة الحالية'
                            : 'Current'}
                      </p>
                      {bookingApts.length > 1 ? (
                        <div className="mt-1 flex flex-wrap justify-end gap-1">
                          {bookingApts.map((num) => {
                            const activeSrc = num === sourceAptNumber;
                            return (
                              <button
                                key={num}
                                type="button"
                                onClick={() => {
                                  setErrorMsg(null);
                                  setSelectedSources((prev) => ({
                                    ...prev,
                                    [booking.ref]: num,
                                  }));
                                }}
                                className={`cursor-pointer rounded-full border px-2 py-0.5 text-[10.5px] font-extrabold tabular-nums transition-colors ${
                                  activeSrc
                                    ? 'border-[#8F6309] bg-[#FBF3DC] text-[#5C4005]'
                                    : 'border-[#C6C0B4] bg-[#FAF9F6] text-[#5D5E64] hover:border-[#C89119]'
                                }`}
                              >
                                {isAr ? `شقة ${num}` : `Apt ${num}`}
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <span className="mt-0.5 inline-flex items-center rounded-full border-2 border-[#C89119] bg-[#FBF3DC] px-2.5 py-0.5 text-[11.5px] font-extrabold text-[#5C4005] tabular-nums">
                          {currentApt
                            ? isAr
                              ? currentApt.ar.name
                              : currentApt.en.name
                            : isAr
                              ? `شقة ${sourceAptNumber}`
                              : `Apt ${sourceAptNumber}`}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-3 flex flex-col gap-2 border-t border-[#E4E0D7] pt-3 sm:flex-row sm:items-center">
                    <select
                      value={chosenNum || ''}
                      onChange={(e) => {
                        setErrorMsg(null);
                        setSelectedTargets((prev) => ({
                          ...prev,
                          [booking.ref]: Number(e.target.value) || 0,
                        }));
                      }}
                      aria-label={isAr ? 'اختيار الشقة الجديدة' : 'Select target apartment'}
                      className="h-[42px] min-w-0 flex-1 cursor-pointer rounded-full border-2 border-[#C6C0B4] bg-[#FAF9F6] px-3.5 text-[12px] font-bold text-[#232427] focus:border-[#8F6309] focus:bg-white focus:outline-none"
                    >
                      <option value="">
                        {isAr ? 'اختر الشقة المستهدفة...' : 'Choose target apartment...'}
                      </option>
                      {groupedApts.map(({ cat, items }) => (
                        <optgroup key={cat.id} label={isAr ? cat.ar : cat.en}>
                          {items.map((apt) => {
                            if (bookingApts.includes(apt.number)) return null;
                            const clash = findConflictBooking(
                              apt.number,
                              booking.checkIn,
                              booking.checkOut,
                              booking.ref
                            );
                            const closed = hasClosureInRange(
                              apt.number,
                              apt.category,
                              booking.checkIn,
                              booking.checkOut
                            );
                            const suffix = closed
                              ? isAr
                                ? ' — مغلقة'
                                : ' — Closed'
                              : clash
                                ? isAr
                                  ? ' — محجوزة'
                                  : ' — Occupied'
                                : isAr
                                  ? ' — متاحة'
                                  : ' — Available';
                            return (
                              <option key={apt.id} value={apt.number}>
                                {isAr ? apt.ar.name : apt.en.name}
                                {suffix}
                              </option>
                            );
                          })}
                        </optgroup>
                      ))}
                    </select>

                    <button
                      type="button"
                      disabled={!canTransfer || movingRef !== null}
                      onClick={async () => {
                        if (!targetApt || movingRef !== null) return;
                        if (closedConflict) {
                          setErrorMsg(
                            isAr
                              ? `تعذر النقل: ${targetApt.ar.name} مغلقة خلال فترة هذا الحجز.`
                              : `Cannot transfer: ${targetApt.en.name} is closed during these dates.`
                          );
                          return;
                        }
                        if (conflictBooking) {
                          setErrorMsg(
                            isAr
                              ? `تعذر النقل: ${targetApt.ar.name} محجوزة للضيف ${conflictBooking.guestAr} (${conflictBooking.ref}).`
                              : `Cannot transfer: ${targetApt.en.name} is booked by ${conflictBooking.guestEn} (${conflictBooking.ref}).`
                          );
                          return;
                        }
                        setErrorMsg(null);
                        setMovingRef(booking.ref);
                        try {
                          const res = await onMoveBooking(booking, sourceAptNumber, targetApt);
                          if (!res.ok) {
                            setErrorMsg(
                              isAr
                                ? res.errorAr ||
                                    'تعذّر نقل الحجز بعد التحقق من قاعدة البيانات. يرجى اختيار شقة أو تواريخ أخرى.'
                                : res.errorEn ||
                                    'Transfer failed after verifying Firestore availability. Please pick another unit.'
                            );
                            return;
                          }
                          setSelectedTargets((prev) => {
                            const next = { ...prev };
                            delete next[booking.ref];
                            return next;
                          });
                        } catch {
                          setErrorMsg(
                            isAr
                              ? 'تعذّر تأكيد نقل الحجز في قاعدة البيانات. يرجى المحاولة مجدداً.'
                              : 'Could not confirm booking transfer in Firestore. Please try again.'
                          );
                        } finally {
                          setMovingRef(null);
                        }
                      }}
                      className={`${GOLD_BTN} sm:min-w-[148px]`}
                    >
                      {movingRef === booking.ref ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ArrowRightLeft className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {movingRef === booking.ref
                          ? isAr
                            ? 'جاري التحقق...'
                            : 'Verifying...'
                          : targetApt
                            ? isAr
                              ? `نقل إلى ${targetApt.number}`
                              : `Move to ${targetApt.number}`
                            : isAr
                              ? 'نقل الحجز'
                              : 'Move'}
                      </span>
                    </button>
                  </div>

                  {targetApt && (closedConflict || conflictBooking) && (
                    <p className="mt-2 flex items-center gap-1.5 rounded-xl border border-[#DA8A91] bg-[#FDEAEB] px-3 py-1.5 text-[11.5px] font-bold text-[#8F212B]">
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {closedConflict
                          ? isAr
                            ? `${targetApt.ar.name} مغلقة خلال فترة هذا الحجز.`
                            : `${targetApt.en.name} is closed during these dates.`
                          : isAr
                            ? `يوجد تعارض مع حجز ${conflictBooking?.guestAr} (${conflictBooking?.ref}).`
                            : `Conflicts with ${conflictBooking?.guestEn} (${conflictBooking?.ref}).`}
                      </span>
                    </p>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="border-t-2 border-[#E4E0D7] bg-white px-4 py-3 sm:px-6">
          <button type="button" onClick={onClose} className={`${WHITE_BTN} w-full`}>
            {isAr ? 'إغلاق' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ======================= MAIN GANTT BOOKING CALENDAR ======================= */
export function AdminBookingCalendarView({
  availabilityAptMap,
  lang,
  onUpdateStatus,
  onUpdatePayment,
  onSaveReservation,
}: AdminBookingCalendarViewProps) {
  const isAr = lang === 'ar';
  const { authReady, isAdmin } = useFirebaseAuth();
  const { apartments, categories } = useApartments();
  const {
    getClosureForApartmentDate,
    getNightlyPriceRule,
    ensurePeriodRulesForRange,
    periodRulesSyncError,
    periodRulesErrorAr,
    periodRulesErrorEn,
    retryPeriodRulesSync,
  } = usePeriodRules();

  const today = useMemo(() => new Date(), []);
  const todayStr = useMemo(() => toLocalDateStr(today), [today]);
  const availableYears = useMemo(() => {
    const base = today.getFullYear();
    return Array.from({ length: 7 }, (_, i) => base - 1 + i);
  }, [today]);

  const [selectedMonth, setSelectedMonth] = useState<number>(today.getMonth());
  const [selectedYear, setSelectedYear] = useState<number>(today.getFullYear());
  const [openDropdown, setOpenDropdown] = useState<'month' | 'year' | null>(null);

  const [onlyActiveApts, setOnlyActiveApts] = useState<boolean>(true);
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [showCancelled, setShowCancelled] = useState<boolean>(true);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [mobileView, setMobileView] = useState<'cards' | 'timeline'>('cards');
  const [timelineScroll, setTimelineScroll] = useState<{
    canPrev: boolean;
    canNext: boolean;
    progress: number;
    hasOverflow: boolean;
  }>({ canPrev: false, canNext: false, progress: 0, hasOverflow: false });

  const [showTransferModal, setShowTransferModal] = useState<boolean>(false);
  const [detailsBooking, setDetailsBooking] = useState<AdminReservation | null>(null);
  const [detailsMutating, setDetailsMutating] = useState<'status' | 'payment' | null>(null);
  const [detailsActionError, setDetailsActionError] = useState<string | null>(null);
  const [editModal, setEditModal] = useState<{
    open: boolean;
    mode: 'create' | 'edit';
    booking: AdminReservation | null;
  }>({ open: false, mode: 'create', booking: null });

  const [toast, setToast] = useState<{ text: string; tone: 'success' | 'warn' } | null>(
    null
  );

  // Month-scoped reservations fetched directly from Firestore (no global limit(200) cap)
  const [rawRangeBookings, setRawRangeBookings] = useState<AdminReservation[]>([]);
  const [isLoadingRange, setIsLoadingRange] = useState<boolean>(true);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [rangeReloadKey, setRangeReloadKey] = useState<number>(0);
  const activeRangeReqRef = useRef<number>(0);
  const langRef = useRef<AdminLang>(lang);
  langRef.current = lang;

  const selectorRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const dayHeaderRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const initialScrolledRef = useRef<boolean>(false);

  const showToast = useCallback((text: string, tone: 'success' | 'warn' = 'success') => {
    setToast({ text, tone });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 3200);
  }, []);

  // Close month/year dropdowns on outside click or Escape
  useEffect(() => {
    if (!openDropdown) return;
    function onDocClick(e: MouseEvent) {
      if (selectorRef.current && !selectorRef.current.contains(e.target as Node)) {
        setOpenDropdown(null);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpenDropdown(null);
    }
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [openDropdown]);

  // Month bounds & day columns
  const daysInMonth = useMemo(
    () => getDaysInMonth(selectedYear, selectedMonth),
    [selectedYear, selectedMonth]
  );

  const monthStartIso = useMemo(
    () => formatIso(selectedYear, selectedMonth, 1),
    [selectedYear, selectedMonth]
  );

  const monthEndIso = useMemo(
    () => formatIso(selectedYear, selectedMonth, daysInMonth),
    [selectedYear, selectedMonth, daysInMonth]
  );

  const monthEndExclusiveIso = useMemo(() => {
    const nextMonth = new Date(selectedYear, selectedMonth + 1, 1);
    return toLocalDateStr(nextMonth);
  }, [selectedYear, selectedMonth]);

  // Ensure closures & seasonal prices covering this exact month (past or future) are loaded.
  useEffect(() => {
    void ensurePeriodRulesForRange(monthStartIso, monthEndIso);
  }, [ensurePeriodRulesForRange, monthStartIso, monthEndIso, rangeReloadKey]);

  // Fetch ALL bookings overlapping the visible month directly from Firestore.
  useEffect(() => {
    if (!authReady || !isAdmin) {
      setIsLoadingRange(false);
      return;
    }

    const reqId = activeRangeReqRef.current + 1;
    activeRangeReqRef.current = reqId;
    let cancelled = false;

    setIsLoadingRange(true);
    setRangeError(null);

    void fetchReservationsForRange(monthStartIso, monthEndExclusiveIso)
      .then((result) => {
        if (cancelled || activeRangeReqRef.current !== reqId) return;
        setRawRangeBookings(result.reservations);
        setRangeError(null);
      })
      .catch((err) => {
        if (cancelled || activeRangeReqRef.current !== reqId) return;
        const isArNow = langRef.current === 'ar';
        if (err instanceof ReservationSyncError && err.code === 'offline') {
          setRangeError(
            isArNow
              ? 'لا يوجد اتصال بالإنترنت حالياً. تعذّر تحميل حجوزات هذا الشهر من Firestore.'
              : 'You are currently offline. Could not load this month’s bookings from Firestore.'
          );
        } else if (err instanceof ReservationSyncError && err.code === 'timeout') {
          setRangeError(
            isArNow
              ? 'انتهت مهلة تحميل حجوزات هذا الشهر من Firestore. يرجى إعادة المحاولة.'
              : 'Timed out loading this month’s bookings from Firestore. Please retry.'
          );
        } else {
          setRangeError(
            isArNow
              ? 'تعذّر تحميل حجوزات هذا الشهر من Firestore. تحقّق من الاتصال والصلاحيات وأعد المحاولة.'
              : 'Failed to load this month’s bookings from Firestore. Check your connection and permissions, then retry.'
          );
        }
        setRawRangeBookings([]);
      })
      .finally(() => {
        if (!cancelled && activeRangeReqRef.current === reqId) {
          setIsLoadingRange(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [authReady, isAdmin, monthStartIso, monthEndExclusiveIso, rangeReloadKey]);

  // Enrich legacy multi-apartment bookings using live availability map without re-querying Firestore.
  const rangeReservations = useMemo<AdminReservation[]>(() => {
    if (!availabilityAptMap) return rawRangeBookings;
    return rawRangeBookings.map((r) => {
      if (r.aptNumbers && r.aptNumbers.length > 1) return r;
      const fromAvail = availabilityAptMap[r.ref];
      if (!fromAvail || fromAvail.length <= 1) return r;
      const merged = normalizeAptNumbers(r.aptNumber, fromAvail);
      return {
        ...r,
        aptNumber: merged[0],
        aptNumbers: merged,
        apartmentsCount: Math.max(merged.length, r.apartmentsCount || 1),
      };
    });
  }, [rawRangeBookings, availabilityAptMap]);

  const applyConfirmedBookingToRange = useCallback(
    (saved: AdminReservation) => {
      const overlapsVisibleMonth = matchesCalendarRange(
        saved,
        monthStartIso,
        monthEndExclusiveIso
      );
      setRawRangeBookings((prev) => {
        const without = prev.filter((item) => item.ref !== saved.ref);
        if (!overlapsVisibleMonth) return without;
        return [...without, saved].sort(
          (a, b) => a.checkIn.localeCompare(b.checkIn) || a.ref.localeCompare(b.ref)
        );
      });
    },
    [monthStartIso, monthEndExclusiveIso]
  );

  const monthDays = useMemo(() => {
    const names = isAr ? ARABIC_DAYS_SHORT : ENGLISH_DAYS_SHORT;
    const monthShort = isAr
      ? ARABIC_MONTHS[selectedMonth]
      : ENGLISH_MONTHS_SHORT[selectedMonth];

    return Array.from({ length: daysInMonth }, (_, i) => {
      const dayNumber = i + 1;
      const iso = formatIso(selectedYear, selectedMonth, dayNumber);
      const weekdayIdx = new Date(selectedYear, selectedMonth, dayNumber).getDay();
      return {
        dayNumber,
        iso,
        weekday: names[weekdayIdx],
        monthShort,
        isWeekend: weekdayIdx === 5 || weekdayIdx === 6,
        isToday: iso === todayStr,
      };
    });
  }, [daysInMonth, isAr, selectedMonth, selectedYear, todayStr]);

  // Scroll horizontally to Today cleanly without moving the window vertically
  const scrollToDay = useCallback((dayNum: number) => {
    const container = scrollContainerRef.current;
    const target = dayHeaderRefs.current[dayNum];
    if (!container || !target) return;
    const cRect = container.getBoundingClientRect();
    const tRect = target.getBoundingClientRect();
    const currentOffset = tRect.left - cRect.left + container.scrollLeft;
    const desiredLeft = currentOffset - cRect.width / 2 + tRect.width / 2;
    container.scrollTo({ left: desiredLeft, behavior: 'smooth' });
  }, []);

  useEffect(() => {
    if (
      !initialScrolledRef.current &&
      selectedMonth === today.getMonth() &&
      selectedYear === today.getFullYear()
    ) {
      initialScrolledRef.current = true;
      window.requestAnimationFrame(() => {
        scrollToDay(today.getDate());
      });
    }
  }, [scrollToDay, selectedMonth, selectedYear, today]);

  const handleJumpToday = useCallback(() => {
    const now = new Date();
    setSelectedMonth(now.getMonth());
    setSelectedYear(now.getFullYear());
    setOpenDropdown(null);
    window.setTimeout(() => scrollToDay(now.getDate()), 80);
  }, [scrollToDay]);

  const syncTimelineScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const hasOverflow = maxScroll > 4;
    if (!hasOverflow) {
      setTimelineScroll({
        canPrev: false,
        canNext: false,
        progress: 0,
        hasOverflow: false,
      });
      return;
    }
    const offset = Math.min(maxScroll, Math.max(0, Math.abs(el.scrollLeft)));
    setTimelineScroll({
      canPrev: offset > 4,
      canNext: maxScroll - offset > 4,
      progress: offset / maxScroll,
      hasOverflow: true,
    });
  }, []);

  const panTimeline = useCallback(
    (direction: 'prev' | 'next') => {
      const el = scrollContainerRef.current;
      if (!el) return;
      const step = Math.max(260, Math.round(el.clientWidth * 0.62));
      const sign = direction === 'next' ? 1 : -1;
      // In RTL (dir="rtl"), advancing toward later days moves scrollLeft negatively.
      const delta = isAr ? -sign * step : sign * step;
      el.scrollBy({ left: delta, behavior: 'smooth' });
    },
    [isAr]
  );

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    syncTimelineScroll();
    const rafId = window.requestAnimationFrame(syncTimelineScroll);
    const onScroll = () => syncTimelineScroll();
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onScroll) : null;
    observer?.observe(el);
    return () => {
      window.cancelAnimationFrame(rafId);
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      observer?.disconnect();
    };
  }, [syncTimelineScroll, daysInMonth, selectedMonth, selectedYear, mobileView, isLoadingRange]);

  const isAtMinBound =
    selectedYear === availableYears[0] && selectedMonth === 0;
  const isAtMaxBound =
    selectedYear === availableYears[availableYears.length - 1] &&
    selectedMonth === 11;

  const handlePrevMonth = () => {
    if (selectedMonth === 0) {
      if (selectedYear > availableYears[0]) {
        setSelectedYear((y) => y - 1);
        setSelectedMonth(11);
      }
    } else {
      setSelectedMonth((m) => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (selectedMonth === 11) {
      if (selectedYear < availableYears[availableYears.length - 1]) {
        setSelectedYear((y) => y + 1);
        setSelectedMonth(0);
      }
    } else {
      setSelectedMonth((m) => m + 1);
    }
  };

  // Visible reservations overlapping the selected month
  const monthBookings = useMemo(() => {
    return rangeReservations.filter((b) => {
      if (!showCancelled && b.status === 'cancelled') return false;
      return matchesCalendarRange(b, monthStartIso, monthEndExclusiveIso);
    });
  }, [rangeReservations, monthStartIso, monthEndExclusiveIso, showCancelled]);

  // Group month bookings under ALL apartments reserved in each booking (multi-apartment support)
  const bookingsByApt = useMemo(() => {
    const map = new Map<number, AdminReservation[]>();
    for (const b of monthBookings) {
      const aptNums = normalizeAptNumbers(b.aptNumber, b.aptNumbers);
      for (const num of aptNums) {
        const list = map.get(num);
        if (list) {
          if (!list.some((existing) => existing.ref === b.ref)) list.push(b);
        } else {
          map.set(num, [b]);
        }
      }
    }
    return map;
  }, [monthBookings]);

  // Determine which apartments have any active booking (including group bookings) OR closure in the visible month
  const activeAptNumbers = useMemo(() => {
    const set = new Set<number>();
    for (const b of monthBookings) {
      for (const num of normalizeAptNumbers(b.aptNumber, b.aptNumbers)) {
        set.add(num);
      }
    }
    for (const apt of apartments) {
      if (set.has(apt.number)) continue;
      for (let d = 1; d <= daysInMonth; d += 1) {
        const iso = formatIso(selectedYear, selectedMonth, d);
        if (getClosureForApartmentDate(apt.number, apt.category, iso)) {
          set.add(apt.number);
          break;
        }
      }
    }
    return set;
  }, [apartments, daysInMonth, getClosureForApartmentDate, monthBookings, selectedMonth, selectedYear]);

  // Filtered apartments grouped by dynamic categories
  const groupedApartments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    const filtered = apartments
      .filter((apt) => {
        if (selectedCategory !== 'all' && apt.category !== selectedCategory) return false;
        if (onlyActiveApts && !q && !activeAptNumbers.has(apt.number)) return false;
        if (q) {
          const aptBookings = bookingsByApt.get(apt.number) ?? [];
          const matchesApt =
            String(apt.number).includes(q) ||
            apt.ar.name.toLowerCase().includes(q) ||
            apt.en.name.toLowerCase().includes(q) ||
            apt.ar.categoryLabel.toLowerCase().includes(q) ||
            apt.en.categoryLabel.toLowerCase().includes(q);
          const matchesGuest = aptBookings.some(
            (b) =>
              b.guestAr.toLowerCase().includes(q) ||
              b.guestEn.toLowerCase().includes(q) ||
              b.ref.toLowerCase().includes(q)
          );
          if (!matchesApt && !matchesGuest) return false;
        }
        return true;
      })
      .slice()
      .sort((a, b) => a.number - b.number);

    const groups: {
      id: string;
      label: string;
      dot: string;
      apartments: ManagedApartment[];
    }[] = [];

    const seen = new Set<string>();
    for (const cat of categories) {
      const items = filtered.filter((a) => a.category === cat.id);
      if (items.length > 0) {
        seen.add(cat.id);
        const tone = CATEGORY_BADGE_TONES[cat.tone] ?? CATEGORY_BADGE_TONES.gold;
        groups.push({
          id: cat.id,
          label: isAr ? cat.ar : cat.en,
          dot: tone.dot,
          apartments: items,
        });
      }
    }

    const leftovers = filtered.filter((a) => !seen.has(a.category));
    if (leftovers.length > 0) {
      groups.push({
        id: '__other__',
        label: isAr ? 'شقق أخرى' : 'Other Apartments',
        dot: 'bg-[#C89119]',
        apartments: leftovers,
      });
    }

    return { groups, totalShown: filtered.length };
  }, [
    apartments,
    categories,
    selectedCategory,
    onlyActiveApts,
    searchQuery,
    activeAptNumbers,
    bookingsByApt,
    isAr,
  ]);

  // Monthly KPI stats (all bookings intersecting the visible month)
  const monthStats = useMemo(() => {
    const overlapping = rangeReservations.filter(
      (b) =>
        b.checkIn &&
        b.checkOut &&
        b.checkOut > b.checkIn &&
        b.checkOut > monthStartIso &&
        b.checkIn <= monthEndIso
    );
    return {
      confirmed: overlapping.filter((b) => b.status === 'confirmed').length,
      pending: overlapping.filter((b) => b.status === 'pending').length,
      checkedIn: overlapping.filter((b) => b.status === 'checked_in').length,
      checkedOut: overlapping.filter((b) => b.status === 'checked_out').length,
      cancelled: overlapping.filter((b) => b.status === 'cancelled').length,
      revenue: overlapping
        .filter((b) => b.status !== 'cancelled')
        .reduce((sum, b) => sum + b.total, 0),
    };
  }, [rangeReservations, monthStartIso, monthEndIso]);

  const allCollapsed =
    groupedApartments.groups.length > 0 &&
    groupedApartments.groups.every((g) => Boolean(collapsedGroups[g.id]));

  const toggleAllGroups = () => {
    if (allCollapsed) {
      setCollapsedGroups({});
    } else {
      const next: Record<string, boolean> = {};
      for (const g of groupedApartments.groups) next[g.id] = true;
      setCollapsedGroups(next);
    }
  };

  const syncedDetails = detailsBooking
    ? rangeReservations.find((r) => r.ref === detailsBooking.ref) ?? null
    : null;

  const PrevIcon = isAr ? ChevronRight : ChevronLeft;
  const NextIcon = isAr ? ChevronLeft : ChevronRight;
  const tableWidth = `calc(var(--unit-w) + (${daysInMonth} * var(--col-w)))`;

  return (
    <CalendarErrorBoundary isAr={isAr}>
      <div className="space-y-4">
        {/* Toast feedback */}
        {toast && (
          <div
            role="status"
            className={`flex items-center justify-center gap-2 rounded-2xl border-2 px-4 py-2.5 text-[13px] font-bold shadow-sm ${
              toast.tone === 'warn'
                ? 'border-[#DA8A91] bg-[#FDEAEB] text-[#8F212B]'
                : 'border-[#79BE8C] bg-[#EBF7EE] text-[#165528]'
            }`}
          >
            {toast.tone === 'warn' ? (
              <AlertCircle className="h-4 w-4 shrink-0" />
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            )}
            <span>{toast.text}</span>
          </div>
        )}

        {/* 1. Compact Header Bar */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-[20px] font-extrabold tracking-tight text-[#232427] sm:text-[23px]">
              {isAr ? 'تقويم الحجوزات' : 'Booking Calendar'}
            </h2>
            <div className="mt-1 h-[3px] w-12 rounded-full bg-[#C89119]" />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowTransferModal(true)}
              className="inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full border-2 border-[#C89119] bg-[#FBF3DC] px-4 py-1.5 text-[12.5px] font-bold text-[#5C4005] transition-colors hover:bg-[#F4E3B6]"
            >
              <ArrowRightLeft className="h-3.5 w-3.5 text-[#8F6309]" strokeWidth={2.3} />
              <span>{isAr ? 'نقل الحجوزات' : 'Transfer'}</span>
            </button>

            <button
              type="button"
              onClick={handleJumpToday}
              className={WHITE_BTN}
            >
              <CalendarDays className="h-3.5 w-3.5 text-[#8F6309]" strokeWidth={2.3} />
              <span>{isAr ? 'اليوم' : 'Today'}</span>
            </button>

            <button
              type="button"
              onClick={() => setEditModal({ open: true, mode: 'create', booking: null })}
              className={GOLD_BTN}
            >
              <Plus className="h-4 w-4" strokeWidth={2.5} />
              <span>{isAr ? 'حجز جديد' : 'New Booking'}</span>
            </button>
          </div>
        </div>

        {/* 2. Sleek Custom Month & Year Selector Strip */}
        <section
          ref={selectorRef}
          aria-label={isAr ? 'اختيار الشهر والسنة' : 'Select month and year'}
          className="relative z-20 rounded-2xl border-2 border-[#C6C0B4] bg-white p-2.5 shadow-[0_8px_24px_-18px_rgba(35,36,39,0.2)] sm:p-3"
        >
          <div className="grid grid-cols-[42px_minmax(0,1fr)_42px] items-center gap-2 sm:flex sm:flex-nowrap">
            <button
              type="button"
              onClick={handlePrevMonth}
              disabled={isAtMinBound}
              aria-label={isAr ? 'الشهر السابق' : 'Previous month'}
              className="order-1 inline-flex h-[42px] w-[42px] shrink-0 cursor-pointer items-center justify-center rounded-xl border-2 border-[#C6C0B4] bg-[#FAF9F6] text-[#232427] transition-colors hover:border-[#8F6309] hover:bg-[#FBF3DC] disabled:cursor-not-allowed disabled:opacity-35 sm:order-none"
            >
              <PrevIcon className="h-4.5 w-4.5" strokeWidth={2.4} />
            </button>

            {/* Custom Month Dropdown */}
            <div className="order-2 min-w-0 flex-1 sm:relative sm:order-none">
              <button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={openDropdown === 'month'}
                onClick={() =>
                  setOpenDropdown((prev) => (prev === 'month' ? null : 'month'))
                }
                className={`group flex h-[42px] w-full cursor-pointer items-center justify-center gap-2.5 rounded-xl border-2 px-4 transition-all duration-150 ease-out active:scale-[0.985] ${
                  openDropdown === 'month'
                    ? 'border-[#8F6309] bg-[#FBF3DC] text-[#4A3203] shadow-[0_0_0_3px_rgba(200,145,25,0.16)]'
                    : 'border-[#C6C0B4] bg-[#FAF9F6] text-[#232427] hover:border-[#8F6309] hover:bg-[#FBF3DC]/65'
                }`}
              >
                <CalendarDays
                  className={`h-4 w-4 shrink-0 transition-colors ${
                    openDropdown === 'month'
                      ? 'text-[#8F6309]'
                      : 'text-[#A27008] group-hover:text-[#8F6309]'
                  }`}
                  strokeWidth={2.3}
                />
                <span className="truncate text-[14px] font-extrabold leading-none tracking-tight sm:text-[14.5px]">
                  {isAr ? ARABIC_MONTHS[selectedMonth] : ENGLISH_MONTHS[selectedMonth]}
                </span>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-[#8F6309] transition-transform duration-200 ease-out ${
                    openDropdown === 'month' ? 'rotate-180' : ''
                  }`}
                  strokeWidth={2.4}
                />
              </button>

              {openDropdown === 'month' && (
                <div
                  role="listbox"
                  aria-label={isAr ? 'قائمة الشهور' : 'Months list'}
                  className="absolute inset-x-0 top-full z-40 mt-2 overflow-hidden rounded-2xl border-2 border-[#C89119] bg-white shadow-[0_22px_50px_-16px_rgba(35,36,39,0.3)] sm:inset-x-auto sm:start-0 sm:w-[408px] sm:max-w-[calc(100vw-2.5rem)]"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-[#EAE4D7] bg-[#FAF8F3] px-3.5 py-2.5">
                    <span className="flex items-center gap-1.5 text-[12px] font-extrabold text-[#4A3203]">
                      <CalendarDays className="h-3.5 w-3.5 text-[#8F6309]" strokeWidth={2.4} />
                      <span>{isAr ? 'اختر الشهر' : 'Select month'}</span>
                    </span>
                    <span className="rounded-md border border-[#DFD8CA] bg-white px-2 py-0.5 text-[11px] font-extrabold text-[#6B665D] tabular-nums">
                      {selectedYear}
                    </span>
                  </div>

                  <div className="grid max-h-[65vh] grid-cols-2 gap-1.5 overflow-y-auto overscroll-contain p-2.5 sm:grid-cols-3 sm:gap-2 sm:p-3">
                    {(isAr ? ARABIC_MONTHS : ENGLISH_MONTHS).map((monthName, idx) => {
                      const isSelected = selectedMonth === idx;
                      const isThisMonth =
                        selectedYear === today.getFullYear() && idx === today.getMonth();
                      const exactDays = getDaysInMonth(selectedYear, idx);
                      return (
                        <button
                          key={monthName}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => {
                            setSelectedMonth(idx);
                            setOpenDropdown(null);
                          }}
                          className={`group flex min-h-[64px] cursor-pointer flex-col items-start justify-between gap-1 rounded-xl border px-3 py-2 text-start transition-all duration-150 ease-out active:scale-[0.98] ${
                            isSelected
                              ? 'border-[#8F6309] bg-[linear-gradient(180deg,#FBF2DA_0%,#F1DFB0_100%)] text-[#4A3203] shadow-[0_6px_14px_-8px_rgba(143,99,9,0.5)]'
                              : isThisMonth
                                ? 'border-[#C89119]/75 bg-[#FDF9EE] text-[#232427] hover:border-[#8F6309] hover:bg-[#FBF3DC]'
                                : 'border-[#E6E0D3] bg-[#FDFCFA] text-[#232427] hover:border-[#C89119] hover:bg-[#FBF6E8]'
                          }`}
                        >
                          <div className="flex w-full items-center justify-between gap-1.5">
                            <span
                              className={`text-[10.5px] font-extrabold tabular-nums ${
                                isSelected
                                  ? 'text-[#8F6309]'
                                  : isThisMonth
                                    ? 'text-[#A27008]'
                                    : 'text-[#8E897E] group-hover:text-[#8F6309]'
                              }`}
                            >
                              {pad2(idx + 1)}
                            </span>
                            {isSelected ? (
                              <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-[#8F6309] text-white">
                                <Check className="h-2.5 w-2.5" strokeWidth={3} />
                              </span>
                            ) : isThisMonth ? (
                              <span
                                title={isAr ? 'الشهر الحالي' : 'Current month'}
                                className="h-2 w-2 rounded-full bg-[#C89119]"
                              />
                            ) : null}
                          </div>

                          <div className="w-full min-w-0">
                            <p className="truncate text-[13px] font-extrabold leading-tight">
                              {monthName}
                            </p>
                            <p
                              className={`mt-0.5 text-[10px] font-semibold tabular-nums ${
                                isSelected ? 'text-[#6B4A06]' : 'text-[#7D786F]'
                              }`}
                            >
                              {exactDays} {isAr ? 'يوم' : 'days'}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Custom Year Dropdown */}
            <div className="relative order-4 col-span-2 min-w-0 sm:order-none sm:w-[122px] sm:flex-none">
              <button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={openDropdown === 'year'}
                onClick={() =>
                  setOpenDropdown((prev) => (prev === 'year' ? null : 'year'))
                }
                className={`flex h-[42px] w-full cursor-pointer items-center justify-between gap-1.5 rounded-xl border-2 px-3 transition-colors ${
                  openDropdown === 'year'
                    ? 'border-[#8F6309] bg-[#FBF3DC] text-[#5C4005]'
                    : 'border-[#C6C0B4] bg-[#FAF9F6] text-[#232427] hover:border-[#8F6309]'
                }`}
              >
                <span className="text-[13.5px] font-extrabold tabular-nums">
                  {selectedYear}
                </span>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-[#8F6309] transition-transform duration-150 ${
                    openDropdown === 'year' ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {openDropdown === 'year' && (
                <div
                  role="listbox"
                  aria-label={isAr ? 'قائمة السنوات' : 'Years list'}
                  className="absolute inset-x-0 top-full z-40 mt-1.5 divide-y divide-[#ECE7DC] overflow-hidden rounded-2xl border-2 border-[#C89119] bg-white shadow-xl"
                >
                  {availableYears.map((year) => {
                    const isSelected = selectedYear === year;
                    return (
                      <button
                        key={year}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => {
                          setSelectedYear(year);
                          setOpenDropdown(null);
                        }}
                        className={`flex min-h-[40px] w-full cursor-pointer items-center justify-between gap-1 px-3 py-1.5 transition-colors ${
                          isSelected
                            ? 'bg-[#FBF3DC] text-[#5C4005]'
                            : 'text-[#232427] hover:bg-[#FAF9F6]'
                        }`}
                      >
                        <span className="text-[13px] font-extrabold tabular-nums">
                          {year}
                        </span>
                        {isSelected && (
                          <Check className="h-3.5 w-3.5 text-[#8F6309]" strokeWidth={2.6} />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handleNextMonth}
              disabled={isAtMaxBound}
              aria-label={isAr ? 'الشهر التالي' : 'Next month'}
              className="order-3 inline-flex h-[42px] w-[42px] shrink-0 cursor-pointer items-center justify-center rounded-xl border-2 border-[#C6C0B4] bg-[#FAF9F6] text-[#232427] transition-colors hover:border-[#8F6309] hover:bg-[#FBF3DC] disabled:cursor-not-allowed disabled:opacity-35 sm:order-none"
            >
              <NextIcon className="h-4.5 w-4.5" strokeWidth={2.4} />
            </button>

            <button
              type="button"
              onClick={() => setRangeReloadKey((k) => k + 1)}
              disabled={isLoadingRange}
              title={isAr ? 'تحديث حجوزات الشهر من Firestore' : 'Refresh month bookings'}
              aria-label={isAr ? 'تحديث حجوزات الشهر' : 'Refresh month bookings'}
              className="order-5 inline-flex h-[42px] w-[42px] shrink-0 cursor-pointer items-center justify-center rounded-xl border-2 border-[#C6C0B4] bg-[#FAF9F6] text-[#8F6309] transition-colors hover:border-[#8F6309] hover:bg-[#FBF3DC] disabled:cursor-not-allowed disabled:opacity-60 sm:order-none"
            >
              <RefreshCw
                className={`h-4 w-4 ${isLoadingRange ? 'animate-spin' : ''}`}
                strokeWidth={2.3}
              />
            </button>
          </div>
        </section>

        {/* 3. Smart Filter & Compact Monthly Stats Strip */}
        <div className="rounded-2xl border-2 border-[#C6C0B4] bg-[#FAF9F6] p-3 sm:p-4">
          <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
            {/* Search */}
            <div className="relative flex-1 lg:max-w-sm">
              <Search className="pointer-events-none absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8F6309]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  isAr
                    ? 'ابحث برقم الشقة أو اسم الضيف أو الحجز...'
                    : 'Search apartment, guest, or booking ref...'
                }
                className="h-[40px] w-full rounded-full border-2 border-[#C6C0B4] bg-white pe-9 ps-10 text-[12.5px] font-semibold text-[#232427] placeholder:text-[#7D786F] focus:border-[#8F6309] focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label={isAr ? 'مسح البحث' : 'Clear search'}
                  className="absolute end-3 top-1/2 -translate-y-1/2 cursor-pointer rounded-full p-1 text-[#5D5E64] hover:bg-[#ECE7DC]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {/* Scope + Utility Toggles */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-full border-2 border-[#C6C0B4] bg-white p-0.5">
                <button
                  type="button"
                  onClick={() => setOnlyActiveApts(true)}
                  className={`cursor-pointer whitespace-nowrap rounded-full px-3 py-1.5 text-[11.5px] font-bold transition-colors ${
                    onlyActiveApts
                      ? 'bg-[#FBF3DC] text-[#5C4005] shadow-[inset_0_0_0_1px_#C89119]'
                      : 'text-[#5D5E64] hover:text-[#232427]'
                  }`}
                >
                  {isAr
                    ? `النشطة (${activeAptNumbers.size})`
                    : `Active (${activeAptNumbers.size})`}
                </button>
                <button
                  type="button"
                  onClick={() => setOnlyActiveApts(false)}
                  className={`cursor-pointer whitespace-nowrap rounded-full px-3 py-1.5 text-[11.5px] font-bold transition-colors ${
                    !onlyActiveApts
                      ? 'bg-[#FBF3DC] text-[#5C4005] shadow-[inset_0_0_0_1px_#C89119]'
                      : 'text-[#5D5E64] hover:text-[#232427]'
                  }`}
                >
                  {isAr
                    ? `الكل (${apartments.length})`
                    : `All (${apartments.length})`}
                </button>
              </div>

              <button
                type="button"
                onClick={() => setShowCancelled((prev) => !prev)}
                className={`inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border-2 px-3 py-1 text-[11.5px] font-bold transition-colors ${
                  showCancelled
                    ? 'border-[#DA8A91] bg-[#FDEAEB] text-[#8F212B]'
                    : 'border-[#C6C0B4] bg-white text-[#5D5E64]'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    showCancelled ? 'bg-[#C4505B]' : 'bg-[#B2ACA0]'
                  }`}
                />
                <span>{isAr ? 'الملغاة' : 'Cancelled'}</span>
              </button>

              <button
                type="button"
                onClick={toggleAllGroups}
                disabled={groupedApartments.groups.length === 0}
                className="inline-flex min-h-[36px] cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border-2 border-[#C6C0B4] bg-white px-3 py-1 text-[11.5px] font-bold text-[#232427] transition-colors hover:border-[#8F6309] disabled:opacity-45"
              >
                {allCollapsed ? (
                  <ChevronsUpDown className="h-3.5 w-3.5 text-[#8F6309]" />
                ) : (
                  <ChevronsDownUp className="h-3.5 w-3.5 text-[#8F6309]" />
                )}
                <span>
                  {allCollapsed
                    ? isAr
                      ? 'توسيع الكل'
                      : 'Expand'
                    : isAr
                      ? 'طيّ الكل'
                      : 'Collapse'}
                </span>
              </button>
            </div>
          </div>

          {/* Category filter pills + quick KPI counters */}
          <div className="mt-3 flex flex-col gap-2.5 border-t border-[#E4E0D7] pt-3 xl:flex-row xl:items-center xl:justify-between">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              <button
                type="button"
                onClick={() => setSelectedCategory('all')}
                className={`shrink-0 cursor-pointer whitespace-nowrap rounded-full border px-3 py-1 text-[11.5px] font-bold transition-colors ${
                  selectedCategory === 'all'
                    ? 'border-[#8F6309] bg-[#FBF3DC] text-[#5C4005]'
                    : 'border-[#D4CEC2] bg-white text-[#5D5E64] hover:border-[#8F6309]'
                }`}
              >
                {isAr ? 'جميع الفئات' : 'All Categories'}
              </button>
              {categories.map((cat) => {
                const active = selectedCategory === cat.id;
                const tone = CATEGORY_BADGE_TONES[cat.tone] ?? CATEGORY_BADGE_TONES.gold;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCategory(cat.id)}
                    className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-[11.5px] font-bold transition-colors ${
                      active
                        ? 'border-[#8F6309] bg-[#FBF3DC] text-[#5C4005]'
                        : 'border-[#D4CEC2] bg-white text-[#5D5E64] hover:border-[#8F6309]'
                    }`}
                  >
                    <span className={`h-2 w-2 rounded-full ${tone.dot}`} />
                    <span>{isAr ? cat.ar : cat.en}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold tabular-nums">
              <span className="inline-flex items-center gap-1 rounded-full border border-[#79BE8C] bg-[#EBF7EE] px-2.5 py-0.5 text-[#165528]">
                <span>{isAr ? 'مؤكد' : 'Confirmed'}</span>
                <strong className="font-extrabold">{monthStats.confirmed}</strong>
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-[#C89119] bg-[#FBF3DC] px-2.5 py-0.5 text-[#6B4A06]">
                <span>{isAr ? 'انتظار' : 'Pending'}</span>
                <strong className="font-extrabold">{monthStats.pending}</strong>
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-[#7BA3C9] bg-[#EEF5FB] px-2.5 py-0.5 text-[#1E4B73]">
                <span>{isAr ? 'مقيم' : 'In'}</span>
                <strong className="font-extrabold">{monthStats.checkedIn}</strong>
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-[#C89119] bg-white px-2.5 py-0.5 text-[#232427]">
                <span className="text-[#8F6309]">{isAr ? 'الإيراد' : 'Rev.'}</span>
                <strong className="font-extrabold">
                  {monthStats.revenue.toLocaleString()} {isAr ? 'ر.س' : 'SAR'}
                </strong>
              </span>
            </div>
          </div>
        </div>

        {/* Range Sync Error Banner */}
        {rangeError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-[#DA8A91] bg-[#FDEAEB] px-4 py-3 text-[12.5px] font-bold text-[#8F212B]"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{rangeError}</span>
            </div>
            <button
              type="button"
              onClick={() => setRangeReloadKey((k) => k + 1)}
              className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full border-2 border-[#DA8A91] bg-white px-3.5 text-[12px] font-extrabold text-[#8F212B] transition-colors hover:bg-[#FAD6D9]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{isAr ? 'إعادة المحاولة' : 'Retry'}</span>
            </button>
          </div>
        )}

        {/* Period Rules Sync Error Banner */}
        {periodRulesSyncError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-[#C89119] bg-[#FBF3DC] px-4 py-3 text-[12.5px] font-bold text-[#5C4005]"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#8F6309]" />
              <span>
                {isAr
                  ? periodRulesErrorAr ||
                    'تعذّر مزامنة قواعد الإغلاقات وأسعار الفترات حالياً. قد لا تظهر آخر التعديلات على التقويم.'
                  : periodRulesErrorEn ||
                    'Unable to sync period closures & pricing rules right now. Latest changes may not show on the calendar.'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                retryPeriodRulesSync();
                void ensurePeriodRulesForRange(monthStartIso, monthEndIso);
              }}
              className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full border-2 border-[#C89119] bg-white px-3.5 text-[12px] font-extrabold text-[#6B4A06] transition-colors hover:bg-[#F5E4B2]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{isAr ? 'إعادة المحاولة' : 'Retry'}</span>
            </button>
          </div>
        )}

        {/* 4. Horizontal Gantt / Tape-Chart Calendar */}
        <section
          aria-label={isAr ? 'جدول تقويم الحجوزات' : 'Booking timeline chart'}
          aria-busy={isLoadingRange || undefined}
          className="relative overflow-hidden rounded-3xl border-2 border-[#C6C0B4] bg-white shadow-[0_14px_34px_-24px_rgba(35,36,39,0.28)]"
        >
          {isLoadingRange && (
            <div className="flex items-center justify-center gap-2 border-b border-[#E4E0D7] bg-[#FBF3DC]/80 px-4 py-2 text-[12px] font-bold text-[#6B4A06]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#8F6309]" />
              <span>
                {isAr
                  ? `جاري تحميل حجوزات ${ARABIC_MONTHS[selectedMonth]} ${selectedYear} من Firestore...`
                  : `Loading ${ENGLISH_MONTHS[selectedMonth]} ${selectedYear} bookings from Firestore...`}
              </span>
            </div>
          )}

          {isLoadingRange && rangeReservations.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
              <Loader2 className="h-8 w-8 animate-spin text-[#8F6309]" />
              <p className="mt-3 text-[13.5px] font-bold text-[#5D5E64]">
                {isAr
                  ? `جاري تحميل جميع حجوزات ${ARABIC_MONTHS[selectedMonth]} ${selectedYear}...`
                  : `Loading all bookings for ${ENGLISH_MONTHS[selectedMonth]} ${selectedYear}...`}
              </p>
            </div>
          ) : groupedApartments.totalShown === 0 ? (
            <div className="px-6 py-14 text-center">
              <div className="mx-auto mb-3 inline-flex h-14 w-14 items-center justify-center rounded-2xl border-2 border-[#C89119] bg-[#FBF3DC] text-[#8F6309]">
                <CalendarDays className="h-7 w-7" />
              </div>
              <h3 className="text-[17px] font-extrabold text-[#232427]">
                {onlyActiveApts && !searchQuery
                  ? isAr
                    ? `لا توجد حجوزات أو إغلاقات في ${ARABIC_MONTHS[selectedMonth]} ${selectedYear}`
                    : `No bookings or closures in ${ENGLISH_MONTHS[selectedMonth]} ${selectedYear}`
                  : isAr
                    ? 'لا توجد شقق مطابقة للبحث'
                    : 'No matching apartments'}
              </h3>
              <p className="mx-auto mt-1.5 max-w-md text-[13px] font-semibold text-[#5D5E64]">
                {isAr
                  ? 'يمكنك عرض جميع الشقق لتصفح الجدول الكامل أو إضافة حجز جديد مباشرة.'
                  : 'Switch to show all apartments to browse the full chart, or create a new booking.'}
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                {onlyActiveApts && (
                  <button
                    type="button"
                    onClick={() => {
                      setOnlyActiveApts(false);
                      setSearchQuery('');
                      setSelectedCategory('all');
                    }}
                    className={WHITE_BTN}
                  >
                    {isAr
                      ? `عرض جميع الشقق (${apartments.length})`
                      : `Show All (${apartments.length})`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setEditModal({ open: true, mode: 'create', booking: null })
                  }
                  className={GOLD_BTN}
                >
                  <Plus className="h-4 w-4" />
                  <span>{isAr ? 'حجز جديد' : 'New Booking'}</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Mobile View Switcher (Cards default vs Timeline) */}
              <div className="flex items-center justify-between gap-2 border-b-2 border-[#E4E0D7] bg-[#FAF9F6] px-3 py-2.5 sm:hidden">
                <span className="truncate text-[11.5px] font-extrabold text-[#4A3203]">
                  {isAr
                    ? `${ARABIC_MONTHS[selectedMonth]} ${selectedYear}`
                    : `${ENGLISH_MONTHS[selectedMonth]} ${selectedYear}`}
                </span>
                <div
                  role="tablist"
                  aria-label={isAr ? 'طريقة عرض التقويم' : 'Calendar view mode'}
                  className="inline-flex shrink-0 items-center rounded-xl border border-[#C6C0B4] bg-white p-0.5"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mobileView === 'cards'}
                    onClick={() => setMobileView('cards')}
                    className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[11.5px] font-extrabold transition-colors ${
                      mobileView === 'cards'
                        ? 'bg-[#FBF3DC] text-[#5C4005] shadow-2xs'
                        : 'text-[#6C6A64]'
                    }`}
                  >
                    <LayoutList className="h-3.5 w-3.5" strokeWidth={2.4} />
                    <span>{isAr ? 'بطاقات' : 'Cards'}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mobileView === 'timeline'}
                    onClick={() => setMobileView('timeline')}
                    className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[11.5px] font-extrabold transition-colors ${
                      mobileView === 'timeline'
                        ? 'bg-[#FBF3DC] text-[#5C4005] shadow-2xs'
                        : 'text-[#6C6A64]'
                    }`}
                  >
                    <CalendarRange className="h-3.5 w-3.5" strokeWidth={2.4} />
                    <span>{isAr ? 'جدول' : 'Grid'}</span>
                  </button>
                </div>
              </div>

              {/* Desktop & Tablet Horizontal Arrow Navigation Strip */}
              <div className="hidden items-center justify-between gap-3 border-b-2 border-[#E4E0D7] bg-[#FAF9F6] px-3.5 py-2 sm:flex">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="truncate text-[11.5px] font-bold text-[#5D5E64]">
                    {isAr
                      ? `أيام ${ARABIC_MONTHS[selectedMonth]} (${daysInMonth} يوماً)`
                      : `${ENGLISH_MONTHS[selectedMonth]} (${daysInMonth} days)`}
                  </span>
                  {timelineScroll.hasOverflow && (
                    <div
                      aria-hidden="true"
                      className="relative h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-[#E3DDD0] md:w-36"
                    >
                      <span
                        className="absolute inset-y-0 w-[32%] rounded-full bg-[#C89119] transition-[inset-inline-start] duration-150"
                        style={{
                          insetInlineStart: `${timelineScroll.progress * 68}%`,
                        }}
                      />
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => panTimeline('prev')}
                    disabled={!timelineScroll.canPrev}
                    aria-label={isAr ? 'التنقل للأيام السابقة' : 'Scroll to earlier days'}
                    className="inline-flex h-9 cursor-pointer items-center justify-center gap-1 rounded-xl border-2 border-[#C6C0B4] bg-white px-2.5 text-[12px] font-extrabold text-[#232427] transition-all hover:border-[#8F6309] hover:bg-[#FBF3DC] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-35 md:px-3"
                  >
                    <PrevIcon className="h-4 w-4 text-[#8F6309]" strokeWidth={2.5} />
                    <span className="hidden md:inline">
                      {isAr ? 'السابق' : 'Prev'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => panTimeline('next')}
                    disabled={!timelineScroll.canNext}
                    aria-label={isAr ? 'التنقل للأيام التالية' : 'Scroll to later days'}
                    className="inline-flex h-9 cursor-pointer items-center justify-center gap-1 rounded-xl border-2 border-[#C6C0B4] bg-white px-2.5 text-[12px] font-extrabold text-[#232427] transition-all hover:border-[#8F6309] hover:bg-[#FBF3DC] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-35 md:px-3"
                  >
                    <span className="hidden md:inline">
                      {isAr ? 'التالي' : 'Next'}
                    </span>
                    <NextIcon className="h-4 w-4 text-[#8F6309]" strokeWidth={2.5} />
                  </button>
                </div>
              </div>

              {/* Dedicated Mobile Responsive Apartment Schedule Cards */}
              <div
                className={
                  mobileView === 'cards'
                    ? 'divide-y-2 divide-[#E4E0D7] sm:hidden'
                    : 'hidden'
                }
              >
                {groupedApartments.groups.map((group) => {
                  const isExpanded = !collapsedGroups[group.id];
                  return (
                    <div key={`m-${group.id}`} className="bg-white">
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedGroups((prev) => ({
                            ...prev,
                            [group.id]: !prev[group.id],
                          }))
                        }
                        className="flex w-full cursor-pointer items-center justify-between gap-2 bg-[#F4EFE5] px-3.5 py-2.5 text-start transition-colors active:bg-[#EAE1D0]"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span
                            className={`h-2.5 w-2.5 shrink-0 rounded-full ${group.dot}`}
                          />
                          <span className="truncate text-[13px] font-extrabold text-[#232427]">
                            {group.label}
                          </span>
                          <span className="rounded-full bg-white/85 px-2 py-0.5 text-[10.5px] font-bold text-[#6C6A64] tabular-nums">
                            {group.apartments.length}
                          </span>
                        </span>
                        {isExpanded ? (
                          <ChevronUp className="h-4 w-4 shrink-0 text-[#8F6309]" />
                        ) : (
                          <ChevronDown className="h-4 w-4 shrink-0 text-[#8F6309]" />
                        )}
                      </button>

                      {isExpanded && (
                        <div className="space-y-3 bg-[#FAF9F6] p-3">
                          {group.apartments.map((apt) => {
                            const aptBookings = bookingsByApt.get(apt.number) ?? [];
                            const { placed } = layoutApartmentBookings(
                              aptBookings,
                              monthStartIso,
                              monthEndExclusiveIso,
                              daysInMonth
                            );
                            const closureRanges = buildMobileDateRanges(
                              monthDays,
                              (iso) =>
                                getClosureForApartmentDate(apt.number, apt.category, iso),
                              (c) => c.id || c.label || 'closed'
                            );
                            const priceRanges = buildMobileDateRanges(
                              monthDays,
                              (iso) => {
                                if (
                                  getClosureForApartmentDate(apt.number, apt.category, iso)
                                ) {
                                  return null;
                                }
                                return getNightlyPriceRule(apt.number, apt.category, iso);
                              },
                              (p) => `${p.id}-${p.nightlyRate}`
                            );
                            const activeCount = placed.filter(
                              (item) => item.booking.status !== 'cancelled'
                            ).length;

                            return (
                              <article
                                key={`m-apt-${apt.id}`}
                                className="overflow-hidden rounded-2xl border-[1.5px] border-[#C6BEB0] bg-white shadow-[0_6px_18px_-14px_rgba(35,36,39,0.28)]"
                              >
                                {/* Apartment Header */}
                                <div className="flex items-center justify-between gap-2 border-b-[1.5px] border-[#E4DDD0] bg-[#FDFCFA] px-3.5 py-2.5">
                                  <div className="min-w-0">
                                    <h4 className="truncate text-[14px] font-extrabold text-[#232427]">
                                      {isAr ? apt.ar.name : apt.en.name}
                                    </h4>
                                    <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-[#6C6A64] tabular-nums">
                                      <span>
                                        {apt.nightlyPrice} {isAr ? 'ر.س' : 'SAR'} /{' '}
                                        {isAr ? 'ليلة' : 'night'}
                                      </span>
                                      <span className="text-[#C6C0B4]">·</span>
                                      <span>
                                        {isAr ? `الدور ${apt.floor}` : `Floor ${apt.floor}`}
                                      </span>
                                    </p>
                                  </div>
                                  <span
                                    className={`shrink-0 rounded-full border px-2.5 py-1 text-[10.5px] font-extrabold tabular-nums ${
                                      activeCount > 0
                                        ? 'border-[#C89119]/70 bg-[#FBF3DC] text-[#5C4005]'
                                        : closureRanges.length > 0
                                          ? 'border-[#DA8A91] bg-[#FDEAEB] text-[#8F212B]'
                                          : 'border-[#79BE8C] bg-[#EBF7EE] text-[#165528]'
                                    }`}
                                  >
                                    {activeCount > 0
                                      ? isAr
                                        ? `${activeCount} ${activeCount === 1 ? 'حجز' : 'حجوزات'}`
                                        : `${activeCount} ${activeCount === 1 ? 'booking' : 'bookings'}`
                                      : closureRanges.length > 0
                                        ? isAr
                                          ? 'إغلاق'
                                          : 'Closed'
                                        : isAr
                                          ? 'متاحة'
                                          : 'Available'}
                                  </span>
                                </div>

                                <div className="space-y-2 p-3">
                                  {/* Grouped Period Closures */}
                                  {closureRanges.map((cr) => (
                                    <button
                                      key={`m-cl-${cr.fromIso}-${cr.toIso}`}
                                      type="button"
                                      onClick={() =>
                                        showToast(
                                          isAr
                                            ? `${apt.ar.name} مغلقة من ${cr.fromIso} إلى ${cr.toIso}${
                                                cr.item.label ? ` — ${cr.item.label}` : ''
                                              }`
                                            : `${apt.en.name} closed ${cr.fromIso} to ${cr.toIso}${
                                                cr.item.label ? ` — ${cr.item.label}` : ''
                                              }`,
                                          'warn'
                                        )
                                      }
                                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[#DA8A91] bg-[#FDEAEB]/85 px-3 py-2 text-start text-[11.5px] font-bold text-[#8F212B]"
                                    >
                                      <span className="flex min-w-0 items-center gap-1.5">
                                        <Lock className="h-3.5 w-3.5 shrink-0" />
                                        <span className="truncate">
                                          {isAr ? 'مغلق' : 'Closed'}
                                          {cr.item.label ? ` · ${cr.item.label}` : ''}
                                        </span>
                                      </span>
                                      <span
                                        dir="ltr"
                                        className="shrink-0 text-[10.5px] font-extrabold tabular-nums"
                                      >
                                        {cr.fromIso === cr.toIso
                                          ? cr.fromIso.slice(5)
                                          : `${cr.fromIso.slice(5)} → ${cr.toIso.slice(5)}`}
                                      </span>
                                    </button>
                                  ))}

                                  {/* Grouped Period Price Rules */}
                                  {priceRanges.map((pr) => (
                                    <div
                                      key={`m-pr-${pr.fromIso}-${pr.toIso}`}
                                      className="flex items-center justify-between gap-2 rounded-xl border border-[#C89119]/65 bg-[#FBF3DC]/75 px-3 py-2 text-[11.5px] font-bold text-[#5C4005]"
                                    >
                                      <span className="flex min-w-0 items-center gap-1.5">
                                        <Tag className="h-3.5 w-3.5 shrink-0 text-[#8F6309]" />
                                        <span className="truncate">
                                          {pr.item.nightlyRate} {isAr ? 'ر.س' : 'SAR'}
                                          {pr.item.label ? ` · ${pr.item.label}` : ''}
                                        </span>
                                      </span>
                                      <span
                                        dir="ltr"
                                        className="shrink-0 text-[10.5px] font-extrabold tabular-nums"
                                      >
                                        {pr.fromIso === pr.toIso
                                          ? pr.fromIso.slice(5)
                                          : `${pr.fromIso.slice(5)} → ${pr.toIso.slice(5)}`}
                                      </span>
                                    </div>
                                  ))}

                                  {/* Apartment Bookings */}
                                  {placed.length === 0 ? (
                                    closureRanges.length === 0 && (
                                      <p className="rounded-xl border border-dashed border-[#D6CFC0] bg-[#FAF9F6] px-3 py-3 text-center text-[11.5px] font-semibold text-[#7D786F]">
                                        {isAr
                                          ? 'لا توجد حجوزات خلال هذا الشهر'
                                          : 'No bookings this month'}
                                      </p>
                                    )
                                  ) : (
                                    placed.map((item) => {
                                      const { booking } = item;
                                      const meta = RES_STATUS_META[booking.status];
                                      const isCancelled = booking.status === 'cancelled';
                                      const bookingApts = normalizeAptNumbers(
                                        booking.aptNumber,
                                        booking.aptNumbers
                                      );
                                      const isGroupBooking = bookingApts.length > 1;
                                      const nightsVal =
                                        booking.nights ||
                                        Math.max(
                                          1,
                                          calcNights(booking.checkIn, booking.checkOut)
                                        );
                                      const pctStart = Math.max(
                                        0,
                                        Math.min(100, (item.startPos / daysInMonth) * 100)
                                      );
                                      const pctWidth = Math.max(
                                        4,
                                        Math.min(
                                          100 - pctStart,
                                          (item.effectiveSpan / daysInMonth) * 100
                                        )
                                      );

                                      return (
                                        <button
                                          key={`m-bk-${apt.id}-${booking.ref}`}
                                          type="button"
                                          onClick={() => setDetailsBooking(booking)}
                                          className={`flex w-full cursor-pointer flex-col gap-2 rounded-xl border-[1.5px] p-3 text-start transition-transform active:scale-[0.985] ${meta.bar} ${
                                            isCancelled ? 'border-dashed opacity-75' : ''
                                          }`}
                                        >
                                          <div className="flex items-start justify-between gap-2">
                                            <div className="flex min-w-0 items-center gap-2">
                                              <span
                                                className={`h-2.5 w-2.5 shrink-0 rounded-full ${meta.dot}`}
                                              />
                                              <span
                                                className={`truncate text-[13px] font-extrabold ${
                                                  isCancelled ? 'line-through' : ''
                                                }`}
                                              >
                                                {isAr ? booking.guestAr : booking.guestEn}
                                              </span>
                                            </div>
                                            <span className="shrink-0 rounded-full border border-current/25 bg-white/75 px-2 py-0.5 text-[10px] font-extrabold">
                                              {isAr ? meta.ar : meta.en}
                                            </span>
                                          </div>

                                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold">
                                            <span
                                              dir="ltr"
                                              className="inline-flex items-center gap-1 tabular-nums"
                                            >
                                              <Clock className="h-3 w-3 shrink-0 opacity-75" />
                                              <span>
                                                {booking.checkIn.slice(5)} (14:00) →{' '}
                                                {booking.checkOut.slice(5)} (12:00)
                                              </span>
                                            </span>
                                            <span className="flex items-center gap-1.5 tabular-nums">
                                              {isGroupBooking && (
                                                <span className="inline-flex items-center gap-0.5 rounded-full border border-current/25 bg-white/75 px-1.5 py-0.5 text-[9.5px] font-extrabold">
                                                  <Users className="h-2.5 w-2.5" />
                                                  <span>{bookingApts.length}</span>
                                                </span>
                                              )}
                                              <span className="opacity-85">
                                                {nightsVal}{' '}
                                                {isAr
                                                  ? nightsVal === 1
                                                    ? 'ليلة'
                                                    : 'ليالٍ'
                                                  : nightsVal === 1
                                                    ? 'night'
                                                    : 'nights'}
                                              </span>
                                            </span>
                                          </div>

                                          {/* Mini month position track showing exact half-day placement */}
                                          <div className="flex items-center gap-2">
                                            <span className="text-[9.5px] font-bold opacity-65 tabular-nums">
                                              1
                                            </span>
                                            <div className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-white/75">
                                              <span
                                                className={`absolute inset-y-0 rounded-full ${meta.dot}`}
                                                style={{
                                                  insetInlineStart: `${pctStart}%`,
                                                  width: `${pctWidth}%`,
                                                }}
                                              />
                                            </div>
                                            <span className="text-[9.5px] font-bold opacity-65 tabular-nums">
                                              {daysInMonth}
                                            </span>
                                          </div>
                                        </button>
                                      );
                                    })
                                  )}
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Desktop & Tablet Gantt Timeline Chart (also toggleable on mobile) */}
              <div
                ref={scrollContainerRef}
                className={`relative overflow-x-auto [--col-w:60px] [--unit-w:122px] sm:[--col-w:64px] sm:[--unit-w:160px] md:[--col-w:72px] ${
                  mobileView === 'cards' ? 'hidden sm:block' : 'block'
                }`}
              >
                <div style={{ width: tableWidth }} className="flex flex-col">
                  {/* Sticky Top Header Row: Apartment + Days 1..N */}
                  <div className="flex items-stretch border-b-2 border-[#BDB5A6] bg-[#FAF9F6]">
                    <div
                      style={{ width: 'var(--unit-w)' }}
                      className="sticky start-0 z-30 flex shrink-0 items-center justify-center border-e-2 border-[#C89119]/70 bg-[#FBF3DC] px-2 py-2.5 shadow-[4px_0_10px_-8px_rgba(35,36,39,0.2)]"
                    >
                      <span className="text-[12px] font-extrabold text-[#5C4005] sm:text-[13px]">
                        {isAr ? 'الشقة' : 'Apartment'}
                      </span>
                    </div>

                    <div className="flex">
                      {monthDays.map((day) => (
                        <div
                          key={day.iso}
                          ref={(el) => {
                            dayHeaderRefs.current[day.dayNumber] = el;
                          }}
                          style={{ width: 'var(--col-w)' }}
                          className={`flex shrink-0 flex-col items-center justify-center gap-0.5 border-e-[1.5px] border-[#C6BEB0] px-0.5 py-2 text-center ${
                            day.isToday
                              ? 'bg-[#FBF3DC]'
                              : day.isWeekend
                                ? 'bg-[#F2ECE1]'
                                : 'bg-[#FAF9F6]'
                          }`}
                        >
                          <span
                            className={`max-w-full truncate text-[9.5px] leading-tight sm:text-[10.5px] ${
                              day.isToday
                                ? 'font-extrabold text-[#8F6309]'
                                : 'font-semibold text-[#6C6A64]'
                            }`}
                          >
                            {day.weekday}
                          </span>
                          <span
                            className={`inline-flex min-w-[26px] items-center justify-center rounded-lg px-1.5 py-0.5 text-[11.5px] font-extrabold leading-none tabular-nums sm:text-[12.5px] ${
                              day.isToday
                                ? 'border border-[#8F6309] bg-[linear-gradient(180deg,#E6BF5A_0%,#C89119_55%,#A27008_100%)] text-[#1B1B1D] shadow-xs'
                                : 'text-[#232427]'
                            }`}
                          >
                            {day.dayNumber}
                          </span>
                          <span className="text-[8.5px] font-semibold leading-none text-[#7D786F] sm:text-[9.5px]">
                            {day.monthShort}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Collapsible Category Groups & Apartment Rows */}
                  {groupedApartments.groups.map((group) => {
                    const isExpanded = !collapsedGroups[group.id];
                    return (
                      <div key={group.id} className="flex flex-col">
                        {/* Group Header */}
                        <div className="flex items-stretch border-b-[1.5px] border-[#BEB6A7] bg-[#F5F1E8]">
                          <button
                            type="button"
                            onClick={() =>
                              setCollapsedGroups((prev) => ({
                                ...prev,
                                [group.id]: !prev[group.id],
                              }))
                            }
                            style={{ width: 'var(--unit-w)' }}
                            className="sticky start-0 z-20 flex shrink-0 cursor-pointer items-center justify-between gap-1.5 border-e-2 border-[#C89119]/60 bg-[#F2ECE1] px-2.5 py-2 text-start transition-colors hover:bg-[#EBE2D2]"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span
                                className={`h-2.5 w-2.5 shrink-0 rounded-full ${group.dot}`}
                              />
                              <span className="truncate text-[11px] font-extrabold text-[#232427] sm:text-[12px]">
                                {group.label}
                              </span>
                            </span>
                            {isExpanded ? (
                              <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[#8F6309]" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#8F6309]" />
                            )}
                          </button>

                          <div className="flex flex-1 items-center gap-2 px-3 text-[11px] font-bold text-[#6C6A64] tabular-nums">
                            <span>
                              {group.apartments.length}{' '}
                              {isAr ? 'شقة' : group.apartments.length === 1 ? 'apt' : 'apts'}
                            </span>
                            <span className="text-[#C6C0B4]">·</span>
                            <span>
                              {isAr
                                ? `${ARABIC_MONTHS[selectedMonth]} ${selectedYear} (${daysInMonth} يوماً)`
                                : `${ENGLISH_MONTHS[selectedMonth]} ${selectedYear} (${daysInMonth} days)`}
                            </span>
                          </div>
                        </div>

                        {/* Apartment Rows */}
                        {isExpanded &&
                          group.apartments.map((apt) => {
                            const aptBookings = bookingsByApt.get(apt.number) ?? [];
                            const { placed, laneCount } = layoutApartmentBookings(
                              aptBookings,
                              monthStartIso,
                              monthEndExclusiveIso,
                              daysInMonth
                            );
                            const rowHeight = Math.max(
                              56,
                              laneCount * LANE_HEIGHT +
                                Math.max(0, laneCount - 1) * LANE_GAP +
                                ROW_PAD_Y * 2
                            );

                            return (
                              <div
                                key={apt.id}
                                style={{ minHeight: `${rowHeight}px` }}
                                className="flex items-stretch border-b-[1.5px] border-[#C6BEB0] transition-colors hover:bg-[#FAF9F6]/60"
                              >
                                {/* Sticky Apartment Cell */}
                                <div
                                  style={{ width: 'var(--unit-w)' }}
                                  className="sticky start-0 z-20 flex shrink-0 flex-col justify-center border-e-2 border-[#C89119]/55 bg-white px-2.5 py-2 shadow-[4px_0_10px_-8px_rgba(35,36,39,0.14)] sm:px-3"
                                >
                                  <span className="truncate text-[12px] font-extrabold text-[#232427] sm:text-[13px]">
                                    {isAr ? apt.ar.name : apt.en.name}
                                  </span>
                                  <span className="mt-0.5 flex items-center gap-1.5 text-[10px] font-semibold text-[#7D786F] tabular-nums">
                                    <span>
                                      {apt.nightlyPrice} {isAr ? 'ر.س' : 'SAR'}
                                    </span>
                                    <span className="text-[#D4CEC2]">·</span>
                                    <span>
                                      {isAr ? `دور ${apt.floor}` : `F${apt.floor}`}
                                    </span>
                                  </span>
                                </div>

                                {/* Timeline Grid Row */}
                                <div
                                  style={{
                                    width: `calc(var(--col-w) * ${daysInMonth})`,
                                    minHeight: `${rowHeight}px`,
                                  }}
                                  className="relative flex items-stretch"
                                >
                                  {/* Background Day Cells (Closures & Period Prices) */}
                                  {monthDays.map((day) => {
                                    const closure = getClosureForApartmentDate(
                                      apt.number,
                                      apt.category,
                                      day.iso
                                    );
                                    const priceRule = closure
                                      ? null
                                      : getNightlyPriceRule(
                                          apt.number,
                                          apt.category,
                                          day.iso
                                        );

                                    return (
                                      <div
                                        key={day.iso}
                                        style={{
                                          width: 'var(--col-w)',
                                          ...(closure
                                            ? {
                                                backgroundImage:
                                                  'repeating-linear-gradient(-45deg, rgba(196,80,91,0.10), rgba(196,80,91,0.10) 6px, rgba(253,234,235,0.92) 6px, rgba(253,234,235,0.92) 12px)',
                                              }
                                            : {}),
                                        }}
                                        onClick={() => {
                                          if (closure) {
                                            showToast(
                                              isAr
                                                ? `${apt.ar.name} مغلقة يوم ${day.iso}${
                                                    closure.label ? ` — ${closure.label}` : ''
                                                  }`
                                                : `${apt.en.name} is closed on ${day.iso}${
                                                    closure.label ? ` — ${closure.label}` : ''
                                                  }`,
                                              'warn'
                                            );
                                          }
                                        }}
                                        title={
                                          closure
                                            ? `${isAr ? 'مغلق' : 'Closed'}${
                                                closure.label ? `: ${closure.label}` : ''
                                              }`
                                            : priceRule
                                              ? `${
                                                  priceRule.label ||
                                                  (isAr ? 'سعر فترة مخصص' : 'Custom rate')
                                                }: ${priceRule.nightlyRate} ${
                                                  isAr ? 'ر.س' : 'SAR'
                                                }`
                                              : isAr
                                                ? `${day.iso} · خروج 12:00 / دخول 14:00`
                                                : `${day.iso} · Check-out 12:00 / Check-in 14:00`
                                        }
                                        className={`relative flex shrink-0 flex-col items-center justify-end border-e-[1.5px] border-[#C6BEB0] pb-1 pt-1 ${
                                          closure
                                            ? 'cursor-pointer'
                                            : day.isToday
                                              ? 'bg-[#FBF3DC]/45'
                                              : day.isWeekend
                                                ? 'bg-[#F6F2EA]/75'
                                                : 'bg-white'
                                        }`}
                                      >
                                        {/* Subtle vertical midday (12:00 / 14:00) guide line marking exact half-cell check-out/check-in split */}
                                        <span
                                          aria-hidden="true"
                                          className="pointer-events-none absolute inset-y-0 border-s border-dashed border-[#B8B0A0]/70"
                                          style={{ insetInlineStart: '50%' }}
                                        />
                                        {closure && (
                                          <span className="relative z-[1] inline-flex items-center gap-0.5 rounded-md border border-[#DA8A91] bg-[#FDEAEB]/95 px-1 py-0.5 text-[9px] font-extrabold text-[#8F212B]">
                                            <Lock className="h-2.5 w-2.5 shrink-0" />
                                            <span className="hidden sm:inline">
                                              {isAr ? 'مغلق' : 'Off'}
                                            </span>
                                          </span>
                                        )}
                                        {priceRule && (
                                          <span className="relative z-[1] inline-flex items-center gap-0.5 rounded-md border border-[#C89119]/65 bg-[#FBF3DC]/95 px-1 py-0.5 text-[9px] font-extrabold text-[#6B4A06] tabular-nums">
                                            {priceRule.nightlyRate}
                                          </span>
                                        )}
                                      </div>
                                    );
                                  })}

                                  {/* Half-Cell Continuous Booking Bars */}
                                  <div className="pointer-events-none absolute inset-0">
                                    {placed.map((item) => {
                                      const { booking, lane } = item;
                                      const meta = RES_STATUS_META[booking.status];
                                      const isCancelled = booking.status === 'cancelled';
                                      const bookingApts = normalizeAptNumbers(
                                        booking.aptNumber,
                                        booking.aptNumbers
                                      );
                                      const isGroupBooking = bookingApts.length > 1;
                                      const topPx =
                                        ROW_PAD_Y + lane * (LANE_HEIGHT + LANE_GAP);
                                      const roundClass = `${
                                        item.continuesFromPrev
                                          ? 'rounded-s-none border-s-0'
                                          : 'rounded-s-lg border-s-[3px]'
                                      } ${
                                        item.continuesToNext
                                          ? 'rounded-e-none border-e-0'
                                          : 'rounded-e-lg border-e-[3px]'
                                      }`;
                                      const nightsVal =
                                        booking.nights ||
                                        Math.max(1, calcNights(booking.checkIn, booking.checkOut));

                                      const isCheckedOut = booking.status === 'checked_out';
                                      const startGapPx = item.continuesFromPrev ? 0 : 1.5;
                                      const endGapPx = item.continuesToNext ? 0 : 1.5;
                                      const barPadClass = item.effectiveSpan < 1 ? 'px-1' : 'px-2';
                                      const statusParityNote = isCancelled
                                        ? isAr
                                          ? ' · لا يحجب التوفر'
                                          : ' · non-blocking'
                                        : isCheckedOut
                                          ? isAr
                                            ? ' · متاح لإعادة الحجز'
                                            : ' · open for rebooking'
                                          : '';

                                      return (
                                        <button
                                          key={`${apt.id}-${booking.ref}`}
                                          type="button"
                                          onClick={() => setDetailsBooking(booking)}
                                          style={{
                                            insetInlineStart: `calc(${item.startPos} * var(--col-w) + ${startGapPx}px)`,
                                            width: `calc(${item.effectiveSpan} * var(--col-w) - ${startGapPx + endGapPx}px)`,
                                            top: `${topPx}px`,
                                            height: `${LANE_HEIGHT}px`,
                                          }}
                                          title={`${isAr ? booking.guestAr : booking.guestEn} · ${
                                            isAr
                                              ? `دخول ${booking.checkIn} (14:00) → خروج ${booking.checkOut} (12:00)`
                                              : `In ${booking.checkIn} (14:00) → Out ${booking.checkOut} (12:00)`
                                          } · ${isAr ? meta.ar : meta.en}${statusParityNote}${
                                            isGroupBooking
                                              ? ` · ${
                                                  isAr
                                                    ? `حجز جماعي (${bookingApts.join('، ')})`
                                                    : `Group (${bookingApts.join(', ')})`
                                                }`
                                              : ''
                                          } (${booking.ref})`}
                                          className={`pointer-events-auto absolute flex cursor-pointer items-center justify-between gap-1.5 overflow-hidden border-[1.5px] ${barPadClass} text-start shadow-xs transition-transform duration-100 hover:z-10 hover:brightness-[0.97] active:scale-[0.99] ${meta.bar} ${roundClass} ${
                                            isCancelled ? 'border-dashed opacity-75' : ''
                                          }`}
                                        >
                                          <span className="flex min-w-0 items-center gap-1.5">
                                            <span
                                              className={`h-2 w-2 shrink-0 rounded-full ${meta.dot}`}
                                            />
                                            <span
                                              className={`truncate text-[10.5px] font-extrabold leading-tight sm:text-[11.5px] ${
                                                isCancelled ? 'line-through' : ''
                                              }`}
                                            >
                                              {isAr ? booking.guestAr : booking.guestEn}
                                            </span>
                                          </span>
                                          <span className="flex shrink-0 items-center gap-1">
                                            {isGroupBooking && item.effectiveSpan >= 1.0 && (
                                              <span className="inline-flex items-center gap-0.5 rounded-full border border-current/25 bg-white/75 px-1.5 py-0.5 text-[9px] font-extrabold leading-none tabular-nums">
                                                <Users className="h-2.5 w-2.5 shrink-0" />
                                                <span>{bookingApts.length}</span>
                                              </span>
                                            )}
                                            {item.effectiveSpan >= 2.2 && (
                                              <span className="hidden text-[9.5px] font-bold opacity-80 tabular-nums sm:inline">
                                                {nightsVal}
                                                {isAr ? 'ل' : 'n'}
                                              </span>
                                            )}
                                          </span>
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {/* Color Legend Footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t-2 border-[#E4E0D7] bg-[#FAF9F6] px-4 py-2.5 text-[11px] font-bold text-[#4E4F54]">
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5">
              {(Object.keys(RES_STATUS_META) as ReservationStatus[]).map((st) => (
                <div key={st} className="inline-flex items-center gap-1.5">
                  <span
                    className={`inline-block h-3 w-3 rounded-[4px] border-[1.5px] ${RES_STATUS_META[st].bar}`}
                  />
                  <span>{isAr ? RES_STATUS_META[st].ar : RES_STATUS_META[st].en}</span>
                </div>
              ))}
              <div className="inline-flex items-center gap-1.5">
                <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-[4px] border border-[#DA8A91] bg-[#FDEAEB] text-[#8F212B]">
                  <Lock className="h-2.5 w-2.5" />
                </span>
                <span>{isAr ? 'مغلق' : 'Closed'}</span>
              </div>
              <div className="inline-flex items-center gap-1.5">
                <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-[4px] border border-[#C89119] bg-[#FBF3DC] text-[#6B4A06]">
                  <Tag className="h-2.5 w-2.5" />
                </span>
                <span>{isAr ? 'سعر فترة' : 'Period Rate'}</span>
              </div>
            </div>

            <span className="text-[10.5px] font-semibold text-[#7D786F]">
              {isAr
                ? 'دخول 14:00 (منتصف خلية الوصول) · خروج 12:00 (منتصف خلية المغادرة) · الملغي والمغادر لا يحجبان التوفر في صفحة الحجز'
                : 'Check-in 14:00 (mid-cell) · Check-out 12:00 (mid-cell) · Cancelled & checked-out do not block booking availability'}
            </span>
          </div>
        </section>

        {/* Transfer Bookings Modal */}
        <TransferBookingsModal
          isOpen={showTransferModal}
          lang={lang}
          reservations={rangeReservations}
          apartments={apartments}
          onClose={() => setShowTransferModal(false)}
          onMoveBooking={async (booking, sourceAptNumber, targetApt) => {
            const currentApts = normalizeAptNumbers(booking.aptNumber, booking.aptNumbers);
            const updatedApts = normalizeAptNumbers(
              sourceAptNumber === currentApts[0] ? targetApt.number : currentApts[0],
              currentApts.map((n) => (n === sourceAptNumber ? targetApt.number : n))
            );
            const buildSummary = (isArabicLabel: boolean) => {
              if (updatedApts.length === 1) {
                return isArabicLabel ? targetApt.ar.name : targetApt.en.name;
              }
              const prefix = isArabicLabel ? 'شقة' : 'Apt';
              const sep = isArabicLabel ? '، ' : ', ';
              const joined = updatedApts.map((n) => `${prefix} ${n}`).join(sep);
              return joined.length <= 240
                ? joined
                : `${updatedApts.slice(0, 12).map((n) => `${prefix} ${n}`).join(sep)} +${updatedApts.length - 12}`;
            };
            const transferred: AdminReservation = {
              ...booking,
              aptNumber: updatedApts[0],
              aptNumbers: updatedApts,
              apartmentsCount: updatedApts.length,
              apt: buildSummary(true),
              aptEn: buildSummary(false),
            };
            const res = await onSaveReservation(transferred, 'edit');
            if (!res.ok) {
              showToast(
                isAr
                  ? res.errorAr ||
                      'تعذّر حفظ نقل الحجز في Firestore، يرجى المحاولة مجدداً.'
                  : res.errorEn ||
                      'Failed to save booking transfer in Firestore. Please retry.',
                'warn'
              );
              return res;
            }
            applyConfirmedBookingToRange(transferred);
            showToast(
              isAr
                ? `تم تأكيد نقل حجز ${booking.guestAr} (${booking.ref}) من شقة ${sourceAptNumber} إلى ${targetApt.ar.name}`
                : `Confirmed move of ${booking.guestEn} (${booking.ref}) from Apt ${sourceAptNumber} to ${targetApt.en.name}`
            );
            return res;
          }}
        />

        {/* Existing Booking Details & Edit Modals */}
        <BookingDetailsModal
          booking={syncedDetails}
          lang={lang}
          isMutatingStatus={detailsMutating === 'status'}
          isMutatingPayment={detailsMutating === 'payment'}
          actionError={detailsActionError}
          onClose={() => {
            setDetailsBooking(null);
            setDetailsActionError(null);
          }}
          onEdit={(b) => setEditModal({ open: true, mode: 'edit', booking: b })}
          onStatusChange={async (ref, next) => {
            if (detailsMutating) return;
            setDetailsActionError(null);
            setDetailsMutating('status');
            try {
              const res = await onUpdateStatus(ref, next);
              if (!res.ok) {
                const msg = isAr
                  ? res.errorAr || 'لم يتم حفظ تغيير حالة الحجز في Firestore.'
                  : res.errorEn || 'Failed to save booking status in Firestore.';
                setDetailsActionError(msg);
                showToast(msg, 'warn');
                return;
              }
              setRawRangeBookings((prev) =>
                prev.map((item) => (item.ref === ref ? { ...item, status: next } : item))
              );
              showToast(
                isAr
                  ? `تم تأكيد تحديث حالة ${ref} إلى "${RES_STATUS_META[next].ar}"`
                  : `Confirmed status update for ${ref} to "${RES_STATUS_META[next].en}"`
              );
            } finally {
              setDetailsMutating(null);
            }
          }}
          onPaymentChange={async (ref, next) => {
            if (detailsMutating) return;
            setDetailsActionError(null);
            setDetailsMutating('payment');
            try {
              const res = await onUpdatePayment(ref, next);
              if (!res.ok) {
                const msg = isAr
                  ? res.errorAr || 'لم يتم حفظ تغيير حالة الدفع في Firestore.'
                  : res.errorEn || 'Failed to save payment status in Firestore.';
                setDetailsActionError(msg);
                showToast(msg, 'warn');
                return;
              }
              setRawRangeBookings((prev) =>
                prev.map((item) => (item.ref === ref ? { ...item, payment: next } : item))
              );
              showToast(
                isAr
                  ? `تم تأكيد تحديث الدفع للحجز ${ref} إلى "${PAYMENT_STATUS_META[next].ar}"`
                  : `Confirmed payment update for ${ref} to "${PAYMENT_STATUS_META[next].en}"`
              );
            } finally {
              setDetailsMutating(null);
            }
          }}
        />

        <EditBookingModal
          isOpen={editModal.open}
          mode={editModal.mode}
          booking={editModal.booking}
          lang={lang}
          existingReservations={rangeReservations}
          onClose={() => setEditModal({ open: false, mode: 'create', booking: null })}
          onSave={async (saved) => {
            const res = await onSaveReservation(saved, editModal.mode);
            if (!res.ok) {
              showToast(
                isAr
                  ? res.errorAr ||
                      'تعذّر حفظ الحجز في Firestore، يرجى المحاولة مجدداً.'
                  : res.errorEn ||
                      'Failed to save booking in Firestore. Please retry.',
                'warn'
              );
              return res;
            }
            applyConfirmedBookingToRange(saved);
            showToast(
              editModal.mode === 'edit'
                ? isAr
                  ? `تم تأكيد حفظ تعديلات الحجز ${saved.ref}`
                  : `Confirmed changes to ${saved.ref}`
                : isAr
                  ? `تم تأكيد إضافة الحجز ${saved.ref}`
                  : `Confirmed booking ${saved.ref}`
            );
            return res;
          }}
        />
      </div>
    </CalendarErrorBoundary>
  );
}
