# Bram Hotel & Suites — Firestore Security Specification

## Data Invariants
1. **Default Deny**: All paths not explicitly matched are denied read and write.
2. **Verified Admin Gate**: Only authenticated users with `email_verified == true` AND either email `animeboss7745@gmail.com` or an existing `/admins/{uid}` document can manage apartments, categories, offers, facilities, site content, period rules, or read/update/delete reservations.
3. **PII Isolation (Split Collection)**: Guest reservations (`/reservations/{ref}`) store name, phone, and national ID number and are strictly unreadable to guests or non-admin users. Zero-PII date blocks (`/availability/{ref}`) expose only apartment numbers, date range, and status for real-time calendar synchronization.
4. **Atomic Booking Creation**: A public guest creating `/reservations/{ref}` MUST atomically create `/availability/{ref}` in the same batch (`existsAfter`), MUST set `status == 'pending'`, `payment == 'awaiting'`, and `serverCreatedAt == request.time`.
5. **Strict Keys & Bounds**: Every document write validates required/allowed keys (`hasAll` + `hasOnly`), field types, string `.size()` limits, bounded list sizes, valid date patterns (`YYYY-MM-DD`), and `isValidId()` on path variables.

## Dirty Dozen Adversarial Payloads (Must Return `PERMISSION_DENIED`)
1. Unauthenticated `list` on `/reservations` (PII scraping attack).
2. Authenticated non-admin `get` on `/reservations/BRM-2026-4812`.
3. Unverified spoofed email token (`email == 'animeboss7745@gmail.com'`, `email_verified == false`) attempting `write` on `/apartments/apt-1`.
4. Guest creating `/reservations/BRM-2027-9999` with `status: 'confirmed'` or `payment: 'paid'`.
5. Guest creating `/reservations/BRM-2027-9999` without a paired `/availability/BRM-2027-9999` batch write.
6. Guest creating `/reservations/BRM-2027-9999` with a shadow field `isVipApproved: true`.
7. Guest creating `/reservations/BRM-2027-9999` with a forged `serverCreatedAt` client timestamp.
8. Guest injecting a 1.5KB junk ID into `/reservations/{badId}` or `/apartments/{badId}`.
9. Non-admin updating `/apartments/apt-1` to set `nightlyPrice: 1`.
10. Non-admin creating `/admins/{selfUid}` to self-escalate privileges.
11. Non-admin updating `/offers/offer-1` to raise `discountValue: 100`.
12. Guest creating `/availability/BRM-2027-8888` with a PII field `guestPhone: '0550000000'`.
