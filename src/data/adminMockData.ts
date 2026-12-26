import { BRAM_BANK_INFO } from './bookingPageContent';

export type AdminLang = 'ar' | 'en';
export type AdminTheme = 'light' | 'dark';

export type AdminSectionId =
  | 'dashboard'
  | 'reservations'
  | 'calendar'
  | 'apartments'
  | 'pricing'
  | 'offers'
  | 'services'
  | 'content'
  | 'management';

export interface AdminNavItem {
  id: AdminSectionId;
  ar: string;
  en: string;
  group: 'core' | 'operations' | 'finance' | 'system';
  badge?: number;
}

export const ADMIN_NAV_GROUPS: { id: AdminNavItem['group']; ar: string; en: string }[] = [
  { id: 'core', ar: 'الإدارة الرئيسية', en: 'Core Management' },
  { id: 'operations', ar: 'العمليات والضيوف', en: 'Operations & Guests' },
  { id: 'finance', ar: 'المالية والتسويق', en: 'Finance & Growth' },
  { id: 'system', ar: 'النظام والإعدادات', en: 'System & Settings' },
];

export const ADMIN_NAV_ITEMS: AdminNavItem[] = [
  { id: 'dashboard', ar: 'لوحة التحكم', en: 'Dashboard', group: 'core' },
  { id: 'reservations', ar: 'الحجوزات', en: 'Reservations', group: 'core' },
  { id: 'calendar', ar: 'تقويم الحجوزات', en: 'Booking Calendar', group: 'core' },
  { id: 'apartments', ar: 'إدارة الشقق', en: 'Apartments', group: 'core' },
  { id: 'pricing', ar: 'أسعار الفترات والإغلاق', en: 'Period Pricing & Closures', group: 'core' },
  { id: 'services', ar: 'الخدمات والمرافق', en: 'Services & Facilities', group: 'operations' },
  { id: 'offers', ar: 'العروض والخصومات', en: 'Offers & Discounts', group: 'finance' },
  { id: 'content', ar: 'إدارة محتوى الموقع', en: 'Website Content', group: 'system' },
  { id: 'management', ar: 'الإدارة', en: 'Administration', group: 'system' },
];

export type UnitStatus = 'available' | 'occupied' | 'reserved' | 'cleaning' | 'maintenance';

export interface AdminApartmentRow {
  id: string;
  number: number;
  nameAr: string;
  nameEn: string;
  categoryAr: string;
  categoryEn: string;
  floor: number;
  areaSqm: number;
  guests: number;
  nightlyPrice: number;
  status: UnitStatus;
  housekeeper: string;
}

export type ReservationStatus = 'pending' | 'confirmed' | 'checked_in' | 'checked_out' | 'cancelled';
export type PaymentStatus = 'awaiting' | 'paid' | 'partial' | 'refunded';

export interface AdminReservation {
  ref: string;
  guestAr: string;
  guestEn: string;
  idNumber: string;
  phone: string;
  aptNumber: number;
  aptNumbers?: number[];
  apt: string;
  aptEn: string;
  apartmentsCount: number;
  guestCount: number;
  checkIn: string;
  checkOut: string;
  nights: number;
  pricePerNight: number;
  total: number;
  source: string;
  sourceEn: string;
  notes?: string;
  status: ReservationStatus;
  payment: PaymentStatus;
  appliedOfferId?: string;
  appliedOfferCode?: string;
  appliedOfferTitle?: string;
  discountAmount?: number;
  createdAt: string;
  /** Client-side epoch ms derived from Firestore serverCreatedAt Timestamp (never written back). */
  serverCreatedAtMs?: number;
}
export type FinancialPeriod = 'week' | 'month' | 'year';

export const ADMIN_HOTEL_INFO = {
  nameAr: 'برام للشقق الفندقية',
  nameEn: 'Bram Hotel & Suites',
  addressAr: 'طريق الأمير متعب بن عبدالعزيز، حي الصفا، جدة',
  addressEn: 'Prince Mutaib Bin Abdulaziz Rd, Al-Safa District, Jeddah',
  phone: '0556993366 / 0590666613',
  email: 'bramsuites@gmail.com',
  checkIn: '14:00',
  checkOut: '12:00',
  currency: 'SAR',
  accountNumber: BRAM_BANK_INFO.accountNumber,
  iban: BRAM_BANK_INFO.iban,
};
