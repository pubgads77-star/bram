import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  Calendar,
  Check,
  ChevronDown,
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
import { useApartments } from '../../context/ApartmentsContext';
import { usePeriodRules } from '../../context/PeriodRulesContext';
import {
  normalizeAptNumbers,
  type ReservationMutationResult,
} from '../../utils/firestoreSync';

/** Local YYYY-MM-DD formatter — avoids UTC timezone shift bugs in UTC+3 */
export function toLocalDateStr(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function calcNights(checkIn: string, checkOut: string): number {
  if (!checkIn || !checkOut) return 0;
  const start = new Date(`${checkIn}T00:00:00`);
  const end = new Date(`${checkOut}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 0;
  return Math.round((end.getTime() - start.getTime()) / 86_400_000);
}

export function formatApartmentsCount(count: number, isAr: boolean): string {
  if (!isAr) return count === 1 ? '1 apartment' : `${count} apartments`;
  if (count === 1) return 'شقة واحدة';
  if (count === 2) return 'شقتان';
  if (count <= 10) return `${count} شقق`;
  return `${count} شقة`;
}

export function formatAptNumbersInline(
  booking: Pick<AdminReservation, 'aptNumber' | 'aptNumbers'>,
  isAr: boolean
): string {
  const list = normalizeAptNumbers(booking.aptNumber, booking.aptNumbers);
  const sep = isAr ? '، ' : ', ';
  return list.join(sep);
}

/**
 * Detects whether a multi-apartment reservation stored `pricePerNight` as the
 * combined nightly total for all apartments (website BookingPage format) rather
 * than a per-apartment average rate (admin EditBookingModal format).
 */
export function isCombinedNightlyRate(
  booking: Pick<AdminReservation, 'nights' | 'pricePerNight' | 'total'>,
  aptCount: number
): boolean {
  if (aptCount <= 1 || booking.nights <= 0 || booking.pricePerNight <= 0 || booking.total <= 0) {
    return false;
  }
  const diffCombined = Math.abs(booking.nights * booking.pricePerNight - booking.total);
  const diffPerApt = Math.abs(booking.nights * booking.pricePerNight * aptCount - booking.total);
  return diffCombined < diffPerApt;
}

function normalizeSaudiWhatsAppNumber(rawPhone: string): string {
  // Convert Arabic-Indic (٠-٩) and Persian (۰-۹) digits to ASCII and strip invisible bidi marks
  const cleaned = (rawPhone || '')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c]/g, '')
    .trim();

  const startsWithPlus = cleaned.startsWith('+');
  let digits = cleaned.replace(/\D/g, '');
  if (!digits) return '';

  const startsWithDoubleZero = digits.startsWith('00');
  if (startsWithDoubleZero) {
    digits = digits.replace(/^0+/, '');
    if (!digits) return '';
  }

  // Already has Saudi country code (966) — strip accidental trunk 0 or duplicate 966 prefix
  if (digits.startsWith('966')) {
    let rest = digits.slice(3).replace(/^0+/, '');
    while (rest.startsWith('966') && rest.length >= 12) {
      rest = rest.slice(3).replace(/^0+/, '');
    }
    return `966${rest}`;
  }

  // Explicit international prefix (+ or 00) for a non-Saudi country — keep as-is,
  // unless it looks like a mistyped Saudi local number (+05... or +5xxxxxxxx 9 digits)
  if ((startsWithPlus || startsWithDoubleZero) && !digits.startsWith('0')) {
    if (digits.startsWith('5') && digits.length === 9) {
      return `966${digits}`;
    }
    return digits;
  }

  // Local Saudi format with leading zero (05xxxxxxxx, 011xxxxxxx, etc.)
  if (digits.startsWith('0')) {
    return `966${digits.replace(/^0+/, '')}`;
  }

  // Local Saudi mobile without leading zero (starts with 5, e.g. 5xxxxxxxx)
  if (digits.startsWith('5') && digits.length >= 8 && digits.length <= 10) {
    return `966${digits}`;
  }

  // Local Saudi landline without leading zero (11/12/13/14/16/17 + 7 digits)
  if (/^1[123467]\d{7}$/.test(digits)) {
    return `966${digits}`;
  }

  return digits;
}

export function buildWhatsAppHref(r: AdminReservation, isAr: boolean): string {
  const normalized = normalizeSaudiWhatsAppNumber(r.phone);
  const aptList = normalizeAptNumbers(r.aptNumber, r.aptNumbers);
  const aptSummaryAr =
    aptList.length > 1 ? `${r.apt} (الشقق: ${aptList.join('، ')})` : r.apt;
  const aptSummaryEn =
    aptList.length > 1 ? `${r.aptEn} (Apts: ${aptList.join(', ')})` : r.aptEn;
  const text = isAr
    ? `مرحباً ${r.guestAr}، بخصوص حجزكم رقم ${r.ref} في برام للشقق الفندقية (${aptSummaryAr}) للفترة من ${r.checkIn} إلى ${r.checkOut}.`
    : `Hello ${r.guestEn}, regarding your booking ${r.ref} at Bram Hotel & Suites (${aptSummaryEn}) from ${r.checkIn} to ${r.checkOut}.`;
  return `https://wa.me/${normalized}?text=${encodeURIComponent(text)}`;
}

/* Soft, elegant Bram palettes — NO harsh black surfaces anywhere in sections */
export const RES_STATUS_META: Record<
  ReservationStatus,
  { ar: string; en: string; badge: string; select: string; bar: string; dot: string }
> = {
  confirmed: {
    ar: 'مؤكد',
    en: 'Confirmed',
    badge: 'border-[#79BE8C] bg-[#EBF7EE] text-[#165528]',
    select: 'border-[#79BE8C] bg-[#EBF7EE] text-[#165528]',
    bar: 'border-[#1F6E38] bg-[#EBF7EE] text-[#165528]',
    dot: 'bg-[#2F8046]',
  },
  pending: {
    ar: 'بانتظار التأكيد',
    en: 'Pending',
    badge: 'border-[#C89119] bg-[#FBF3DC] text-[#6B4A06]',
    select: 'border-[#C89119] bg-[#FBF3DC] text-[#6B4A06]',
    bar: 'border-[#8F6309] bg-[#FBF3DC] text-[#6B4A06]',
    dot: 'bg-[#C89119]',
  },
  checked_in: {
    ar: 'مقيم حالياً',
    en: 'Checked In',
    badge: 'border-[#7BA3C9] bg-[#EEF5FB] text-[#1E4B73]',
    select: 'border-[#7BA3C9] bg-[#EEF5FB] text-[#1E4B73]',
    bar: 'border-[#4D7FA8] bg-[#EEF5FB] text-[#1E4B73]',
    dot: 'bg-[#2C6BA0]',
  },
  checked_out: {
    ar: 'مكتمل (مغادر)',
    en: 'Checked Out',
    badge: 'border-[#C6C0B4] bg-[#F2EFE7] text-[#4E4F54]',
    select: 'border-[#C6C0B4] bg-[#F2EFE7] text-[#4E4F54]',
    bar: 'border-[#9A9386] bg-[#F2EFE7] text-[#4E4F54]',
    dot: 'bg-[#8E887B]',
  },
  cancelled: {
    ar: 'ملغى',
    en: 'Cancelled',
    badge: 'border-[#DA8A91] bg-[#FDEAEB] text-[#8F212B]',
    select: 'border-[#DA8A91] bg-[#FDEAEB] text-[#8F212B]',
    bar: 'border-[#C4505B] bg-[#FDEAEB] text-[#8F212B]',
    dot: 'bg-[#C4505B]',
  },
};

export const PAYMENT_STATUS_META: Record<
  PaymentStatus,
  { ar: string; en: string; badge: string; select: string; dot: string }
> = {
  paid: {
    ar: 'مدفوع',
    en: 'Paid',
    badge: 'border-[#79BE8C] bg-[#EBF7EE] text-[#165528]',
    select: 'border-[#79BE8C] bg-[#EBF7EE] text-[#165528]',
    dot: 'bg-[#2F8046]',
  },
  partial: {
    ar: 'مدفوع جزئياً',
    en: 'Partial',
    badge: 'border-[#C89119] bg-[#FBF3DC] text-[#6B4A06]',
    select: 'border-[#C89119] bg-[#FBF3DC] text-[#6B4A06]',
    dot: 'bg-[#C89119]',
  },
  awaiting: {
    ar: 'غير مدفوع',
    en: 'Unpaid',
    badge: 'border-[#DA8A91] bg-[#FDEAEB] text-[#8F212B]',
    select: 'border-[#DA8A91] bg-[#FDEAEB] text-[#8F212B]',
    dot: 'bg-[#C4505B]',
  },
  refunded: {
    ar: 'مسترد',
    en: 'Refunded',
    badge: 'border-[#C6C0B4] bg-[#F2EFE7] text-[#4E4F54]',
    select: 'border-[#C6C0B4] bg-[#F2EFE7] text-[#4E4F54]',
    dot: 'bg-[#8E887B]',
  },
};

const GOLD_BTN =
  'inline-flex min-h-[42px] cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full border-2 border-[#8F6309] bg-[linear-gradient(180deg,#E6BF5A_0%,#C89119_55%,#A27008_100%)] px-5 py-1.5 text-[13px] font-bold text-[#1B1B1D] shadow-[0_8px_20px_-10px_rgba(166,114,10,0.45)] transition-transform duration-150 hover:-translate-y-0.5 active:scale-[0.985] disabled:opacity-50 disabled:cursor-not-allowed';

const WHITE_BTN =
  'inline-flex min-h-[42px] cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full border-2 border-[#C6C0B4] bg-white px-5 py-1.5 text-[13px] font-bold text-[#232427] transition-colors hover:border-[#8F6309] hover:bg-[#FAF9F6]';

/* ======================= REUSABLE CUSTOM BRAM DROPDOWN ======================= */
export interface BramDropdownOption<T extends string> {
  value: T;
  label: string;
  dotClass?: string;
}

export function BramDropdownSelect<T extends string>({
  value,
  options,
  onChange,
  triggerClassName = '',
  ariaLabel,
  align = 'auto',
  rounded = 'xl',
  disabled = false,
  isLoading = false,
}: {
  value: T;
  options: BramDropdownOption<T>[];
  onChange: (next: T) => void;
  triggerClassName?: string;
  ariaLabel?: string;
  align?: 'auto' | 'start' | 'end';
  rounded?: 'xl' | 'full';
  disabled?: boolean;
  isLoading?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const isBlocked = disabled || isLoading;

  useEffect(() => {
    if (isBlocked && open) setOpen(false);
  }, [isBlocked, open]);

  useEffect(() => {
    if (!open) return;
    function handleOutside(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  const selected = options.find((o) => o.value === value) ?? options[0];
  const radiusCls = rounded === 'full' ? 'rounded-full' : 'rounded-xl';
  const alignCls = align === 'end' ? 'end-0' : 'start-0';

  return (
    <div ref={rootRef} className={`relative w-full ${open ? 'z-[60]' : 'z-10'}`}>
      <button
        type="button"
        disabled={isBlocked}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-busy={isLoading || undefined}
        aria-label={ariaLabel}
        onClick={() => {
          if (isBlocked) return;
          setOpen((v) => !v);
        }}
        className={`flex w-full items-center justify-between gap-2 border-2 px-3 text-start font-bold transition-colors focus:outline-none ${
          isBlocked ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'
        } ${radiusCls} ${triggerClassName}`}
      >
        <span className="flex min-w-0 items-center gap-2">
          {selected?.dotClass && (
            <span className={`h-2 w-2 shrink-0 rounded-full ${selected.dotClass}`} />
          )}
          <span className="leading-tight break-words">{selected?.label}</span>
        </span>
        {isLoading ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin opacity-85" strokeWidth={2.4} />
        ) : (
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 opacity-75 transition-transform duration-150 ${
              open ? 'rotate-180' : ''
            }`}
            strokeWidth={2.4}
          />
        )}
      </button>

      {open && !isBlocked && (
        <div
          role="listbox"
          className={`absolute top-[calc(100%+6px)] ${alignCls} min-w-full w-max max-w-[260px] overflow-hidden rounded-2xl border-2 border-[#C6C0B4] bg-white p-1.5 shadow-[0_18px_36px_-14px_rgba(35,36,39,0.28)]`}
        >
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  setOpen(false);
                  if (opt.value !== value) {
                    onChange(opt.value);
                  }
                }}
                className={`flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-start text-[12px] font-bold transition-colors ${
                  active
                    ? 'bg-[#FBF3DC] text-[#5C4005]'
                    : 'text-[#232427] hover:bg-[#FAF9F6]'
                }`}
              >
                <span className="flex items-center gap-2">
                  {opt.dotClass && (
                    <span className={`h-2 w-2 shrink-0 rounded-full ${opt.dotClass}`} />
                  )}
                  <span className="whitespace-nowrap">{opt.label}</span>
                </span>
                {active && <Check className="h-3.5 w-3.5 shrink-0 text-[#8F6309]" strokeWidth={2.8} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ======================= CONTRACT LOADING OVERLAY ======================= */
export function ContractLoadingOverlay({
  isOpen,
  bookingRef,
  lang,
}: {
  isOpen: boolean;
  bookingRef: string | null;
  lang: AdminLang;
}) {
  if (!isOpen) return null;
  const isAr = lang === 'ar';

  return (
    <div
      role="alertdialog"
      aria-live="assertive"
      aria-modal="true"
      className="fixed inset-0 z-[220] flex items-center justify-center bg-[#1F1F21]/55 p-4 backdrop-blur-[4px]"
    >
      <div className="w-full max-w-[360px] overflow-hidden rounded-3xl border-2 border-[#C89119] bg-[#FAF9F6] p-6 text-center shadow-[0_28px_60px_-20px_rgba(0,0,0,0.45)]">
        <div className="relative mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border-2 border-[#C89119] bg-[#FBF3DC] text-[#8F6309]">
          <FileCheck2 className="h-7 w-7" strokeWidth={2} />
          <Loader2
            className="absolute -top-2 -end-2 h-6 w-6 animate-spin rounded-full border border-[#C89119] bg-white p-0.5 text-[#8F6309]"
            strokeWidth={2.6}
          />
        </div>
        <h3 className="mt-4 text-[17px] font-extrabold text-[#232427]">
          {isAr ? 'جاري تجهيز العقد الإلكتروني' : 'Preparing Rental Contract'}
        </h3>
        {bookingRef && (
          <p dir="ltr" className="mt-1 text-[12.5px] font-extrabold text-[#8F6309] tabular-nums">
            {bookingRef}
          </p>
        )}
        <p className="mt-2 text-[12.5px] font-medium leading-relaxed text-[#5D5E64]">
          {isAr
            ? 'يتم الآن تنسيق بيانات الضيف وحالة الدفع وتصدير ملف PDF بجودة عالية...'
            : 'Formatting guest details, payment status, and generating a high-resolution PDF...'}
        </p>
        <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full border border-[#D4CEC2] bg-[#ECE7DC]">
          <div className="h-full w-2/3 animate-pulse rounded-full bg-[linear-gradient(90deg,#A27008_0%,#E6BF5A_50%,#C89119_100%)]" />
        </div>
      </div>
    </div>
  );
}

/* ======================= 1. REDESIGNED VIEW DETAILS MODAL ======================= */
export function BookingDetailsModal({
  booking,
  lang,
  isMutatingStatus = false,
  isMutatingPayment = false,
  actionError = null,
  onClose,
  onEdit,
  onGenerateContract,
  onStatusChange,
  onPaymentChange,
}: {
  booking: AdminReservation | null;
  lang: AdminLang;
  isMutatingStatus?: boolean;
  isMutatingPayment?: boolean;
  actionError?: string | null;
  onClose: () => void;
  onEdit: (booking: AdminReservation) => void;
  onGenerateContract?: (booking: AdminReservation) => void;
  onStatusChange: (ref: string, status: ReservationStatus) => Promise<unknown> | void;
  onPaymentChange: (ref: string, payment: PaymentStatus) => Promise<unknown> | void;
}) {
  const isAr = lang === 'ar';
  const isBusy = isMutatingStatus || isMutatingPayment;

  useEffect(() => {
    if (!booking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isBusy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [booking, isBusy, onClose]);

  if (!booking) return null;

  const stMeta = RES_STATUS_META[booking.status];
  const payMeta = PAYMENT_STATUS_META[booking.payment];
  const ForwardArrow = isAr ? ArrowLeft : ArrowRight;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[170] flex items-center justify-center bg-[#1F1F21]/55 p-3 backdrop-blur-[3px] sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[92dvh] w-full max-w-[600px] flex-col overflow-hidden rounded-3xl border-2 border-[#C6C0B4] bg-[#FAF9F6] shadow-[0_26px_60px_-20px_rgba(35,36,39,0.4)]">
        {/* Soft Gold Accent Strip */}
        <div
          className="h-1.5 w-full shrink-0"
          style={{ background: 'linear-gradient(90deg, #A27008 0%, #E6BF5A 50%, #C89119 100%)' }}
          aria-hidden="true"
        />

        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b-2 border-[#E4DFD4] bg-white px-4 py-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border-2 border-[#C89119] bg-[#FBF3DC] text-[#8F6309]">
              <Eye className="h-5 w-5" strokeWidth={2.2} />
            </span>
            <div className="min-w-0">
              <h3 className="text-[16.5px] font-extrabold text-[#232427] sm:text-[19px]">
                {isAr ? 'تفاصيل الحجز' : 'Booking Details'}
              </h3>
              <p dir="ltr" className="text-start text-[12px] font-extrabold text-[#8F6309] tabular-nums">
                {booking.ref}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={isAr ? 'إغلاق' : 'Close'}
            className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border-2 border-[#C6C0B4] bg-[#FAF9F6] text-[#3A3B3F] transition-colors hover:border-[#8F6309] hover:text-[#8F6309]"
          >
            <X className="h-4.5 w-4.5" strokeWidth={2.4} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
          {/* Paired Check-in / Check-out Hero Card */}
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2.5 rounded-2xl border-2 border-[#C6C0B4] bg-white p-3.5 sm:p-4">
            <div className="text-center">
              <p className="text-[11px] font-bold text-[#8F6309]">
                {isAr ? 'تاريخ الدخول' : 'Check-in'}
              </p>
              <p dir="ltr" className="mt-1 text-[14px] font-extrabold text-[#232427] tabular-nums sm:text-[16px]">
                {booking.checkIn}
              </p>
              <p className="mt-0.5 text-[10.5px] font-semibold text-[#64656B]">14:00</p>
            </div>

            <div className="flex flex-col items-center gap-1 px-1">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[#D4C396] bg-[#FBF3DC] text-[#8F6309]">
                <ForwardArrow className="h-4 w-4" strokeWidth={2.4} />
              </span>
              <span className="whitespace-nowrap text-[10.5px] font-extrabold text-[#8F6309]">
                {booking.nights} {isAr ? 'ليالٍ' : 'nights'}
              </span>
            </div>

            <div className="text-center">
              <p className="text-[11px] font-bold text-[#8F6309]">
                {isAr ? 'تاريخ المغادرة' : 'Check-out'}
              </p>
              <p dir="ltr" className="mt-1 text-[14px] font-extrabold text-[#232427] tabular-nums sm:text-[16px]">
                {booking.checkOut}
              </p>
              <p className="mt-0.5 text-[10.5px] font-semibold text-[#64656B]">12:00</p>
            </div>
          </div>

          {/* Live Inline Status Controls */}
          <div className="space-y-3 rounded-2xl border-2 border-[#D4CEC2] bg-white p-3.5">
            {actionError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border-2 border-[#DA8A91] bg-[#FDEAEB] px-3 py-2 text-[12px] font-bold leading-snug text-[#8F212B]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{actionError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-bold text-[#5D5E64]">
                  <span>{isAr ? 'حالة الحجز (حفظ سحابي)' : 'Booking Status (Cloud)'}</span>
                  {isMutatingStatus && (
                    <Loader2 className="h-3 w-3 animate-spin text-[#8F6309]" />
                  )}
                </p>
                <BramDropdownSelect
                  value={booking.status}
                  disabled={isBusy}
                  isLoading={isMutatingStatus}
                  onChange={(next) => {
                    void onStatusChange(booking.ref, next);
                  }}
                  triggerClassName={`min-h-[40px] py-1.5 text-[12.5px] ${stMeta.select}`}
                  options={(Object.keys(RES_STATUS_META) as ReservationStatus[]).map((k) => ({
                    value: k,
                    label: isAr ? RES_STATUS_META[k].ar : RES_STATUS_META[k].en,
                    dotClass: RES_STATUS_META[k].dot,
                  }))}
                />
              </div>

              <div>
                <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-bold text-[#5D5E64]">
                  <span>{isAr ? 'حالة الدفع (حفظ سحابي)' : 'Payment Status (Cloud)'}</span>
                  {isMutatingPayment && (
                    <Loader2 className="h-3 w-3 animate-spin text-[#8F6309]" />
                  )}
                </p>
                <BramDropdownSelect
                  value={booking.payment}
                  disabled={isBusy}
                  isLoading={isMutatingPayment}
                  onChange={(next) => {
                    void onPaymentChange(booking.ref, next);
                  }}
                  triggerClassName={`min-h-[40px] py-1.5 text-[12.5px] ${payMeta.select}`}
                  options={(Object.keys(PAYMENT_STATUS_META) as PaymentStatus[]).map((k) => ({
                    value: k,
                    label: isAr ? PAYMENT_STATUS_META[k].ar : PAYMENT_STATUS_META[k].en,
                    dotClass: PAYMENT_STATUS_META[k].dot,
                  }))}
                />
              </div>
            </div>
          </div>

          {/* Clean Structured Guest & Apartment Card (NO email, NO source, NO units) */}
          <div className="rounded-2xl border-2 border-[#C6C0B4] bg-white p-3.5 sm:p-4">
            <p className="mb-2.5 text-[11.5px] font-extrabold text-[#8F6309]">
              {isAr ? 'بيانات الضيف والشقة' : 'Guest & Apartment Details'}
            </p>
            <dl className="divide-y divide-[#EFECE4] text-[13px]">
              {[
                {
                  icon: User,
                  label: isAr ? 'اسم الضيف' : 'Guest Name',
                  val: isAr ? booking.guestAr : booking.guestEn,
                },
                {
                  icon: Phone,
                  label: isAr ? 'رقم الجوال' : 'Phone',
                  val: booking.phone,
                  ltr: true,
                },
                {
                  icon: ShieldCheck,
                  label: isAr ? 'رقم الهوية / الإقامة' : 'ID Number',
                  val: booking.idNumber || '—',
                  ltr: true,
                },
                {
                  icon: Building2,
                  label: isAr ? 'الشقة / الشقق المحجوزة' : 'Apartment(s)',
                  val: (() => {
                    const aptList = normalizeAptNumbers(booking.aptNumber, booking.aptNumbers);
                    const base = `${isAr ? booking.apt : booking.aptEn} (${formatApartmentsCount(Math.max(aptList.length, booking.apartmentsCount), isAr)})`;
                    return aptList.length > 1
                      ? `${base} — ${isAr ? 'أرقام' : '#'}: ${formatAptNumbersInline(booking, isAr)}`
                      : base;
                  })(),
                },
                {
                  icon: Users,
                  label: isAr ? 'عدد الضيوف' : 'Guests',
                  val: isAr ? `${booking.guestCount} ضيوف` : `${booking.guestCount} guests`,
                },
              ].map((row) => {
                const Icon = row.icon;
                return (
                  <div
                    key={row.label}
                    className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                  >
                    <dt className="flex items-center gap-2 font-semibold text-[#5D5E64]">
                      <Icon className="h-3.5 w-3.5 shrink-0 text-[#8F6309]" strokeWidth={2.2} />
                      <span>{row.label}</span>
                    </dt>
                    <dd
                      dir={row.ltr ? 'ltr' : undefined}
                      className="break-words font-extrabold text-[#232427] tabular-nums"
                    >
                      {row.val}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>

          {/* Financial Highlight */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-[#C89119] bg-[linear-gradient(180deg,#FBF3DC_0%,#F6E7BE_100%)] px-4 py-3.5">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#8F6309] bg-white text-[#8F6309]">
                <CreditCard className="h-4.5 w-4.5" strokeWidth={2.2} />
              </span>
              <div>
                <p className="text-[11px] font-bold text-[#6B4A06]">
                  {(() => {
                    const aptList = normalizeAptNumbers(booking.aptNumber, booking.aptNumbers);
                    const effectiveCount = Math.max(aptList.length, booking.apartmentsCount || 1);
                    const countLabel = formatApartmentsCount(effectiveCount, isAr);
                    if (effectiveCount > 1 && isCombinedNightlyRate(booking, effectiveCount)) {
                      return isAr
                        ? `${booking.nights} ليالٍ × ${booking.pricePerNight.toLocaleString()} ر.س (إجمالي الليلة لـ ${countLabel})`
                        : `${booking.nights} nights × ${booking.pricePerNight.toLocaleString()} SAR (nightly total · ${countLabel})`;
                    }
                    return isAr
                      ? `${booking.nights} ليالٍ × ${booking.pricePerNight.toLocaleString()} ر.س × ${countLabel}`
                      : `${booking.nights} nights × ${booking.pricePerNight.toLocaleString()} SAR × ${countLabel}`;
                  })()}
                </p>
                <p className="text-[12.5px] font-extrabold text-[#5C4005]">
                  {isAr ? 'الإجمالي الكلي للحجز' : 'Total Amount'}
                </p>
              </div>
            </div>
            <p className="text-[22px] font-extrabold text-[#232427] tabular-nums">
              {booking.total.toLocaleString()}{' '}
              <span className="text-[13px] font-bold text-[#6B4A06]">{isAr ? 'ر.س' : 'SAR'}</span>
            </p>
          </div>

          {/* Notes */}
          {booking.notes && (
            <div className="rounded-2xl border-2 border-[#D4CEC2] bg-white p-3.5">
              <p className="flex items-center gap-1.5 text-[11.5px] font-bold text-[#8F6309]">
                <FileText className="h-3.5 w-3.5" />
                <span>{isAr ? 'ملاحظات الحجز' : 'Booking Notes'}</span>
              </p>
              <p className="mt-1 text-[13px] font-medium leading-relaxed text-[#4E4F54]">
                {booking.notes}
              </p>
            </div>
          )}
        </div>

        {/* Redesigned Footer Actions — Dignified Bram Style */}
        <div className="grid grid-cols-2 gap-2 border-t-2 border-[#E4DFD4] bg-white px-4 py-3.5 sm:flex sm:flex-wrap sm:items-center sm:px-6">
          {onGenerateContract && (
            <button
              type="button"
              onClick={() => onGenerateContract(booking)}
              className="inline-flex min-h-[42px] cursor-pointer items-center justify-center gap-1.5 rounded-full border-2 border-[#C89119] bg-[#FBF3DC] px-4 py-1.5 text-[12.5px] font-extrabold text-[#5C4005] transition-colors hover:bg-[#F3E2B3] sm:flex-1"
            >
              <FileCheck2 className="h-4 w-4 shrink-0 text-[#8F6309]" strokeWidth={2.2} />
              <span>{isAr ? 'العقد PDF' : 'Contract PDF'}</span>
            </button>
          )}

          <a
            href={buildWhatsAppHref(booking, isAr)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[42px] cursor-pointer items-center justify-center gap-1.5 rounded-full border-2 border-[#79BE8C] bg-[#EBF7EE] px-4 py-1.5 text-[12.5px] font-extrabold text-[#165528] transition-colors hover:bg-[#DCF0E2] sm:flex-1"
          >
            <MessageCircle className="h-4 w-4 shrink-0" strokeWidth={2.2} />
            <span>{isAr ? 'مراسلة واتساب' : 'WhatsApp'}</span>
          </a>

          <button
            type="button"
            disabled={isBusy}
            onClick={() => {
              if (isBusy) return;
              onClose();
              onEdit(booking);
            }}
            className={`${GOLD_BTN} sm:flex-1`}
          >
            <Edit3 className="h-4 w-4 shrink-0" strokeWidth={2.2} />
            <span>{isAr ? 'تعديل' : 'Edit'}</span>
          </button>

          <button
            type="button"
            disabled={isBusy}
            onClick={() => {
              if (!isBusy) onClose();
            }}
            className={`${WHITE_BTN} disabled:cursor-not-allowed disabled:opacity-50`}
          >
            {isAr ? 'إغلاق' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ======================= 2. EDIT / CREATE BOOKING MODAL ======================= */
export function EditBookingModal({
  isOpen,
  mode,
  booking,
  lang,
  existingReservations = [],
  onClose,
  onSave,
}: {
  isOpen: boolean;
  mode: 'create' | 'edit';
  booking: AdminReservation | null;
  lang: AdminLang;
  existingReservations?: AdminReservation[];
  onClose: () => void;
  onSave: (saved: AdminReservation) => Promise<boolean | ReservationMutationResult> | void;
}) {
  const isAr = lang === 'ar';
  const { adminRows: liveApartments, apartments: fullApartments } = useApartments();
  const { hasClosureInRange } = usePeriodRules();

  const [guestAr, setGuestAr] = useState('');
  const [phone, setPhone] = useState('');
  const [idNumber, setIdNumber] = useState('');
  const [selectedAptNumbers, setSelectedAptNumbers] = useState<number[]>([1]);
  const [showAptPicker, setShowAptPicker] = useState(false);
  const [aptSearch, setAptSearch] = useState('');
  const [guestCount, setGuestCount] = useState(2);
  const [checkIn, setCheckIn] = useState('');
  const [checkOut, setCheckOut] = useState('');
  const [pricePerNight, setPricePerNight] = useState(420);
  const [status, setStatus] = useState<ReservationStatus>('pending');
  const [payment, setPayment] = useState<PaymentStatus>('awaiting');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const selectedAptObjects = useMemo(() => {
    return selectedAptNumbers
      .map((num) => liveApartments.find((a) => a.number === num))
      .filter((a): a is NonNullable<typeof a> => Boolean(a));
  }, [liveApartments, selectedAptNumbers]);

  const apartmentsCount = Math.max(1, selectedAptNumbers.length);

  // Max guests strictly sums the real capacity of all selected apartments
  const maxGuestsCapacity = useMemo(() => {
    if (selectedAptObjects.length === 0) return Math.max(1, 2 * apartmentsCount);
    const totalCap = selectedAptObjects.reduce((sum, a) => sum + Math.max(1, a.guests || 1), 0);
    return Math.max(1, totalCap);
  }, [selectedAptObjects, apartmentsCount]);

  const filteredPickerApartments = useMemo(() => {
    const q = aptSearch.trim().toLowerCase();
    if (!q) return liveApartments;
    return liveApartments.filter(
      (a) =>
        String(a.number).includes(q) ||
        a.nameAr.toLowerCase().includes(q) ||
        a.nameEn.toLowerCase().includes(q) ||
        a.categoryAr.toLowerCase().includes(q) ||
        a.categoryEn.toLowerCase().includes(q)
    );
  }, [liveApartments, aptSearch]);

  const initKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      initKeyRef.current = null;
      return;
    }
    const nextKey = mode === 'edit' && booking ? `edit:${booking.ref}` : 'create';
    if (initKeyRef.current === nextKey) return;
    initKeyRef.current = nextKey;

    setError(null);
    setIsSaving(false);
    setShowAptPicker(false);
    setAptSearch('');
    if (mode === 'edit' && booking) {
      const initialApts = normalizeAptNumbers(booking.aptNumber, booking.aptNumbers);
      const effectiveRate =
        initialApts.length > 1 && isCombinedNightlyRate(booking, initialApts.length)
          ? Math.max(1, Math.round(booking.pricePerNight / initialApts.length))
          : booking.pricePerNight;
      setGuestAr(booking.guestAr);
      setPhone(booking.phone);
      setIdNumber(booking.idNumber);
      setSelectedAptNumbers(initialApts);
      setGuestCount(booking.guestCount);
      setCheckIn(booking.checkIn);
      setCheckOut(booking.checkOut);
      setPricePerNight(effectiveRate);
      setStatus(booking.status);
      setPayment(booking.payment);
      setNotes(booking.notes ?? '');
    } else {
      const today = new Date();
      const tom = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2);
      const firstApt = liveApartments[0]?.number ?? 1;
      setGuestAr('');
      setPhone('+966 5');
      setIdNumber('');
      setSelectedAptNumbers([firstApt]);
      setGuestCount(Math.min(2, liveApartments[0]?.guests ?? 2));
      setCheckIn(toLocalDateStr(today));
      setCheckOut(toLocalDateStr(tom));
      setPricePerNight(liveApartments[0]?.nightlyPrice ?? 420);
      setStatus('confirmed');
      setPayment('paid');
      setNotes('');
    }
  }, [isOpen, mode, booking, liveApartments]);

  // Clamp guest count whenever selected apartments capacity shrinks
  useEffect(() => {
    if (guestCount > maxGuestsCapacity) {
      setGuestCount(maxGuestsCapacity);
    }
  }, [guestCount, maxGuestsCapacity]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, isSaving, onClose]);

  if (!isOpen) return null;

  const nights = calcNights(checkIn, checkOut);
  const safeNights = Math.max(0, nights);
  const computedTotal = safeNights * Math.max(0, pricePerNight) * apartmentsCount;

  function applyAptSelection(nextList: number[], updateRateInCreate = true) {
    const normalized = normalizeAptNumbers(nextList[0] ?? 1, nextList);
    setSelectedAptNumbers(normalized);
    if (mode === 'create' && updateRateInCreate) {
      const matched = normalized
        .map((n) => liveApartments.find((a) => a.number === n))
        .filter((a): a is NonNullable<typeof a> => Boolean(a));
      if (matched.length > 0) {
        const avg = Math.round(
          matched.reduce((sum, a) => sum + a.nightlyPrice, 0) / matched.length
        );
        if (avg > 0) setPricePerNight(avg);
      }
    }
  }

  function handlePrimaryAptChange(num: number) {
    const next = [num, ...selectedAptNumbers.filter((n) => n !== num)];
    applyAptSelection(next, true);
  }

  function handleToggleExtraApt(num: number) {
    if (selectedAptNumbers.includes(num)) {
      if (selectedAptNumbers.length <= 1) return;
      applyAptSelection(selectedAptNumbers.filter((n) => n !== num), true);
    } else {
      if (selectedAptNumbers.length >= 77) return;
      applyAptSelection([...selectedAptNumbers, num], true);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (isSaving) return;
    setError(null);
    if (guestAr.trim().length < 2) {
      setError(isAr ? 'يرجى إدخال اسم الضيف.' : 'Please enter guest name.');
      return;
    }
    if (phone.replace(/\D/g, '').length < 9) {
      setError(isAr ? 'يرجى إدخال رقم جوال صحيح.' : 'Please enter a valid phone number.');
      return;
    }
    if (selectedAptNumbers.length === 0) {
      setError(isAr ? 'يرجى اختيار شقة واحدة على الأقل.' : 'Please select at least one apartment.');
      return;
    }
    if (guestCount < 1 || guestCount > maxGuestsCapacity) {
      setError(
        isAr
          ? `عدد الضيوف يجب ألا يتجاوز الطاقة الاستيعابية للشقق المحددة (${maxGuestsCapacity}).`
          : `Guests count cannot exceed selected apartments capacity (${maxGuestsCapacity}).`
      );
      return;
    }
    if (!checkIn || !checkOut || nights <= 0) {
      setError(
        isAr
          ? 'تاريخ المغادرة يجب أن يكون بعد تاريخ الدخول.'
          : 'Check-out date must be after check-in date.'
      );
      return;
    }
    if (pricePerNight <= 0) {
      setError(
        isAr
          ? 'سعر الليلة يجب أن يكون أكبر من صفر.'
          : 'Price per night must be greater than zero.'
      );
      return;
    }

    const resolvedApts = normalizeAptNumbers(selectedAptNumbers[0], selectedAptNumbers);
    const primaryAptObj = liveApartments.find((a) => a.number === resolvedApts[0]);

    const buildAptSummary = (isArabicLabel: boolean): string => {
      if (resolvedApts.length === 1) {
        if (primaryAptObj) return isArabicLabel ? primaryAptObj.nameAr : primaryAptObj.nameEn;
        return isArabicLabel ? `الشقة ${resolvedApts[0]}` : `Apartment ${resolvedApts[0]}`;
      }
      const prefix = isArabicLabel ? 'شقة' : 'Apt';
      const sep = isArabicLabel ? '، ' : ', ';
      const joined = resolvedApts.map((n) => `${prefix} ${n}`).join(sep);
      return joined.length <= 240
        ? joined
        : `${resolvedApts.slice(0, 12).map((n) => `${prefix} ${n}`).join(sep)} +${resolvedApts.length - 12}`;
    };

    const ref =
      mode === 'edit' && booking
        ? booking.ref
        : `BRM-${new Date().getFullYear()}-${Math.floor(5000 + Math.random() * 4900)}`;

    // Enforce live overlap & closure parity with BookingPage for active bookings
    if (status !== 'cancelled' && status !== 'checked_out') {
      for (const aptNum of resolvedApts) {
        const aptObj = fullApartments.find((a) => a.number === aptNum);
        if (aptObj && hasClosureInRange(aptNum, aptObj.category, checkIn, checkOut)) {
          setError(
            isAr
              ? `الشقة ${aptNum} مغلقة خلال الفترة من ${checkIn} إلى ${checkOut}. يرجى اختيار شقة أو تواريخ أخرى.`
              : `Apartment ${aptNum} is closed between ${checkIn} and ${checkOut}. Please pick another unit or dates.`
          );
          return;
        }
        const clash = existingReservations.find((other) => {
          if (other.ref === ref) return false;
          if (other.status === 'cancelled' || other.status === 'checked_out') return false;
          const otherApts = normalizeAptNumbers(other.aptNumber, other.aptNumbers);
          return otherApts.includes(aptNum) && checkIn < other.checkOut && checkOut > other.checkIn;
        });
        if (clash) {
          setError(
            isAr
              ? `تعارض في الشقة ${aptNum}: محجوزة مسبقاً للضيف ${clash.guestAr} (${clash.ref}) من ${clash.checkIn} إلى ${clash.checkOut}.`
              : `Overlap on Apt ${aptNum}: already booked by ${clash.guestEn} (${clash.ref}) from ${clash.checkIn} to ${clash.checkOut}.`
          );
          return;
        }
      }
    }

    const saved: AdminReservation = {
      ref,
      guestAr: guestAr.trim(),
      guestEn:
        mode === 'edit' && booking && booking.guestAr === guestAr.trim()
          ? booking.guestEn
          : guestAr.trim(),
      idNumber: idNumber.trim(),
      phone: phone.trim(),
      aptNumber: resolvedApts[0],
      aptNumbers: resolvedApts,
      apt: buildAptSummary(true),
      aptEn: buildAptSummary(false),
      apartmentsCount: resolvedApts.length,
      guestCount,
      checkIn,
      checkOut,
      nights,
      pricePerNight,
      total: computedTotal,
      source: mode === 'edit' && booking ? booking.source : 'الموقع الرسمي',
      sourceEn: mode === 'edit' && booking ? booking.sourceEn : 'Direct Website',
      notes: notes.trim() || undefined,
      status,
      payment,
      createdAt: mode === 'edit' && booking ? booking.createdAt : toLocalDateStr(new Date()),
    };

    setIsSaving(true);
    try {
      const result = await onSave(saved);
      if (result === false) {
        setError(
          isAr
            ? 'تعذّر حفظ الحجز في Firestore. تأكّد من اتصالك بالإنترنت وصلاحيات القواعد وحاول مجدداً.'
            : 'Failed to save booking in Firestore. Check your connection and rules, then try again.'
        );
        return;
      }
      if (typeof result === 'object' && result !== null && !result.ok) {
        setError(
          isAr
            ? result.errorAr ||
                'لم يتم حفظ الحجز في Firestore. أُعيدت الواجهة للحالة السابقة، يرجى المحاولة مجدداً.'
            : result.errorEn ||
                'Booking was not saved to Firestore. Previous state restored—please try again.'
        );
        return;
      }
      onClose();
    } catch {
      setError(
        isAr
          ? 'حدث خطأ أثناء الحفظ في Firestore. لم تُحفظ التغييرات، يرجى المحاولة مجدداً.'
          : 'An error occurred while saving to Firestore. Changes were not saved—please try again.'
      );
    } finally {
      setIsSaving(false);
    }
  }

  const inputCls =
    'h-[42px] w-full rounded-xl border-2 border-[#C6C0B4] bg-white px-3 text-[13px] font-semibold text-[#232427] placeholder:text-[#787980] focus:border-[#8F6309] focus:outline-none';
  const labelCls = 'mb-1 block text-[11.5px] font-bold text-[#4E4F54]';

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[180] flex items-center justify-center bg-[#1F1F21]/55 p-3 backdrop-blur-[3px] sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSaving) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="flex max-h-[92dvh] w-full max-w-[660px] flex-col overflow-hidden rounded-3xl border-2 border-[#C6C0B4] bg-[#FAF9F6] shadow-[0_26px_60px_-20px_rgba(35,36,39,0.4)]"
      >
        <div
          className="h-1.5 w-full shrink-0"
          style={{ background: 'linear-gradient(90deg, #A27008 0%, #E6BF5A 50%, #C89119 100%)' }}
          aria-hidden="true"
        />

        <div className="flex shrink-0 items-center justify-between gap-3 border-b-2 border-[#E4DFD4] bg-white px-4 py-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border-2 border-[#C89119] bg-[#FBF3DC] text-[#8F6309]">
              <Edit3 className="h-5 w-5" strokeWidth={2.2} />
            </span>
            <div className="min-w-0">
              <h3 className="text-[16px] font-extrabold text-[#232427] sm:text-[18px]">
                {mode === 'edit'
                  ? isAr
                    ? 'تعديل بيانات الحجز'
                    : 'Edit Reservation'
                  : isAr
                    ? 'إضافة حجز جديد'
                    : 'Add New Reservation'}
              </h3>
              {mode === 'edit' && booking && (
                <p dir="ltr" className="text-start text-[12px] font-extrabold text-[#8F6309] tabular-nums">
                  {booking.ref}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            disabled={isSaving}
            onClick={() => {
              if (!isSaving) onClose();
            }}
            aria-label={isAr ? 'إغلاق' : 'Close'}
            className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border-2 border-[#C6C0B4] bg-[#FAF9F6] text-[#3A3B3F] transition-colors hover:border-[#8F6309] hover:text-[#8F6309] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <X className="h-4.5 w-4.5" strokeWidth={2.4} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6">
          <fieldset
            disabled={isSaving}
            className="min-w-0 space-y-4 disabled:opacity-80"
          >
          {error && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-xl border-2 border-[#DA8A91] bg-[#FDEAEB] px-3.5 py-2.5 text-[12.5px] font-bold text-[#8F212B]"
            >
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Guest Fields — NO Email */}
          <div className="grid grid-cols-1 gap-3 rounded-2xl border-2 border-[#D4CEC2] bg-white p-3.5 sm:grid-cols-3 sm:p-4">
            <div className="sm:col-span-3">
              <label className={labelCls}>{isAr ? 'اسم الضيف *' : 'Guest Name *'}</label>
              <input
                type="text"
                value={guestAr}
                onChange={(e) => setGuestAr(e.target.value)}
                placeholder={isAr ? 'الاسم الكامل' : 'Full name'}
                className={inputCls}
                required
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>{isAr ? 'رقم الجوال *' : 'Phone *'}</label>
              <input
                type="tel"
                dir="ltr"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+966 5X XXX XXXX"
                className={`${inputCls} text-start`}
                required
              />
            </div>
            <div>
              <label className={labelCls}>{isAr ? 'رقم الهوية / الإقامة' : 'ID / Iqama'}</label>
              <input
                type="text"
                dir="ltr"
                value={idNumber}
                onChange={(e) => setIdNumber(e.target.value)}
                placeholder="10XXXXXXXX"
                className={`${inputCls} text-start`}
              />
            </div>
          </div>

          {/* Apartment & Dates — Strictly Apartments (NO Units) & Capacity-Limited Guests */}
          <div className="rounded-2xl border-2 border-[#D4CEC2] bg-white p-3.5 sm:p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className={labelCls}>
                  {selectedAptNumbers.length > 1
                    ? isAr
                      ? 'الشقة الرئيسية'
                      : 'Primary Apartment'
                    : isAr
                      ? 'الشقة'
                      : 'Apartment'}
                </label>
                <select
                  value={selectedAptNumbers[0] ?? 1}
                  onChange={(e) => handlePrimaryAptChange(Number(e.target.value))}
                  className={inputCls}
                >
                  {liveApartments.map((a) => (
                    <option key={a.id} value={a.number}>
                      {isAr
                        ? `${a.nameAr} (${a.categoryAr} · سعة ${a.guests})`
                        : `${a.nameEn} (${a.categoryEn} · max ${a.guests})`}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>
                  {isAr ? 'عدد الشقق المحددة' : 'Selected Apartments'}
                </label>
                <div className="flex h-[42px] items-center justify-between rounded-xl border-2 border-[#C89119] bg-[#FBF3DC] px-3 text-[12.5px] font-extrabold text-[#5C4005]">
                  <span className="tabular-nums">
                    {formatApartmentsCount(apartmentsCount, isAr)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowAptPicker((v) => !v)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[#8F6309] bg-white px-2.5 py-0.5 text-[11px] font-extrabold text-[#8F6309] transition-colors hover:bg-[#FAF9F6]"
                  >
                    <Plus className="h-3 w-3" strokeWidth={2.8} />
                    <span>{showAptPicker ? (isAr ? 'إخفاء' : 'Hide') : (isAr ? 'إضافة / تعديل' : 'Add / Edit')}</span>
                  </button>
                </div>
              </div>
              <div>
                <label className={labelCls}>
                  {isAr ? 'عدد الضيوف' : 'Guests'}
                </label>
                <input
                  type="number"
                  min={1}
                  max={maxGuestsCapacity}
                  value={guestCount}
                  onChange={(e) => {
                    const val = Number(e.target.value) || 1;
                    setGuestCount(Math.min(maxGuestsCapacity, Math.max(1, val)));
                  }}
                  className={inputCls}
                />
                <p className="mt-1 text-[10.5px] font-bold text-[#8F6309]">
                  {isAr
                    ? `الحد الأقصى المتاح: ${maxGuestsCapacity} ضيوف`
                    : `Max capacity: ${maxGuestsCapacity} guests`}
                </p>
              </div>
            </div>

            {/* Selected apartments chips — always shows full aptNumbers list */}
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {selectedAptNumbers.map((num) => {
                const found = liveApartments.find((a) => a.number === num);
                const label = found ? (isAr ? found.nameAr : found.nameEn) : `${isAr ? 'شقة' : 'Apt'} ${num}`;
                return (
                  <span
                    key={num}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#C89119] bg-[#FBF3DC] px-2.5 py-1 text-[11px] font-extrabold text-[#5C4005]"
                  >
                    <Building2 className="h-3 w-3 text-[#8F6309]" strokeWidth={2.2} />
                    <span>{label}</span>
                    {selectedAptNumbers.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleToggleExtraApt(num)}
                        aria-label={isAr ? `إزالة الشقة ${num}` : `Remove apartment ${num}`}
                        className="inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded-full bg-white text-[#8F212B] transition-colors hover:bg-[#FDEAEB]"
                      >
                        <X className="h-2.5 w-2.5" strokeWidth={2.8} />
                      </button>
                    )}
                  </span>
                );
              })}
            </div>

            {/* Expandable multi-apartment picker */}
            {showAptPicker && (
              <div className="mt-3 rounded-xl border-2 border-[#D4CEC2] bg-[#FAF9F6] p-3">
                <div className="relative mb-2.5">
                  <Search
                    className="pointer-events-none absolute top-1/2 start-3 h-3.5 w-3.5 -translate-y-1/2 text-[#5D5E64]"
                    strokeWidth={2.2}
                  />
                  <input
                    type="search"
                    value={aptSearch}
                    onChange={(e) => setAptSearch(e.target.value)}
                    placeholder={
                      isAr
                        ? 'ابحث برقم الشقة أو الفئة...'
                        : 'Search by apartment number or category...'
                    }
                    className="h-[36px] w-full rounded-full border border-[#C6C0B4] bg-white ps-9 pe-3 text-[12px] font-semibold text-[#232427] placeholder:text-[#787980] focus:border-[#8F6309] focus:outline-none"
                  />
                </div>
                <div className="grid max-h-[168px] grid-cols-2 gap-1.5 overflow-y-auto pe-1 sm:grid-cols-3">
                  {filteredPickerApartments.map((a) => {
                    const checked = selectedAptNumbers.includes(a.number);
                    return (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() => handleToggleExtraApt(a.number)}
                        className={`flex cursor-pointer items-center justify-between gap-1.5 rounded-lg border px-2.5 py-1.5 text-start text-[11px] font-bold transition-colors ${
                          checked
                            ? 'border-[#8F6309] bg-[#FBF3DC] text-[#5C4005]'
                            : 'border-[#D4CEC2] bg-white text-[#2B2C30] hover:border-[#C89119]'
                        }`}
                      >
                        <span className="truncate">
                          #{a.number} · {isAr ? a.categoryAr : a.categoryEn}
                        </span>
                        {checked && <Check className="h-3.5 w-3.5 shrink-0 text-[#8F6309]" strokeWidth={2.8} />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className={labelCls}>{isAr ? 'تاريخ الدخول *' : 'Check-in *'}</label>
                <input
                  type="date"
                  dir="ltr"
                  value={checkIn}
                  onChange={(e) => setCheckIn(e.target.value)}
                  className={inputCls}
                  required
                />
              </div>
              <div>
                <label className={labelCls}>{isAr ? 'تاريخ المغادرة *' : 'Check-out *'}</label>
                <input
                  type="date"
                  dir="ltr"
                  value={checkOut}
                  onChange={(e) => setCheckOut(e.target.value)}
                  className={`${inputCls} ${
                    nights <= 0 && checkIn && checkOut ? '!border-[#C4505B] !bg-[#FDEAEB]' : ''
                  }`}
                  required
                />
              </div>
              <div>
                <label className={labelCls}>
                  {apartmentsCount > 1
                    ? isAr
                      ? 'سعر الليلة للشقة (ر.س)'
                      : 'Rate / Night / Apt (SAR)'
                    : isAr
                      ? 'سعر الليلة (ر.س)'
                      : 'Nightly Rate (SAR)'}
                </label>
                <input
                  type="number"
                  min={1}
                  value={pricePerNight}
                  onChange={(e) => setPricePerNight(Math.max(0, Number(e.target.value) || 0))}
                  className={inputCls}
                  required
                />
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border-2 border-[#C89119] bg-[#FBF3DC] px-3.5 py-2.5 text-[12.5px] font-bold">
              <span className="text-[#5C4005]">
                {nights > 0
                  ? isAr
                    ? `المدة: ${nights} ليالٍ × ${formatApartmentsCount(apartmentsCount, isAr)}`
                    : `Duration: ${nights} night(s) × ${formatApartmentsCount(apartmentsCount, isAr)}`
                  : isAr
                    ? 'اختر تاريخ مغادرة بعد الدخول'
                    : 'Choose check-out after check-in'}
              </span>
              <span className="text-[16px] font-extrabold text-[#232427] tabular-nums">
                {computedTotal.toLocaleString()} {isAr ? 'ر.س' : 'SAR'}
              </span>
            </div>
          </div>

          {/* Status & Payment ONLY (NO Booking Source!) */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <p className={labelCls}>{isAr ? 'حالة الحجز' : 'Booking Status'}</p>
              <BramDropdownSelect
                value={status}
                onChange={setStatus}
                triggerClassName={`min-h-[42px] text-[12.5px] ${RES_STATUS_META[status].select}`}
                options={(Object.keys(RES_STATUS_META) as ReservationStatus[]).map((k) => ({
                  value: k,
                  label: isAr ? RES_STATUS_META[k].ar : RES_STATUS_META[k].en,
                  dotClass: RES_STATUS_META[k].dot,
                }))}
              />
            </div>
            <div>
              <p className={labelCls}>{isAr ? 'حالة الدفع' : 'Payment Status'}</p>
              <BramDropdownSelect
                value={payment}
                onChange={setPayment}
                triggerClassName={`min-h-[42px] text-[12.5px] ${PAYMENT_STATUS_META[payment].select}`}
                options={(Object.keys(PAYMENT_STATUS_META) as PaymentStatus[]).map((k) => ({
                  value: k,
                  label: isAr ? PAYMENT_STATUS_META[k].ar : PAYMENT_STATUS_META[k].en,
                  dotClass: PAYMENT_STATUS_META[k].dot,
                }))}
              />
            </div>
          </div>

          {/* Notes */}
          <div>
            <label className={labelCls}>{isAr ? 'ملاحظات (اختياري)' : 'Notes (Optional)'}</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={
                isAr
                  ? 'أي طلبات خاصة للضيف أو تفاصيل التحويل...'
                  : 'Special requests or payment notes...'
              }
              className="w-full rounded-xl border-2 border-[#C6C0B4] bg-white px-3 py-2 text-[13px] font-medium text-[#232427] placeholder:text-[#787980] focus:border-[#8F6309] focus:outline-none"
            />
          </div>
          </fieldset>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2.5 border-t-2 border-[#E4DFD4] bg-white px-4 py-3.5 sm:px-6">
          <button type="submit" disabled={isSaving} className={`${GOLD_BTN} flex-1`}>
            {isSaving ? (
              <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2.4} />
            ) : (
              <Check className="h-4 w-4" strokeWidth={2.6} />
            )}
            <span>
              {isSaving
                ? isAr
                  ? 'جاري الحفظ...'
                  : 'Saving...'
                : mode === 'edit'
                  ? isAr
                    ? 'حفظ التعديلات'
                    : 'Save Changes'
                  : isAr
                    ? 'إضافة الحجز'
                    : 'Create Booking'}
            </span>
          </button>
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className={`${WHITE_BTN} flex-1 disabled:opacity-50 sm:flex-none`}
          >
            {isAr ? 'إلغاء' : 'Cancel'}
          </button>
        </div>
      </form>
    </div>
  );
}

/* ======================= 3. DELETE CONFIRM MODAL ======================= */
export function DeleteBookingModal({
  booking,
  lang,
  onCancel,
  onConfirm,
}: {
  booking: AdminReservation | null;
  lang: AdminLang;
  onCancel: () => void;
  onConfirm: (ref: string) => Promise<boolean | ReservationMutationResult> | void;
}) {
  const isAr = lang === 'ar';
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setIsDeleting(false);
    setError(null);
  }, [booking?.ref]);

  useEffect(() => {
    if (!booking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isDeleting) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [booking, isDeleting, onCancel]);

  if (!booking) return null;

  async function handleConfirmClick() {
    if (!booking || isDeleting) return;
    setIsDeleting(true);
    setError(null);
    try {
      const result = await onConfirm(booking.ref);
      if (result === false) {
        setError(
          isAr
            ? 'تعذّر حذف الحجز من Firestore. لم يُحذف السجل؛ تحقّق من الاتصال وأعد المحاولة.'
            : 'Failed to delete booking from Firestore. The booking was kept intact—please check your connection and retry.'
        );
        return;
      }
      if (typeof result === 'object' && result !== null && !result.ok) {
        setError(
          isAr
            ? result.errorAr ||
                'لم يُحذف الحجز من Firestore. أُبقي السجل كما هو، يرجى المحاولة مجدداً.'
            : result.errorEn ||
                'Booking was not deleted from Firestore. Record kept intact—please try again.'
        );
        return;
      }
    } catch {
      setError(
        isAr
          ? 'حدث خطأ أثناء حذف الحجز من Firestore. لم يُحذف السجل، يرجى المحاولة مجدداً.'
          : 'An error occurred while deleting from Firestore. Record kept intact—please try again.'
      );
    } finally {
      setIsDeleting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[190] flex items-center justify-center bg-[#1F1F21]/55 p-3 backdrop-blur-[3px] sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isDeleting) onCancel();
      }}
    >
      <div className="w-full max-w-[440px] overflow-hidden rounded-3xl border-2 border-[#C6C0B4] bg-white shadow-2xl">
        <div className="flex items-center gap-3 border-b-2 border-[#DA8A91] bg-[#FDEAEB] p-5">
          <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border-2 border-[#DA8A91] bg-white text-[#8F212B]">
            <AlertCircle className="h-6 w-6" strokeWidth={2.3} />
          </span>
          <div>
            <h3 className="text-[17px] font-extrabold text-[#8F212B]">
              {isAr ? 'تأكيد حذف الحجز' : 'Confirm Booking Deletion'}
            </h3>
            <p className="text-[12px] font-semibold text-[#8F212B]/80">
              {isAr
                ? 'سيُحذف السجل من القائمة والتقويم بعد تأكيد قاعدة البيانات'
                : 'Removes this booking after Firestore confirmation'}
            </p>
          </div>
        </div>

        <div className="space-y-3 p-5">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border-2 border-[#DA8A91] bg-[#FDEAEB] px-3.5 py-2.5 text-[12px] font-bold leading-snug text-[#8F212B]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="space-y-2 rounded-2xl border-2 border-[#E4E0D7] bg-[#FAF9F6] p-4 text-[12.5px]">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#5D5E64]">
                {isAr ? 'رقم الحجز:' : 'Reference:'}
              </span>
              <span dir="ltr" className="font-extrabold text-[#8F6309] tabular-nums">
                {booking.ref}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#5D5E64]">{isAr ? 'الضيف:' : 'Guest:'}</span>
              <span className="font-bold text-[#232427]">
                {isAr ? booking.guestAr : booking.guestEn}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#5D5E64]">
                {isAr ? 'الشقة / الشقق:' : 'Apartment(s):'}
              </span>
              <span className="text-end font-bold text-[#232427]">
                {isAr ? booking.apt : booking.aptEn}
                {normalizeAptNumbers(booking.aptNumber, booking.aptNumbers).length > 1
                  ? ` (${formatAptNumbersInline(booking, isAr)})`
                  : ''}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#5D5E64]">{isAr ? 'الفترة:' : 'Dates:'}</span>
              <span dir="ltr" className="font-bold text-[#232427] tabular-nums">
                {booking.checkIn} → {booking.checkOut}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 border-t border-[#E4E0D7] pt-2">
              <span className="font-semibold text-[#5D5E64]">{isAr ? 'الإجمالي:' : 'Total:'}</span>
              <span className="font-extrabold text-[#232427] tabular-nums">
                {booking.total.toLocaleString()} {isAr ? 'ر.س' : 'SAR'}
              </span>
            </div>
          </div>

          <div className="flex gap-2.5 pt-1">
            <button
              type="button"
              disabled={isDeleting}
              onClick={() => {
                if (!isDeleting) onCancel();
              }}
              className={`${WHITE_BTN} flex-1 disabled:cursor-not-allowed disabled:opacity-50`}
            >
              {isAr ? 'إلغاء' : 'Cancel'}
            </button>
            <button
              type="button"
              disabled={isDeleting}
              onClick={() => void handleConfirmClick()}
              className="inline-flex min-h-[42px] flex-1 cursor-pointer items-center justify-center gap-2 rounded-full border-2 border-[#8F212B] bg-[#B8323F] px-5 py-1.5 text-[13px] font-bold text-white transition-colors hover:bg-[#992530] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isDeleting ? (
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2.4} />
              ) : (
                <Trash2 className="h-4 w-4" strokeWidth={2.3} />
              )}
              <span>
                {isDeleting
                  ? isAr
                    ? 'جاري الحذف...'
                    : 'Deleting...'
                  : isAr
                    ? 'تأكيد الحذف'
                    : 'Delete'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
