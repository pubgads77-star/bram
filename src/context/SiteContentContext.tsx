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
  doc,
  onSnapshot,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import { APARTMENTS_CONTENT } from '../data/apartmentsContent';
import { BOOKING_PAGE_CONTENT, BRAM_BANK_INFO } from '../data/bookingPageContent';
import {
  BRAM_EMAIL,
  BRAM_PHONE_LOCAL,
  BRAM_PHONE_SECONDARY_LOCAL,
  BRAM_WHATSAPP_INTL,
  BRAM_WHATSAPP_SECONDARY_INTL,
  CONTACT_CONTENT,
} from '../data/contactContent';
import { FACILITIES_CONTENT } from '../data/facilitiesContent';
import { HOME_CONTENT } from '../data/homeContent';
import { BRAM_MAPS_URL, LOCATION_CONTENT } from '../data/locationContent';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { useFirebaseAuth } from './FirebaseAuthContext';
import {
  ReservationSyncError,
  assertOnlineForWrite,
  runWithWriteTimeout,
  stripUndefined,
} from '../utils/firestoreSync';

export type SiteLang = 'ar' | 'en';

export interface FacilityLocaleFields {
  categoryLabel: string;
  title: string;
  description: string;
  imageAlt: string;
  specs: string[];
}

export interface ManagedFacility {
  id: string;
  enabled: boolean;
  image: string;
  ar: FacilityLocaleFields;
  en: FacilityLocaleFields;
}

export interface FacilityPresetImage {
  id: string;
  labelAr: string;
  labelEn: string;
  src: string;
}

export const FACILITY_PRESET_IMAGES: FacilityPresetImage[] = FACILITIES_CONTENT.ar.items.map(
  (item, idx) => ({
    id: item.id,
    labelAr: item.title,
    labelEn: FACILITIES_CONTENT.en.items[idx]?.title ?? item.title,
    src: item.image,
  })
);

export interface SiteSharedContent {
  brandNameAr: string;
  brandNameEn: string;
  seoTitle: string;
  seoDescription: string;
  phone1Local: string;
  phone1Intl: string;
  phone2Local: string;
  phone2Intl: string;
  email: string;
  mapsUrl: string;
  snapchatUrl: string;
  tiktokUrl: string;
  socialHandle: string;
  bankNameAr: string;
  bankNameEn: string;
  bankBeneficiaryAr: string;
  bankBeneficiaryEn: string;
  bankAccount: string;
  bankIban: string;
}

export const BANK_FIELD_KEYS = [
  'shared.bankNameAr',
  'shared.bankNameEn',
  'shared.bankBeneficiaryAr',
  'shared.bankBeneficiaryEn',
  'shared.bankAccount',
  'shared.bankIban',
] as const;

export type BankFieldKey = (typeof BANK_FIELD_KEYS)[number];

export interface BankDetailsMissingField {
  key: BankFieldKey;
  labelAr: string;
  labelEn: string;
}

export interface BankDetailsStatus {
  isComplete: boolean;
  missingFields: BankDetailsMissingField[];
  missingKeys: Set<BankFieldKey>;
  hasMissingBankName: boolean;
  hasMissingBeneficiary: boolean;
}

export function getBankDetailsStatus(shared: SiteSharedContent): BankDetailsStatus {
  const missingFields: BankDetailsMissingField[] = [];
  if (!shared.bankNameAr?.trim()) {
    missingFields.push({
      key: 'shared.bankNameAr',
      labelAr: 'اسم البنك (عربي)',
      labelEn: 'Bank Name (Arabic)',
    });
  }
  if (!shared.bankNameEn?.trim()) {
    missingFields.push({
      key: 'shared.bankNameEn',
      labelAr: 'اسم البنك (إنجليزي)',
      labelEn: 'Bank Name (English)',
    });
  }
  if (!shared.bankBeneficiaryAr?.trim()) {
    missingFields.push({
      key: 'shared.bankBeneficiaryAr',
      labelAr: 'اسم المستفيد (عربي)',
      labelEn: 'Beneficiary Name (Arabic)',
    });
  }
  if (!shared.bankBeneficiaryEn?.trim()) {
    missingFields.push({
      key: 'shared.bankBeneficiaryEn',
      labelAr: 'اسم المستفيد (إنجليزي)',
      labelEn: 'Beneficiary Name (English)',
    });
  }
  if (!shared.bankAccount?.trim()) {
    missingFields.push({
      key: 'shared.bankAccount',
      labelAr: 'رقم الحساب البنكي',
      labelEn: 'Bank Account Number',
    });
  }
  if (!shared.bankIban?.trim()) {
    missingFields.push({
      key: 'shared.bankIban',
      labelAr: 'رقم الآيبان (IBAN)',
      labelEn: 'Bank IBAN',
    });
  }
  const missingKeys = new Set<BankFieldKey>(missingFields.map((f) => f.key));
  return {
    isComplete: missingFields.length === 0,
    missingFields,
    missingKeys,
    hasMissingBankName:
      missingKeys.has('shared.bankNameAr') || missingKeys.has('shared.bankNameEn'),
    hasMissingBeneficiary:
      missingKeys.has('shared.bankBeneficiaryAr') || missingKeys.has('shared.bankBeneficiaryEn'),
  };
}

export interface NavLinkContent {
  label: string;
  subtitle: string;
}

export interface SiteNavContent {
  bookCta: string;
  bottomBookCta: string;
  drawerMenuTitle: string;
  adminButton: string;
  drawerTagline: string;
  home: NavLinkContent;
  cars: NavLinkContent;
  offers: NavLinkContent;
  contact: NavLinkContent;
}

export interface SiteFooterContent {
  about: string;
  copyright: string;
  snapchatLabel: string;
  tiktokLabel: string;
}

export interface SiteHomeContent {
  hero: {
    locationLine: string;
    title: string;
    description: string;
    primaryCta: string;
    secondaryCta: string;
  };
  facts: { value: string; label: string }[];
  amenitiesSection: {
    kicker: string;
    heading: string;
    items: { number: string; title: string; description: string }[];
  };
  gatewaySection: {
    heading: string;
    items: { number: string; key: 'suites' | 'location' | 'contact'; title: string; subtitle: string }[];
  };
}

export interface SiteFacilityContent {
  id: string;
  categoryLabel: string;
  title: string;
  description: string;
  imageAlt: string;
  specs: string[];
}

export interface SiteSuitesContent {
  currency: string;
  perNight: string;
  header: {
    kicker: string;
    title: string;
    subtitle: string;
    note: string;
  };
  searchPlaceholder: string;
  searchClearLabel: string;
  categories: { id: 'all' | 'studio' | 'one-br' | 'two-br' | 'family' | (string & {}); label: string }[];
  cardDetailsCta: string;
  empty: {
    title: string;
    subtitle: string;
    resetCta: string;
  };
  modal: {
    backLabel: string;
    zoomLabel: string;
    exitZoomLabel: string;
    prevImageLabel: string;
    nextImageLabel: string;
    specsTitle: string;
    featuresTitle: string;
    nightlyRateLabel: string;
    bookNowCta: string;
    specLabels: {
      type: string;
      area: string;
      floor: string;
      guests: string;
      bedrooms: string;
      bathrooms: string;
      beds: string;
      kitchen: string;
    };
  };
  facilitiesTabs: {
    apartments: string;
    facilities: string;
  };
  facilitiesNotice: {
    title: string;
    description: string;
  };
  facilitiesPreviewNote: string;
  browseTitle: string;
  backToFirstLabel: string;
  facilitiesEmptyTitle: string;
  facilitiesEmptySubtitle: string;
  facilities: SiteFacilityContent[];
}

export interface SiteLocationContent {
  addressText: string;
  hero: {
    kicker: string;
    title: string;
    description: string;
    openMapsCta: string;
    copyAddressCta: string;
    copiedNotice: string;
    copiedButtonLabel: string;
  };
  addressCard: {
    kicker: string;
    title: string;
    singlePropertyNote: string;
    rows: { label: string; value: string }[];
  };
  quickDistances: { value: string; label: string; detail: string }[];
  places: {
    kicker: string;
    title: string;
    subtitle: string;
    directionsCta: string;
    note: string;
    categories: { id: 'all' | 'landmarks' | 'shopping' | 'arrival' | 'services'; label: string }[];
    items: {
      id: string;
      categoryLabel: string;
      name: string;
      distance: string;
      duration: string;
      description: string;
      mapsQuery: string;
    }[];
  };
  arrivalGuide: {
    kicker: string;
    title: string;
    items: { number: string; title: string; description: string }[];
  };
}

export interface SiteContactContent {
  hero: {
    kicker: string;
    title: string;
    description: string;
    whatsappCta: string;
    callCta: string;
  };
  channels: {
    kicker: string;
    title: string;
    subtitle: string;
    whatsappCta: string;
    callCta: string;
    copyCta: string;
    copiedLabel: string;
    emailLabel: string;
    emailCta: string;
    copyEmailCta: string;
    emailCopiedLabel: string;
    socialTitle: string;
    phone1Label: string;
    phone2Label: string;
  };
  reception: {
    hoursKicker: string;
    hoursTitle: string;
    hoursValue: string;
    hoursDesc: string;
  };
  tips: {
    kicker: string;
    heading: string;
    items: { number: string; title: string; description: string }[];
  };
  whatsappMessage: string;
}

export interface SiteBookingContent {
  currency: string;
  perNight: string;
  kicker: string;
  pageTitle: string;
  stepLabels: string[];
  step1: {
    title: string;
    subtitle: string;
    countTitle: string;
    countSubtitle: string;
    searchPlaceholder: string;
    clearAllCta: string;
    browseTitle: string;
    backToFirstLabel: string;
    emptyTitle: string;
    emptyCta: string;
    continueCta: string;
  };
  step2: {
    title: string;
    subtitle: string;
    changeAptCta: string;
    yearLabel: string;
    monthLabel: string;
    legendAvailable: string;
    legendBooked: string;
    legendSelected: string;
    hintPickCheckIn: string;
    hintPickCheckOut: string;
    hintRangeBlocked: string;
    hintReady: string;
    quickNightsLabel: string;
    checkInLabel: string;
    checkOutLabel: string;
    nightsLabel: string;
    totalLabel: string;
    notSelected: string;
    previewNote: string;
    backCta: string;
    confirmCta: string;
    clearDatesCta: string;
  };
  step3: {
    title: string;
    subtitle: string;
    summaryTitle: string;
    fields: {
      fullName: string;
      fullNamePlaceholder: string;
      phone: string;
      phonePlaceholder: string;
      idNumber: string;
      idNumberPlaceholder: string;
      guests: string;
      arrivalTime: string;
      notes: string;
      notesPlaceholder: string;
    };
    errors: {
      fullName: string;
      phone: string;
      idNumber: string;
    };
    backCta: string;
    submitCta: string;
    rateLine: string;
    totalLabel: string;
  };
  step4: {
    title: string;
    subtitle: string;
  };
  step5: {
    kicker: string;
    title: string;
    subtitle: string;
    refLabel: string;
    statusLabel: string;
    continueCta: string;
  };
  step6: {
    kicker: string;
    title: string;
    subtitle: string;
    refTitle: string;
    copyRefCta: string;
    copiedShort: string;
    statusLabel: string;
    qrTitle: string;
    qrSubtitle: string;
    qrBadge: string;
    bankSectionTitle: string;
    bankNameLabel: string;
    beneficiaryLabel: string;
    accountNumberLabel: string;
    ibanLabel: string;
    copyLabel: string;
    summaryTitle: string;
    labels: {
      apartment: string;
      guestName: string;
      checkIn: string;
      checkOut: string;
      nights: string;
      total: string;
    };
    whatsappCta: string;
    attachHint: string;
    newBookingCta: string;
    whatsappHeader: string;
    whatsappFooter: string;
  };
}

export interface SiteLocalizedContent {
  nav: SiteNavContent;
  footer: SiteFooterContent;
  home: SiteHomeContent;
  suites: SiteSuitesContent;
  location: SiteLocationContent;
  contact: SiteContactContent;
  booking: SiteBookingContent;
}

export interface SiteContentData {
  shared: SiteSharedContent;
  ar: SiteLocalizedContent;
  en: SiteLocalizedContent;
}

function buildLocalizedDefaults(lang: SiteLang): SiteLocalizedContent {
  const isAr = lang === 'ar';
  const home = HOME_CONTENT[lang];
  const apt = APARTMENTS_CONTENT[lang];
  const fac = FACILITIES_CONTENT[lang];
  const loc = LOCATION_CONTENT[lang];
  const cnt = CONTACT_CONTENT[lang];
  const bk = BOOKING_PAGE_CONTENT[lang];

  return {
    nav: isAr
      ? {
          bookCta: 'احجز الآن',
          bottomBookCta: 'احجز الآن',
          drawerMenuTitle: 'القائمة الرئيسية',
          adminButton: 'لوحة الإدارة',
          drawerTagline: 'برام للشقق الفندقية · Bram Hotel & Suites',
          home: { label: 'الرئيسية', subtitle: 'الواجهة الرئيسية والوصول السريع' },
          cars: { label: 'الشقق', subtitle: 'استعراض ٧٧ شقة وصورها وتفاصيلها' },
          offers: { label: 'موقعنا', subtitle: 'العنوان في حي الصفا والأماكن القريبة' },
          contact: { label: 'تواصل معنا', subtitle: 'التواصل المباشر مع مكتب الاستقبال' },
        }
      : {
          bookCta: 'Book Now',
          bottomBookCta: 'Book Now',
          drawerMenuTitle: 'Main Menu',
          adminButton: 'Admin Panel',
          drawerTagline: 'Bram Hotel & Suites · Jeddah',
          home: { label: 'Home', subtitle: 'Main showcase & quick access' },
          cars: { label: 'Suites', subtitle: 'Browse all 77 apartments & details' },
          offers: { label: 'Location', subtitle: 'Al-Safa address & nearby landmarks' },
          contact: { label: 'Contact', subtitle: 'Speak directly with our front desk' },
        },
    footer: {
      about: home.footer.about,
      copyright: home.footer.copyright,
      snapchatLabel: isAr ? 'سناب شات' : 'Snapchat',
      tiktokLabel: isAr ? 'تيك توك' : 'TikTok',
    },
    home: {
      hero: { ...home.hero },
      facts: home.facts.map((f) => ({ ...f })),
      amenitiesSection: {
        kicker: home.amenitiesSection.kicker,
        heading: home.amenitiesSection.heading,
        items: home.amenitiesSection.items.map((it) => ({ ...it })),
      },
      gatewaySection: {
        heading: home.gatewaySection.heading,
        items: home.gatewaySection.items.map((it) => ({ ...it })),
      },
    },
    suites: {
      currency: apt.currency,
      perNight: apt.perNight,
      header: { ...apt.header },
      searchPlaceholder: apt.searchPlaceholder,
      searchClearLabel: apt.searchClearLabel,
      categories: apt.categories.map((c) => ({ ...c })),
      cardDetailsCta: apt.card.detailsCta,
      empty: { ...apt.empty },
      modal: {
        backLabel: apt.modal.backLabel,
        zoomLabel: apt.modal.zoomLabel,
        exitZoomLabel: apt.modal.exitZoomLabel,
        prevImageLabel: apt.modal.prevImageLabel,
        nextImageLabel: apt.modal.nextImageLabel,
        specsTitle: apt.modal.specsTitle,
        featuresTitle: apt.modal.featuresTitle,
        nightlyRateLabel: apt.modal.nightlyRateLabel,
        bookNowCta: apt.modal.bookNowCta,
        specLabels: { ...apt.modal.specLabels },
      },
      facilitiesTabs: { ...fac.tabs },
      facilitiesNotice: { ...fac.notice },
      facilitiesPreviewNote: fac.previewNote,
      browseTitle: isAr ? 'تصفح شقق برام الفندقية' : 'Browse Bram Apartments',
      backToFirstLabel: isAr ? 'العودة لأول 12 شقة' : 'Back to First 12',
      facilitiesEmptyTitle: isAr ? 'لا توجد مرافق معروضة حالياً' : 'No facilities currently available',
      facilitiesEmptySubtitle: isAr
        ? 'تم إيقاف عرض المرافق مؤقتاً. للاستفسار عن الخدمات المتوفرة، يسعد فريق الاستقبال بخدمتك.'
        : 'Facilities display is temporarily hidden. Please contact our front desk for available services.',
      facilities: fac.items.map((item) => ({
        id: item.id,
        categoryLabel: item.categoryLabel,
        title: item.title,
        description: item.description,
        imageAlt: item.imageAlt,
        specs: [...item.specs],
      })),
    },
    location: {
      addressText: loc.addressText,
      hero: {
        ...loc.hero,
        copiedButtonLabel: isAr ? 'تم نسخ الرابط' : 'Link Copied',
      },
      addressCard: {
        kicker: loc.addressCard.kicker,
        title: loc.addressCard.title,
        singlePropertyNote: loc.addressCard.singlePropertyNote,
        rows: loc.addressCard.rows.map((r) => ({ ...r })),
      },
      quickDistances: loc.quickDistances.map((d) => ({ ...d })),
      places: {
        kicker: loc.places.kicker,
        title: loc.places.title,
        subtitle: loc.places.subtitle,
        directionsCta: loc.places.directionsCta,
        note: loc.places.note,
        categories: loc.places.categories.map((c) => ({ ...c })),
        items: loc.places.items.map((item) => ({
          id: item.id,
          categoryLabel: item.categoryLabel,
          name: item.name,
          distance: item.distance,
          duration: item.duration,
          description: item.description,
          mapsQuery: item.mapsQuery,
        })),
      },
      arrivalGuide: {
        kicker: loc.arrivalGuide.kicker,
        title: loc.arrivalGuide.title,
        items: loc.arrivalGuide.items.map((it) => ({ ...it })),
      },
    },
    contact: {
      hero: { ...cnt.hero },
      channels: {
        kicker: cnt.channels.kicker,
        title: cnt.channels.title,
        subtitle: cnt.channels.subtitle,
        whatsappCta: cnt.channels.whatsappCta,
        callCta: cnt.channels.callCta,
        copyCta: cnt.channels.copyCta,
        copiedLabel: cnt.channels.copiedLabel,
        emailLabel: cnt.channels.emailLabel,
        emailCta: cnt.channels.emailCta,
        copyEmailCta: cnt.channels.copyEmailCta,
        emailCopiedLabel: cnt.channels.emailCopiedLabel,
        socialTitle: cnt.channels.socialTitle,
        phone1Label: cnt.channels.phones[0]?.label ?? (isAr ? 'رقم التواصل الأول' : 'Primary Contact Line'),
        phone2Label: cnt.channels.phones[1]?.label ?? (isAr ? 'رقم التواصل الثاني' : 'Secondary Contact Line'),
      },
      reception: { ...cnt.reception },
      tips: {
        kicker: cnt.tips.kicker,
        heading: cnt.tips.heading,
        items: cnt.tips.items.map((it) => ({ ...it })),
      },
      whatsappMessage: cnt.whatsappMessage,
    },
    booking: {
      currency: bk.currency,
      perNight: bk.perNight,
      kicker: bk.kicker,
      pageTitle: bk.pageTitle,
      stepLabels: bk.steps.map((s) => s.label),
      step1: {
        title: bk.step1.title,
        subtitle: bk.step1.subtitle,
        countTitle: bk.step1.countTitle,
        countSubtitle: bk.step1.countSubtitle,
        searchPlaceholder: isAr
          ? 'ابحث برقم الشقة مباشرة (مثلاً: 54)...'
          : 'Search by apartment number (e.g. 54)...',
        clearAllCta: isAr ? 'مسح الاختيار' : 'Clear all',
        browseTitle: isAr ? 'التنقل بين الشقق المتاحة' : 'Browse Available Apartments',
        backToFirstLabel: isAr ? 'العودة لأول 12 شقة' : 'Back to First 12',
        emptyTitle: isAr ? 'لا توجد شقة بهذا الرقم' : 'No apartment matches that number',
        emptyCta: isAr ? 'عرض جميع الشقق' : 'Show All Apartments',
        continueCta: isAr ? 'متابعة' : 'Continue',
      },
      step2: { ...bk.step2 },
      step3: {
        title: bk.step3.title,
        subtitle: bk.step3.subtitle,
        summaryTitle: bk.step3.summaryTitle,
        fields: { ...bk.step3.fields },
        errors: { ...bk.step3.errors },
        backCta: bk.step3.backCta,
        submitCta: bk.step3.submitCta,
        rateLine: bk.step3.rateLine,
        totalLabel: bk.step3.totalLabel,
      },
      step4: { ...bk.step4 },
      step5: { ...bk.step5 },
      step6: {
        kicker: bk.step6.kicker,
        title: bk.step6.title,
        subtitle: bk.step6.subtitle,
        refTitle: bk.step6.refTitle,
        copyRefCta: bk.step6.copyRefCta,
        copiedShort: bk.step6.copiedShort,
        statusLabel: bk.step6.statusLabel,
        qrTitle: bk.step6.qrTitle,
        qrSubtitle: bk.step6.qrSubtitle,
        qrBadge: isAr ? 'رمز التحويل' : 'Transfer QR',
        bankSectionTitle: bk.step6.bankSectionTitle,
        bankNameLabel: isAr ? 'اسم البنك' : 'Bank Name',
        beneficiaryLabel: isAr ? 'اسم المستفيد' : 'Beneficiary Name',
        accountNumberLabel: bk.step6.accountNumberLabel,
        ibanLabel: bk.step6.ibanLabel,
        copyLabel: bk.step6.copyLabel,
        summaryTitle: bk.step6.summaryTitle,
        labels: { ...bk.step6.labels },
        whatsappCta: bk.step6.whatsappCta,
        attachHint: bk.step6.attachHint,
        newBookingCta: bk.step6.newBookingCta,
        whatsappHeader: isAr
          ? 'السلام عليكم، أريد تأكيد حجزي في برام للشقق الفندقية.'
          : 'Hello, I would like to confirm my reservation at Bram Hotel & Suites.',
        whatsappFooter: isAr
          ? 'سأقوم الآن بإلصاق وإرسال صورة إيصال التحويل البنكي لتأكيد الحجز.'
          : 'I will now attach the bank transfer receipt image to confirm my booking.',
      },
    },
  };
}

export const DEFAULT_SITE_CONTENT: SiteContentData = {
  shared: {
    brandNameAr: 'برام للشقق الفندقية',
    brandNameEn: 'Bram Hotel & Suites',
    seoTitle: 'برام للشقق الفندقية | Bram Hotel & Suites',
    seoDescription:
      'برام للشقق الفندقية في حي الصفا بجدة — إقامة هادئة بخدمات أربع نجوم ومسبح داخلي واستقبال 24 ساعة.',
    phone1Local: BRAM_PHONE_LOCAL,
    phone1Intl: BRAM_WHATSAPP_INTL,
    phone2Local: BRAM_PHONE_SECONDARY_LOCAL,
    phone2Intl: BRAM_WHATSAPP_SECONDARY_INTL,
    email: BRAM_EMAIL,
    mapsUrl: BRAM_MAPS_URL,
    snapchatUrl: 'https://www.snapchat.com/@bram.hotel6',
    tiktokUrl: 'https://www.tiktok.com/@bram.hotel6',
    socialHandle: '@bram.hotel6',
    bankNameAr: '',
    bankNameEn: '',
    bankBeneficiaryAr: '',
    bankBeneficiaryEn: '',
    bankAccount: BRAM_BANK_INFO.accountNumber,
    bankIban: BRAM_BANK_INFO.iban,
  },
  ar: buildLocalizedDefaults('ar'),
  en: buildLocalizedDefaults('en'),
};

export const DEFAULT_FACILITIES: ManagedFacility[] = FACILITIES_CONTENT.ar.items.map(
  (arItem, idx) => {
    const enItem = FACILITIES_CONTENT.en.items[idx] ?? arItem;
    return {
      id: arItem.id,
      enabled: true,
      image: arItem.image,
      ar: {
        categoryLabel: arItem.categoryLabel,
        title: arItem.title,
        description: arItem.description,
        imageAlt: arItem.imageAlt,
        specs: [...arItem.specs],
      },
      en: {
        categoryLabel: enItem.categoryLabel,
        title: enItem.title,
        description: enItem.description,
        imageAlt: enItem.imageAlt,
        specs: [...enItem.specs],
      },
    };
  }
);

export interface SiteConfigActionResult {
  ok: boolean;
  syncedToCloud: boolean;
  error?: string;
  code?: string;
}

export type FacilityImageIssue = 'data_url' | 'blob_url' | 'too_long' | 'invalid_url' | null;

export const LOCAL_FACILITY_DATA_IMAGE_ERROR = 'LOCAL_FACILITY_DATA_IMAGE';
export const FACILITY_IMAGE_URL_TOO_LONG_ERROR = 'FACILITY_IMAGE_URL_TOO_LONG';
export const INVALID_FACILITY_IMAGE_URL_ERROR = 'INVALID_FACILITY_IMAGE_URL';

const DEFAULT_FACILITY_IMAGE_URLS = new Set(
  DEFAULT_FACILITIES.map((item) => item.image.trim()).filter(Boolean)
);

const DEFAULT_FACILITY_IMAGE_BY_FILENAME = new Map<string, string>([
  ['bram_indoor_pool_1798218723797.jpg', DEFAULT_FACILITIES.find((f) => f.id === 'indoor-pool')?.image ?? ''],
  ['bram_restaurant_1798218709337.jpg', DEFAULT_FACILITIES.find((f) => f.id === 'restaurant')?.image ?? ''],
  ['bram_spa_massage_1798218710347.jpg', DEFAULT_FACILITIES.find((f) => f.id === 'spa-massage')?.image ?? ''],
  ['bram_mens_salon_1798218710154.jpg', DEFAULT_FACILITIES.find((f) => f.id === 'mens-salon')?.image ?? ''],
  ['bram_womens_salon_1798218710282.jpg', DEFAULT_FACILITIES.find((f) => f.id === 'womens-salon')?.image ?? ''],
  ['bram_kids_playroom_1798218709455.jpg', DEFAULT_FACILITIES.find((f) => f.id === 'kids-playroom')?.image ?? ''],
]);

/**
 * Resolves legacy Vite dev paths (e.g. `/src/assets/images/bram_restaurant_*.jpg`)
 * stored in Firestore to the actual bundled asset URL so production builds never 404.
 * Real cloud URLs (e.g. Cloudinary `https://...`) pass through untouched.
 */
export function resolveBundledFacilityImage(rawUrl: string): string {
  const url = rawUrl.trim();
  if (!url) return '';
  if (url.startsWith('/src/assets/images/')) {
    const filename = url.slice('/src/assets/images/'.length);
    const bundled = DEFAULT_FACILITY_IMAGE_BY_FILENAME.get(filename);
    if (bundled) return bundled;
  }
  return url;
}

export function getFacilityImageIssue(rawUrl: string): FacilityImageIssue {
  const url = rawUrl.trim();
  if (!url) return null;
  if (DEFAULT_FACILITY_IMAGE_URLS.has(url)) return null;
  if (/^data:/i.test(url)) return 'data_url';
  if (/^blob:/i.test(url)) return 'blob_url';
  if (url.length > 1000) return 'too_long';
  if (url.startsWith('/') && !url.startsWith('//')) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return null;
    return 'invalid_url';
  } catch {
    return 'invalid_url';
  }
}

export function getFacilityImageIssueMessage(
  issue: Exclude<FacilityImageIssue, null>,
  isAr: boolean
): string {
  if (issue === 'data_url') {
    return isAr
      ? 'توجد صورة محلية غير مرفوعة (data:image/). ارفع الصورة سحابياً قبل الحفظ.'
      : 'Un-uploaded local image (data:image/) detected. Upload it to cloud before saving.';
  }
  if (issue === 'blob_url') {
    return isAr
      ? 'توجد صورة مؤقتة غير مرفوعة (blob:). ارفع الصورة سحابياً قبل الحفظ.'
      : 'Temporary un-uploaded image (blob:) detected. Upload it to cloud before saving.';
  }
  if (issue === 'too_long') {
    return isAr
      ? 'رابط الصورة يتجاوز 1000 حرف ولا يمكن حفظه سحابياً. استبدله برفع الصورة مجدداً.'
      : 'Image URL exceeds 1000 characters. Replace it by uploading the photo again.';
  }
  return isAr
    ? 'رابط الصورة غير صالح أو تالف. ارفع صورة جديدة أو استعد الصورة الأصلية.'
    : 'Invalid or broken image URL. Upload a new photo or restore the original.';
}

function assertFacilitiesCloudSafe(list: ManagedFacility[]): void {
  for (const item of list) {
    const issue = getFacilityImageIssue(item.image);
    if (!issue) continue;
    if (issue === 'data_url' || issue === 'blob_url') {
      throw new Error(LOCAL_FACILITY_DATA_IMAGE_ERROR);
    }
    if (issue === 'too_long') {
      throw new Error(FACILITY_IMAGE_URL_TOO_LONG_ERROR);
    }
    throw new Error(INVALID_FACILITY_IMAGE_URL_ERROR);
  }
}

function issueToErrorCode(issue: Exclude<FacilityImageIssue, null>): string {
  if (issue === 'data_url' || issue === 'blob_url') return LOCAL_FACILITY_DATA_IMAGE_ERROR;
  if (issue === 'too_long') return FACILITY_IMAGE_URL_TOO_LONG_ERROR;
  return INVALID_FACILITY_IMAGE_URL_ERROR;
}

function findFirstFacilityImageError(
  list: ManagedFacility[]
): { code: string; error: string } | null {
  for (const item of list) {
    const issue = getFacilityImageIssue(item.image);
    if (!issue) continue;
    const label = item.ar.title.trim() || item.en.title.trim() || item.id;
    return {
      code: issueToErrorCode(issue),
      error: `«${label}»: ${getFacilityImageIssueMessage(issue, true)}`,
    };
  }
  return null;
}

export const STORAGE_KEY_OVERRIDES = 'bram_site_content_overrides_v1';
export const STORAGE_KEY_FACILITIES = 'bram_site_facilities_v1';
export const STORAGE_KEY_SAVED_AT = 'bram_site_content_saved_at_v1';

export type ContentOverridesMap = Record<string, string>;

export function cloneFacilities(list: ManagedFacility[]): ManagedFacility[] {
  return list.map((item) => ({
    id: item.id,
    enabled: item.enabled,
    image: item.image,
    ar: { ...item.ar, specs: [...item.ar.specs] },
    en: { ...item.en, specs: [...item.en.specs] },
  }));
}

export function areFacilitiesEqual(a: ManagedFacility[], b: ManagedFacility[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function getValueAtPath(obj: unknown, path: string): string {
  const parts = path.split('.');
  let current: unknown = obj;
  for (const part of parts) {
    if (current === null || current === undefined) return '';
    if (Array.isArray(current)) {
      const idx = Number(part);
      current = Number.isInteger(idx) ? current[idx] : undefined;
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[part];
    } else {
      return '';
    }
  }
  return typeof current === 'string' ? current : current !== undefined ? String(current) : '';
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function setValueAtPathMutable(obj: unknown, path: string, value: string): void {
  const parts = path.split('.');
  let current: unknown = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (current === null || current === undefined) return;
    if (Array.isArray(current)) {
      current = current[Number(part)];
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[part];
    } else {
      return;
    }
  }
  const last = parts[parts.length - 1];
  if (Array.isArray(current)) {
    const idx = Number(last);
    if (Number.isInteger(idx) && idx >= 0 && idx < current.length) {
      current[idx] = value;
    }
  } else if (current && typeof current === 'object') {
    (current as Record<string, unknown>)[last] = value;
  }
}

export function applyOverrides(
  defaults: SiteContentData,
  overrides: ContentOverridesMap
): SiteContentData {
  const entries = Object.entries(overrides);
  if (entries.length === 0) return defaults;
  const merged = cloneJson(defaults);
  for (const [path, val] of entries) {
    if (typeof val === 'string') {
      setValueAtPathMutable(merged, path, val);
    }
  }
  return merged;
}

function loadInitialOverrides(): ContentOverridesMap {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_OVERRIDES);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: ContentOverridesMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string') clean[k] = v;
    }
    return clean;
  } catch {
    return {};
  }
}

function normalizeFacilitiesList(parsed: unknown): ManagedFacility[] | null {
  if (!Array.isArray(parsed)) return null;
  return parsed
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .slice(0, 40)
    .map((item, idx) => {
      const ar = (item.ar ?? {}) as Record<string, unknown>;
      const en = (item.en ?? {}) as Record<string, unknown>;
      const arSpecs = Array.isArray(ar.specs)
        ? ar.specs.filter((s): s is string => typeof s === 'string')
        : [];
      const enSpecs = Array.isArray(en.specs)
        ? en.specs.filter((s): s is string => typeof s === 'string')
        : [];
      return {
        id: typeof item.id === 'string' && item.id.trim() ? item.id : `facility-${idx + 1}`,
        enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
        image: typeof item.image === 'string' ? resolveBundledFacilityImage(item.image) : '',
        ar: {
          categoryLabel: typeof ar.categoryLabel === 'string' ? ar.categoryLabel : '',
          title: typeof ar.title === 'string' ? ar.title : '',
          description: typeof ar.description === 'string' ? ar.description : '',
          imageAlt: typeof ar.imageAlt === 'string' ? ar.imageAlt : '',
          specs: arSpecs,
        },
        en: {
          categoryLabel: typeof en.categoryLabel === 'string' ? en.categoryLabel : '',
          title: typeof en.title === 'string' ? en.title : '',
          description: typeof en.description === 'string' ? en.description : '',
          imageAlt: typeof en.imageAlt === 'string' ? en.imageAlt : '',
          specs: enSpecs,
        },
      };
    });
}

function normalizeOverridesMap(raw: unknown): ContentOverridesMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const clean: ContentOverridesMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') clean[k] = v;
  }
  return clean;
}

function capOverridesMap(map: ContentOverridesMap): ContentOverridesMap {
  const entries = Object.entries(map);
  if (entries.length <= 500) return map;
  return Object.fromEntries(entries.slice(0, 500));
}

function loadInitialFacilities(): ManagedFacility[] {
  if (typeof window === 'undefined') return cloneFacilities(DEFAULT_FACILITIES);
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_FACILITIES);
    if (!raw) return cloneFacilities(DEFAULT_FACILITIES);
    const parsed = JSON.parse(raw) as unknown;
    return normalizeFacilitiesList(parsed) ?? cloneFacilities(DEFAULT_FACILITIES);
  } catch {
    return cloneFacilities(DEFAULT_FACILITIES);
  }
}

function loadInitialSavedAt(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY_SAVED_AT);
  } catch {
    return null;
  }
}

export interface SiteContentContextValue {
  content: SiteContentData;
  defaults: SiteContentData;
  overrides: ContentOverridesMap;
  facilities: ManagedFacility[];
  defaultFacilities: ManagedFacility[];
  modifiedCount: number;
  lastSavedAt: string | null;
  isCloudSynced: boolean;
  isSiteConfigCloudReady: boolean;
  hasCloudContent: boolean;
  hasCloudFacilities: boolean;
  contentSyncError: boolean;
  facilitiesSyncError: boolean;
  saveOverrides: (nextOverrides: ContentOverridesMap) => Promise<SiteConfigActionResult>;
  patchOverrides: (patch: Record<string, string | null>) => Promise<SiteConfigActionResult>;
  saveFacilities: (nextFacilities: ManagedFacility[]) => Promise<SiteConfigActionResult>;
  resetFacilities: () => Promise<SiteConfigActionResult>;
  saveAll: (
    nextOverrides: ContentOverridesMap,
    nextFacilities: ManagedFacility[]
  ) => Promise<SiteConfigActionResult>;
  resetAll: () => Promise<SiteConfigActionResult>;
  syncSiteConfigToCloud: () => Promise<void>;
  retrySiteConfigSync: () => void;
  exportJson: () => string;
  importJson: (jsonText: string) => { ok: boolean; count: number; error?: string };
}

function writeOverridesCache(nextOverrides: ContentOverridesMap, stamp: string | null): void {
  try {
    window.localStorage.setItem(STORAGE_KEY_OVERRIDES, JSON.stringify(nextOverrides));
    if (stamp) window.localStorage.setItem(STORAGE_KEY_SAVED_AT, stamp);
    else window.localStorage.removeItem(STORAGE_KEY_SAVED_AT);
  } catch {
    // Ignore storage quota errors gracefully
  }
}

function writeFacilitiesCache(nextFacilities: ManagedFacility[], stamp: string | null): void {
  try {
    if (areFacilitiesEqual(nextFacilities, DEFAULT_FACILITIES)) {
      window.localStorage.removeItem(STORAGE_KEY_FACILITIES);
    } else {
      window.localStorage.setItem(STORAGE_KEY_FACILITIES, JSON.stringify(nextFacilities));
    }
    if (stamp) window.localStorage.setItem(STORAGE_KEY_SAVED_AT, stamp);
    else window.localStorage.removeItem(STORAGE_KEY_SAVED_AT);
  } catch {
    // Ignore storage quota errors gracefully
  }
}

const SiteContentContext = createContext<SiteContentContextValue | null>(null);

export function SiteContentProvider({ children }: { children: ReactNode }) {
  const { isAdmin } = useFirebaseAuth();
  const [overrides, setOverrides] = useState<ContentOverridesMap>(() => loadInitialOverrides());
  const [facilities, setFacilities] = useState<ManagedFacility[]>(() => loadInitialFacilities());
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(() => loadInitialSavedAt());
  const [hasCloudContent, setHasCloudContent] = useState(false);
  const [hasCloudFacilities, setHasCloudFacilities] = useState(false);
  const [contentCloudReady, setContentCloudReady] = useState(false);
  const [facilitiesCloudReady, setFacilitiesCloudReady] = useState(false);
  const [contentSyncError, setContentSyncError] = useState(false);
  const [facilitiesSyncError, setFacilitiesSyncError] = useState(false);
  const [syncAttempt, setSyncAttempt] = useState(0);

  const overridesRef = useRef<ContentOverridesMap>(overrides);
  const facilitiesRef = useRef<ManagedFacility[]>(facilities);
  const lastSavedAtRef = useRef<string | null>(lastSavedAt);
  overridesRef.current = overrides;
  facilitiesRef.current = facilities;
  lastSavedAtRef.current = lastSavedAt;

  // Real-time public read subscriptions for site_config/content and site_config/facilities
  useEffect(() => {
    setContentSyncError(false);
    setFacilitiesSyncError(false);
    const unsubContent = onSnapshot(
      doc(db, 'site_config', 'content'),
      { includeMetadataChanges: true },
      (snap) => {
        if (snap.metadata.hasPendingWrites) return;
        setContentCloudReady(true);
        setContentSyncError(false);
        if (!snap.exists()) {
          setHasCloudContent(false);
          return;
        }
        setHasCloudContent(true);
        const data = snap.data();
        const nextOverrides = normalizeOverridesMap(data.overrides);
        const stamp = typeof data.savedAt === 'string' && data.savedAt ? data.savedAt : null;
        overridesRef.current = nextOverrides;
        setOverrides(nextOverrides);
        if (stamp) {
          lastSavedAtRef.current = stamp;
          setLastSavedAt(stamp);
        }
        try {
          window.localStorage.setItem(STORAGE_KEY_OVERRIDES, JSON.stringify(nextOverrides));
          if (stamp) window.localStorage.setItem(STORAGE_KEY_SAVED_AT, stamp);
        } catch {
          // Ignore storage quota errors
        }
      },
      (err) => {
        setContentCloudReady(true);
        setContentSyncError(true);
        try {
          handleFirestoreError(err, OperationType.GET, 'site_config/content');
        } catch {
          // Logged with FirestoreErrorInfo
        }
      }
    );

    const unsubFacilities = onSnapshot(
      doc(db, 'site_config', 'facilities'),
      { includeMetadataChanges: true },
      (snap) => {
        if (snap.metadata.hasPendingWrites) return;
        setFacilitiesCloudReady(true);
        setFacilitiesSyncError(false);
        if (!snap.exists()) {
          setHasCloudFacilities(false);
          return;
        }
        const normalized = normalizeFacilitiesList(snap.data().items);
        if (!normalized) {
          setHasCloudFacilities(false);
          return;
        }
        setHasCloudFacilities(true);
        facilitiesRef.current = normalized;
        setFacilities(normalized);
        try {
          if (areFacilitiesEqual(normalized, DEFAULT_FACILITIES)) {
            window.localStorage.removeItem(STORAGE_KEY_FACILITIES);
          } else {
            window.localStorage.setItem(STORAGE_KEY_FACILITIES, JSON.stringify(normalized));
          }
        } catch {
          // Ignore storage quota errors
        }
      },
      (err) => {
        setFacilitiesCloudReady(true);
        setFacilitiesSyncError(true);
        try {
          handleFirestoreError(err, OperationType.GET, 'site_config/facilities');
        } catch {
          // Logged with FirestoreErrorInfo
        }
      }
    );

    return () => {
      unsubContent();
      unsubFacilities();
    };
  }, [syncAttempt]);

  const retrySiteConfigSync = useCallback(() => {
    setContentCloudReady(false);
    setFacilitiesCloudReady(false);
    setContentSyncError(false);
    setFacilitiesSyncError(false);
    setSyncAttempt((prev) => prev + 1);
  }, []);

  const pushContentDoc = useCallback(
    async (
      nextOverrides: ContentOverridesMap,
      stamp: string,
      rethrow = false
    ): Promise<SiteConfigActionResult> => {
      if (!isAdmin) {
        const msg = 'تعذّر الحفظ في السحابة: يرجى التأكد من تسجيل الدخول بحساب المدير.';
        if (rethrow) throw new Error('ADMIN_REQUIRED');
        return { ok: false, syncedToCloud: false, code: 'ADMIN_REQUIRED', error: msg };
      }
      try {
        assertOnlineForWrite();
        await runWithWriteTimeout(
          setDoc(doc(db, 'site_config', 'content'), {
            overrides: capOverridesMap(nextOverrides),
            savedAt: stamp.slice(0, 64),
            updatedAt: serverTimestamp(),
          }),
          20_000
        );
        setHasCloudContent(true);
        setContentSyncError(false);
        return { ok: true, syncedToCloud: true };
      } catch (err) {
        if (err instanceof ReservationSyncError) {
          if (rethrow) throw err;
          return {
            ok: false,
            syncedToCloud: false,
            code: err.code.toUpperCase(),
            error:
              err.code === 'offline'
                ? 'لا يوجد اتصال بالإنترنت حالياً. لم يتم حفظ النصوص في السحابة.'
                : 'انتهت مهلة تأكيد حفظ النصوص من السحابة. تحقق من الاتصال وأعد المحاولة.',
          };
        }
        setContentSyncError(true);
        try {
          handleFirestoreError(err, OperationType.WRITE, 'site_config/content');
        } catch (wrapped) {
          if (rethrow) throw wrapped;
        }
        return {
          ok: false,
          syncedToCloud: false,
          code: 'CLOUD_WRITE_FAILED',
          error: 'فشل حفظ النصوص في السحابة. تحقّق من الاتصال بالإنترنت والصلاحيات ثم أعد المحاولة.',
        };
      }
    },
    [isAdmin]
  );

  const pushFacilitiesDoc = useCallback(
    async (
      nextFacilities: ManagedFacility[],
      rethrow = false
    ): Promise<SiteConfigActionResult> => {
      const validationError = findFirstFacilityImageError(nextFacilities);
      if (validationError) {
        if (rethrow) throw new Error(validationError.code);
        return {
          ok: false,
          syncedToCloud: false,
          code: validationError.code,
          error: validationError.error,
        };
      }
      if (!isAdmin) {
        const msg = 'تعذّر الحفظ في السحابة: يرجى التأكد من تسجيل الدخول بحساب المدير.';
        if (rethrow) throw new Error('ADMIN_REQUIRED');
        return { ok: false, syncedToCloud: false, code: 'ADMIN_REQUIRED', error: msg };
      }
      try {
        assertOnlineForWrite();
        await runWithWriteTimeout(
          setDoc(doc(db, 'site_config', 'facilities'), {
            items: stripUndefined(cloneFacilities(nextFacilities).slice(0, 40)),
            updatedAt: serverTimestamp(),
          }),
          20_000
        );
        setHasCloudFacilities(true);
        setFacilitiesSyncError(false);
        return { ok: true, syncedToCloud: true };
      } catch (err) {
        if (err instanceof ReservationSyncError) {
          if (rethrow) throw err;
          return {
            ok: false,
            syncedToCloud: false,
            code: err.code.toUpperCase(),
            error:
              err.code === 'offline'
                ? 'لا يوجد اتصال بالإنترنت حالياً. لم يتم حفظ المرافق في السحابة.'
                : 'انتهت مهلة تأكيد حفظ المرافق من السحابة. تحقق من الاتصال وأعد المحاولة.',
          };
        }
        setFacilitiesSyncError(true);
        try {
          handleFirestoreError(err, OperationType.WRITE, 'site_config/facilities');
        } catch (wrapped) {
          if (rethrow) throw wrapped;
        }
        return {
          ok: false,
          syncedToCloud: false,
          code: 'CLOUD_WRITE_FAILED',
          error:
            'فشل حفظ بيانات وصور المرافق في السحابة. تحقّق من الاتصال بالإنترنت والصلاحيات ثم أعد المحاولة.',
        };
      }
    },
    [isAdmin]
  );

  const content = useMemo(
    () => applyOverrides(DEFAULT_SITE_CONTENT, overrides),
    [overrides]
  );

  // Sync document title, meta description, OpenGraph, and Twitter tags live whenever changed
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const upsertMeta = (
      attr: 'name' | 'property',
      key: string,
      value: string
    ) => {
      let el = document.querySelector(`meta[${attr}="${key}"]`);
      if (!el) {
        el = document.createElement('meta');
        el.setAttribute(attr, key);
        document.head.appendChild(el);
      }
      el.setAttribute('content', value);
    };

    const nextTitle = content.shared.seoTitle.trim();
    if (nextTitle) {
      document.title = nextTitle;
      upsertMeta('property', 'og:title', nextTitle);
      upsertMeta('name', 'twitter:title', nextTitle);
    }
    const nextDesc = content.shared.seoDescription.trim();
    if (nextDesc) {
      upsertMeta('name', 'description', nextDesc);
      upsertMeta('property', 'og:description', nextDesc);
      upsertMeta('name', 'twitter:description', nextDesc);
    }
  }, [content.shared.seoTitle, content.shared.seoDescription]);

  const persistOverrides = useCallback(
    async (next: ContentOverridesMap): Promise<SiteConfigActionResult> => {
      const prevOverrides = overridesRef.current;
      const prevSavedAt = lastSavedAtRef.current;
      // Strip entries matching default value to keep storage minimal & accurate
      const pruned: ContentOverridesMap = {};
      for (const [path, val] of Object.entries(next)) {
        const defVal = getValueAtPath(DEFAULT_SITE_CONTENT, path);
        if (val !== defVal) {
          pruned[path] = val;
        }
      }
      const stamp = new Date().toISOString();
      overridesRef.current = pruned;
      lastSavedAtRef.current = stamp;
      setOverrides(pruned);
      setLastSavedAt(stamp);
      writeOverridesCache(pruned, stamp);
      const result = await pushContentDoc(pruned, stamp);
      if (!result.ok) {
        overridesRef.current = prevOverrides;
        lastSavedAtRef.current = prevSavedAt;
        setOverrides(prevOverrides);
        setLastSavedAt(prevSavedAt);
        writeOverridesCache(prevOverrides, prevSavedAt);
      }
      return result;
    },
    [pushContentDoc]
  );

  const patchOverrides = useCallback(
    async (patch: Record<string, string | null>): Promise<SiteConfigActionResult> => {
      const prevOverrides = overridesRef.current;
      const prevSavedAt = lastSavedAtRef.current;
      const merged: ContentOverridesMap = { ...prevOverrides };
      for (const [path, val] of Object.entries(patch)) {
        if (val === null) {
          delete merged[path];
        } else {
          const defVal = getValueAtPath(DEFAULT_SITE_CONTENT, path);
          if (val === defVal) delete merged[path];
          else merged[path] = val;
        }
      }
      const stamp = new Date().toISOString();
      const result = await pushContentDoc(merged, stamp);
      if (result.ok) {
        overridesRef.current = merged;
        lastSavedAtRef.current = stamp;
        setOverrides(merged);
        setLastSavedAt(stamp);
        writeOverridesCache(merged, stamp);
      }
      return result;
    },
    [pushContentDoc]
  );

  const saveFacilities = useCallback(
    async (nextFacilities: ManagedFacility[]): Promise<SiteConfigActionResult> => {
      const cleanFac = cloneFacilities(nextFacilities).slice(0, 40);
      const validationError = findFirstFacilityImageError(cleanFac);
      if (validationError) {
        return {
          ok: false,
          syncedToCloud: false,
          code: validationError.code,
          error: validationError.error,
        };
      }
      const stamp = new Date().toISOString();
      const result = await pushFacilitiesDoc(cleanFac);
      if (result.ok) {
        facilitiesRef.current = cleanFac;
        lastSavedAtRef.current = stamp;
        setFacilities(cleanFac);
        setLastSavedAt(stamp);
        writeFacilitiesCache(cleanFac, stamp);
      }
      return result;
    },
    [pushFacilitiesDoc]
  );

  const resetFacilities = useCallback(async (): Promise<SiteConfigActionResult> => {
    const cleanFac = cloneFacilities(DEFAULT_FACILITIES);
    const stamp = new Date().toISOString();
    const result = await pushFacilitiesDoc(cleanFac);
    if (result.ok) {
      facilitiesRef.current = cleanFac;
      lastSavedAtRef.current = stamp;
      setFacilities(cleanFac);
      setLastSavedAt(stamp);
      writeFacilitiesCache(cleanFac, stamp);
    }
    return result;
  }, [pushFacilitiesDoc]);

  const saveAll = useCallback(
    async (
      nextOverrides: ContentOverridesMap,
      nextFacilities: ManagedFacility[]
    ): Promise<SiteConfigActionResult> => {
      const cleanFac = cloneFacilities(nextFacilities).slice(0, 40);
      const validationError = findFirstFacilityImageError(cleanFac);
      if (validationError) {
        return {
          ok: false,
          syncedToCloud: false,
          code: validationError.code,
          error: validationError.error,
        };
      }
      const prevOverrides = overridesRef.current;
      const prevFacilities = facilitiesRef.current;
      const prevSavedAt = lastSavedAtRef.current;
      const pruned: ContentOverridesMap = {};
      for (const [path, val] of Object.entries(nextOverrides)) {
        const defVal = getValueAtPath(DEFAULT_SITE_CONTENT, path);
        if (val !== defVal) {
          pruned[path] = val;
        }
      }
      const stamp = new Date().toISOString();
      overridesRef.current = pruned;
      facilitiesRef.current = cleanFac;
      lastSavedAtRef.current = stamp;
      setOverrides(pruned);
      setFacilities(cleanFac);
      setLastSavedAt(stamp);
      writeOverridesCache(pruned, stamp);
      writeFacilitiesCache(cleanFac, stamp);
      const [contentRes, facRes] = await Promise.all([
        pushContentDoc(pruned, stamp),
        pushFacilitiesDoc(cleanFac),
      ]);
      if (!contentRes.ok || !facRes.ok) {
        overridesRef.current = prevOverrides;
        facilitiesRef.current = prevFacilities;
        lastSavedAtRef.current = prevSavedAt;
        setOverrides(prevOverrides);
        setFacilities(prevFacilities);
        setLastSavedAt(prevSavedAt);
        writeOverridesCache(prevOverrides, prevSavedAt);
        writeFacilitiesCache(prevFacilities, prevSavedAt);
        return !facRes.ok ? facRes : contentRes;
      }
      return { ok: true, syncedToCloud: true };
    },
    [pushContentDoc, pushFacilitiesDoc]
  );

  const resetAll = useCallback(async (): Promise<SiteConfigActionResult> => {
    const prevOverrides = overridesRef.current;
    const prevFacilities = facilitiesRef.current;
    const prevSavedAt = lastSavedAtRef.current;
    const cleanFac = cloneFacilities(DEFAULT_FACILITIES);
    const stamp = new Date().toISOString();
    overridesRef.current = {};
    facilitiesRef.current = cleanFac;
    lastSavedAtRef.current = stamp;
    setOverrides({});
    setFacilities(cleanFac);
    setLastSavedAt(stamp);
    try {
      window.localStorage.removeItem(STORAGE_KEY_OVERRIDES);
      window.localStorage.removeItem(STORAGE_KEY_FACILITIES);
      window.localStorage.setItem(STORAGE_KEY_SAVED_AT, stamp);
    } catch {
      // Ignore
    }
    const [contentRes, facRes] = await Promise.all([
      pushContentDoc({}, stamp),
      pushFacilitiesDoc(cleanFac),
    ]);
    if (!contentRes.ok || !facRes.ok) {
      overridesRef.current = prevOverrides;
      facilitiesRef.current = prevFacilities;
      lastSavedAtRef.current = prevSavedAt;
      setOverrides(prevOverrides);
      setFacilities(prevFacilities);
      setLastSavedAt(prevSavedAt);
      writeOverridesCache(prevOverrides, prevSavedAt);
      writeFacilitiesCache(prevFacilities, prevSavedAt);
      return !facRes.ok ? facRes : contentRes;
    }
    return { ok: true, syncedToCloud: true };
  }, [pushContentDoc, pushFacilitiesDoc]);

  const syncSiteConfigToCloud = useCallback(async () => {
    assertFacilitiesCloudSafe(facilitiesRef.current);
    const stamp = lastSavedAtRef.current || new Date().toISOString();
    await pushContentDoc(overridesRef.current, stamp, true);
    await pushFacilitiesDoc(facilitiesRef.current, true);
  }, [pushContentDoc, pushFacilitiesDoc]);

  const exportJson = useCallback(() => {
    return JSON.stringify(
      {
        app: 'bram-hotel-suites',
        version: 1,
        exportedAt: new Date().toISOString(),
        overrides,
        facilities,
      },
      null,
      2
    );
  }, [overrides, facilities]);

  const importJson = useCallback(
    (jsonText: string): { ok: boolean; count: number; error?: string } => {
      try {
        const parsed = JSON.parse(jsonText) as Record<string, unknown>;
        const rawMap =
          parsed && typeof parsed.overrides === 'object' && parsed.overrides && !Array.isArray(parsed.overrides)
            ? (parsed.overrides as Record<string, unknown>)
            : parsed;
        if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
          return { ok: false, count: 0, error: 'صيغة الملف غير صحيحة' };
        }
        const clean: ContentOverridesMap = {};
        for (const [k, v] of Object.entries(rawMap)) {
          if (typeof v === 'string') {
            clean[k] = v;
          }
        }
        void persistOverrides(clean);
        return { ok: true, count: Object.keys(clean).length };
      } catch {
        return { ok: false, count: 0, error: 'تعذّرت قراءة ملف JSON' };
      }
    },
    [persistOverrides]
  );

  const facilitiesChanged = useMemo(
    () => !areFacilitiesEqual(facilities, DEFAULT_FACILITIES),
    [facilities]
  );

  const value = useMemo<SiteContentContextValue>(
    () => ({
      content,
      defaults: DEFAULT_SITE_CONTENT,
      overrides,
      facilities,
      defaultFacilities: DEFAULT_FACILITIES,
      modifiedCount: Object.keys(overrides).length + (facilitiesChanged ? 1 : 0),
      lastSavedAt,
      isCloudSynced: hasCloudContent && hasCloudFacilities,
      isSiteConfigCloudReady: contentCloudReady && facilitiesCloudReady,
      hasCloudContent,
      hasCloudFacilities,
      contentSyncError,
      facilitiesSyncError,
      saveOverrides: persistOverrides,
      patchOverrides,
      saveFacilities,
      resetFacilities,
      saveAll,
      resetAll,
      syncSiteConfigToCloud,
      retrySiteConfigSync,
      exportJson,
      importJson,
    }),
    [
      content,
      overrides,
      facilities,
      facilitiesChanged,
      lastSavedAt,
      hasCloudContent,
      hasCloudFacilities,
      contentCloudReady,
      facilitiesCloudReady,
      contentSyncError,
      facilitiesSyncError,
      persistOverrides,
      patchOverrides,
      saveFacilities,
      resetFacilities,
      saveAll,
      resetAll,
      syncSiteConfigToCloud,
      retrySiteConfigSync,
      exportJson,
      importJson,
    ]
  );

  return <SiteContentContext.Provider value={value}>{children}</SiteContentContext.Provider>;
}

const FALLBACK_ACTION_RESULT: SiteConfigActionResult = {
  ok: false,
  syncedToCloud: false,
  code: 'PROVIDER_MISSING',
  error: 'تعذّر الاتصال بمخزن المحتوى السحابي.',
};

export function useSiteContent(): SiteContentContextValue {
  const ctx = useContext(SiteContentContext);
  if (!ctx) {
    return {
      content: DEFAULT_SITE_CONTENT,
      defaults: DEFAULT_SITE_CONTENT,
      overrides: {},
      facilities: DEFAULT_FACILITIES,
      defaultFacilities: DEFAULT_FACILITIES,
      modifiedCount: 0,
      lastSavedAt: null,
      isCloudSynced: false,
      isSiteConfigCloudReady: false,
      hasCloudContent: false,
      hasCloudFacilities: false,
      contentSyncError: false,
      facilitiesSyncError: false,
      saveOverrides: async () => FALLBACK_ACTION_RESULT,
      patchOverrides: async () => FALLBACK_ACTION_RESULT,
      saveFacilities: async () => FALLBACK_ACTION_RESULT,
      resetFacilities: async () => FALLBACK_ACTION_RESULT,
      saveAll: async () => FALLBACK_ACTION_RESULT,
      resetAll: async () => FALLBACK_ACTION_RESULT,
      syncSiteConfigToCloud: async () => {},
      retrySiteConfigSync: () => {},
      exportJson: () => '{}',
      importJson: () => ({ ok: false, count: 0 }),
    };
  }
  return ctx;
}
