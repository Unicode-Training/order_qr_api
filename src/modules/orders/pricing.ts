import type { PricingConfig } from '../settings/settings.service';

/** Tổng tiền theo cấu hình VAT/phí phục vụ — dùng chung cho quote, đơn hàng, phiên bàn (và thanh toán sau này). */
export interface PriceBreakdown {
  currency: string;
  /** Tổng tiền món (đã gồm chênh lệch giá của lựa chọn). */
  subtotal: number;
  serviceChargePercent: number;
  /** Phí phục vụ = subtotal × serviceChargePercent. */
  serviceCharge: number;
  vatPercent: number;
  /** VAT tính trên (subtotal + phí phục vụ). */
  vatAmount: number;
  total: number;
  /** Tổng tiền món theo giá gốc (trước khuyến mãi theo món) = subtotal + itemDiscountAmount. */
  originalSubtotal: number;
  /** Tổng tiền khách được giảm nhờ khuyến mãi theo món (giá gốc − giá bán). Đã nằm sẵn trong subtotal. */
  itemDiscountAmount: number;
}

/** Làm tròn tiền: VND (và các tiền tệ không có số lẻ) làm tròn tới đơn vị, còn lại tới 2 chữ số. */
export function roundMoney(amount: number, currency: string): number {
  const factor = ZERO_DECIMAL_CURRENCIES.has(currency) ? 1 : 100;
  return Math.round(amount * factor) / factor;
}

const ZERO_DECIMAL_CURRENCIES = new Set(['VND', 'JPY', 'KRW']);

/**
 * Hàm tính tiền dùng chung.
 * - Phí phục vụ = subtotal × serviceChargePercent%
 * - VAT = (subtotal + phí phục vụ) × vatPercent%
 * - Mỗi khoản được làm tròn riêng; total = subtotal + phí phục vụ + VAT.
 */
export function calculateTotals(
  subtotal: number,
  config: PricingConfig,
  itemDiscountAmount = 0,
): PriceBreakdown {
  const { currency, vatPercent, serviceChargePercent } = config;
  const roundedSubtotal = roundMoney(subtotal, currency);
  const itemDiscount = Math.max(0, roundMoney(itemDiscountAmount, currency));
  const serviceCharge = roundMoney((roundedSubtotal * serviceChargePercent) / 100, currency);
  const vatAmount = roundMoney(((roundedSubtotal + serviceCharge) * vatPercent) / 100, currency);
  return {
    currency,
    subtotal: roundedSubtotal,
    serviceChargePercent,
    serviceCharge,
    vatPercent,
    vatAmount,
    total: roundMoney(roundedSubtotal + serviceCharge + vatAmount, currency),
    originalSubtotal: roundMoney(roundedSubtotal + itemDiscount, currency),
    itemDiscountAmount: itemDiscount,
  };
}

/** Phần trăm a/b, làm tròn 2 chữ số; b ≤ 0 → 0. */
export function percentOf(part: number, whole: number): number {
  if (whole <= 0 || part <= 0) return 0;
  return Math.round((part / whole) * 10000) / 100;
}

export interface LineDiscount {
  /** Đơn giá theo giá gốc (giá gốc món + lựa chọn); không khuyến mãi → = unitPrice. */
  originalUnitPrice: number;
  /** % giảm của món (cùng cách tính với `discountPercent` ở thực đơn); không khuyến mãi → null. */
  discountPercent: number | null;
  /** Số tiền dòng này được giảm = (giá gốc − giá bán) × số lượng; không khuyến mãi → 0. */
  discountAmount: number;
}

/**
 * Khuyến mãi theo món của một dòng, từ giá gốc (`originalPriceSnapshot`) lưu lúc đặt món.
 * Đơn cũ chưa có snapshot (undefined/null) → coi như không khuyến mãi.
 */
export function lineDiscountOf(line: {
  priceSnapshot: number;
  originalPriceSnapshot?: number | null;
  unitPrice: number;
  quantity: number;
}): LineDiscount {
  const original = line.originalPriceSnapshot ?? null;
  if (original === null || original <= line.priceSnapshot) {
    return { originalUnitPrice: line.unitPrice, discountPercent: null, discountAmount: 0 };
  }
  const saving = original - line.priceSnapshot;
  return {
    originalUnitPrice: line.unitPrice + saving,
    discountPercent: Math.round((saving / original) * 100),
    discountAmount: saving * line.quantity,
  };
}

export interface BillTotals extends PriceBreakdown {
  /** Tổng trước giảm giá = subtotal + phí phục vụ + VAT. */
  totalBeforeDiscount: number;
  /** Số tiền giảm (đã làm tròn), trừ vào tổng sau thuế/phí. */
  discountAmount: number;
  /** % giảm giá trên totalBeforeDiscount (làm tròn 2 chữ số); không giảm → 0. */
  discountPercent: number;
  /** Tổng phải trả = totalBeforeDiscount − discountAmount (không âm). */
  total: number;
}

/**
 * Tổng hoá đơn khi thanh toán: tính như `calculateTotals`, sau đó trừ giảm giá (số tiền cố định,
 * áp lên tổng sau VAT/phí — giảm giá không làm thay đổi VAT/phí phục vụ đã tính).
 */
export function calculateBillTotals(
  subtotal: number,
  config: PricingConfig,
  discountAmount = 0,
  itemDiscountAmount = 0,
): BillTotals {
  const base = calculateTotals(subtotal, config, itemDiscountAmount);
  const discount = Math.min(base.total, Math.max(0, roundMoney(discountAmount, config.currency)));
  return {
    ...base,
    totalBeforeDiscount: base.total,
    discountAmount: discount,
    discountPercent: percentOf(discount, base.total),
    total: roundMoney(base.total - discount, config.currency),
  };
}
