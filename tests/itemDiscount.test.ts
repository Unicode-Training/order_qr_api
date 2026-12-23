import supertest from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { Category } from '../src/modules/menu/category.model';
import { MenuItem } from '../src/modules/menu/menuItem.model';
import { Order } from '../src/modules/orders/order.model';
import { calculateBillTotals, lineDiscountOf } from '../src/modules/orders/pricing';
import { restaurantSettingsSchema } from '../src/modules/settings/settings.schema';
import { replaceSettings } from '../src/modules/settings/settings.service';
import { Table } from '../src/modules/tables/table.model';
import { createUser, loginAs } from './helpers/auth';
import { setupTestDb } from './helpers/db';

setupTestDb();

const VND = { currency: 'VND', vatPercent: 8, serviceChargePercent: 5 };

describe('lineDiscountOf / calculateBillTotals', () => {
  it('dòng có giá gốc: đơn giá gốc (cộng lựa chọn), % như thực đơn, tiền giảm × số lượng', () => {
    expect(
      lineDiscountOf({
        priceSnapshot: 80000,
        originalPriceSnapshot: 100000,
        unitPrice: 90000,
        quantity: 2,
      }),
    ).toEqual({ originalUnitPrice: 110000, discountPercent: 20, discountAmount: 40000 });
  });

  it('không có / giá gốc không lớn hơn giá bán / đơn cũ thiếu field → không giảm', () => {
    const none = { originalUnitPrice: 50000, discountPercent: null, discountAmount: 0 };
    const base = { priceSnapshot: 50000, unitPrice: 50000, quantity: 3 };
    expect(lineDiscountOf(base)).toEqual(none);
    expect(lineDiscountOf({ ...base, originalPriceSnapshot: null })).toEqual(none);
    expect(lineDiscountOf({ ...base, originalPriceSnapshot: 50000 })).toEqual(none);
  });

  it('tổng: originalSubtotal/itemDiscountAmount không đổi tiền; discountPercent của giảm giá tay', () => {
    const plain = calculateBillTotals(155000, VND);
    const withItems = calculateBillTotals(155000, VND, 0, 20000);
    expect(withItems.total).toBe(plain.total);
    expect(withItems).toMatchObject({
      originalSubtotal: 175000,
      itemDiscountAmount: 20000,
      discountAmount: 0,
      discountPercent: 0,
    });
    // 175.770 tổng trước giảm, giảm 17.577 → 10%
    expect(calculateBillTotals(155000, VND, 17577)).toMatchObject({
      totalBeforeDiscount: 175770,
      discountPercent: 10,
      total: 158193,
    });
    expect(calculateBillTotals(155000, VND, 5000).discountPercent).toBe(2.84);
  });
});

describe('API: discountPercent / discountAmount trong quote, đơn, bill, thanh toán', () => {
  let app: ReturnType<typeof createApp>;
  let auth: string;
  let qrToken: string;
  let steakId: string;
  let sauceId: string;
  let traId: string;

  const api = () => supertest(app);

  beforeEach(async () => {
    app = createApp();
    await replaceSettings(
      restaurantSettingsSchema.parse({
        name: 'Quán Test',
        openingHours: [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
          dayOfWeek,
          slots: [{ open: '00:00', close: '24:00' }],
        })),
        vatPercent: 8,
        serviceChargePercent: 5,
        ordering: { requireStaffConfirm: false },
        paymentMethods: ['cash'],
      }),
    );
    await createUser();
    auth = `Bearer ${(await loginAs(app)).accessToken}`;
    qrToken = (await Table.create({ code: 'B01', name: 'Bàn 01' })).qrToken;
    const category = await Category.create({ name: 'Món', slug: 'mon' });
    const steak = await MenuItem.create({
      name: 'Bít tết',
      slug: 'bit-tet',
      categoryId: category._id,
      price: 80000,
      originalPrice: 100000,
      optionGroups: [
        { name: 'Sốt', required: false, options: [{ name: 'Tiêu đen', priceDelta: 10000 }] },
      ],
    });
    steakId = steak._id.toString();
    sauceId = steak.optionGroups[0]!.options[0]!._id.toString();
    traId = (
      await MenuItem.create({
        name: 'Trà đá',
        slug: 'tra-da',
        categoryId: category._id,
        price: 5000,
      })
    )._id.toString();
  });

  const lines = () => [
    { menuItemId: steakId, quantity: 2, optionIds: [sauceId] },
    { menuItemId: traId, quantity: 3 },
  ];
  const steakLine = { originalUnitPrice: 110000, discountPercent: 20, discountAmount: 40000 };
  const traLine = { originalUnitPrice: 5000, discountPercent: null, discountAmount: 0 };
  // 2 × 90.000 + 3 × 5.000 = 195.000; giá gốc 2 × 110.000 + 15.000 = 235.000
  const itemTotals = { subtotal: 195000, originalSubtotal: 235000, itemDiscountAmount: 40000 };

  it('quote → đặt món → phiên hiện tại → bill → thanh toán có giảm giá', async () => {
    const opened = await api().post('/api/v1/public/sessions').send({ qrToken, guestCount: 2 });
    const token = opened.body.data.sessionToken as string;
    const sessionId = opened.body.data.session.id as string;
    const guest = (method: 'get' | 'post', url: string, body?: object) =>
      api()
        [method](`/api/v1/public${url}`)
        .set('X-Session-Token', token)
        .send(body ?? {});

    const quote = await guest('post', '/orders/quote', { items: lines() });
    expect(quote.status, JSON.stringify(quote.body)).toBe(200);
    expect(quote.body.data.items[0]).toMatchObject(steakLine);
    expect(quote.body.data.items[1]).toMatchObject(traLine);
    expect(quote.body.data).toMatchObject(itemTotals);

    const order = await guest('post', '/orders', { items: lines() });
    expect(order.status).toBe(201);
    expect(order.body.data.items[0]).toMatchObject(steakLine);
    expect(order.body.data.totals).toMatchObject(itemTotals);
    const stored = await Order.findById(order.body.data.id).lean();
    expect(stored!.items.map((i) => i.originalPriceSnapshot)).toEqual([100000, null]);

    // Đổi giá món sau khi đặt → đơn đã đặt vẫn giữ giá gốc lúc đặt.
    await MenuItem.updateOne({ _id: steakId }, { $set: { originalPrice: null } });

    const current = await guest('get', '/sessions/current');
    expect(current.body.data.bill).toMatchObject(itemTotals);

    const bill = await guest('get', '/sessions/current/bill');
    expect(bill.body.data.items[0]).toMatchObject(steakLine);
    expect(bill.body.data.items[1]).toMatchObject(traLine);
    expect(bill.body.data).toMatchObject({
      ...itemTotals,
      discountAmount: 0,
      discountPercent: 0,
    });
    const adminBill = await api()
      .get(`/api/v1/admin/sessions/${sessionId}/bill`)
      .set('Authorization', auth);
    expect(adminBill.body.data).toMatchObject(itemTotals);

    await Order.updateMany({}, { $set: { status: 'served', 'items.$[].itemStatus': 'served' } });
    const totalBeforeDiscount = bill.body.data.totalBeforeDiscount as number;
    const paid = await api()
      .post(`/api/v1/admin/sessions/${sessionId}/payments`)
      .set('Authorization', auth)
      .send({
        method: 'cash',
        amountReceived: 300000,
        discountAmount: 22113,
        discountReason: 'Khách quen',
      });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    expect(totalBeforeDiscount).toBe(221130);
    expect(paid.body.data.payment).toMatchObject({ discount: 22113, discountPercent: 10 });
    const listed = await api().get('/api/v1/admin/payments').set('Authorization', auth);
    expect(listed.body.data[0].discountPercent).toBe(10);
  });

  it('đơn cũ chưa có originalPriceSnapshot: không giảm, tiền không đổi; món huỷ không tính', async () => {
    const opened = await api().post('/api/v1/public/sessions').send({ qrToken });
    const token = opened.body.data.sessionToken as string;
    const order = await api()
      .post('/api/v1/public/orders')
      .set('X-Session-Token', token)
      .send({ items: lines() });
    // Giả lập đơn tạo trước khi có field.
    await Order.collection.updateMany({}, { $unset: { 'items.$[].originalPriceSnapshot': '' } });
    const bill = await api()
      .get('/api/v1/public/sessions/current/bill')
      .set('X-Session-Token', token);
    expect(bill.body.data.items[0]).toMatchObject({
      originalUnitPrice: 90000,
      discountPercent: null,
      discountAmount: 0,
    });
    expect(bill.body.data).toMatchObject({
      subtotal: 195000,
      originalSubtotal: 195000,
      itemDiscountAmount: 0,
    });

    // Có snapshot nhưng món đã huỷ → không tính vào tổng giảm.
    await Order.collection.updateOne(
      { _id: (await Order.findById(order.body.data.id).lean())!._id },
      {
        $set: {
          'items.0.originalPriceSnapshot': 100000,
          'items.0.itemStatus': 'cancelled',
          subtotal: 15000,
        },
      },
    );
    const current = await api()
      .get('/api/v1/public/sessions/current')
      .set('X-Session-Token', token);
    expect(current.body.data.bill).toMatchObject({
      subtotal: 15000,
      originalSubtotal: 15000,
      itemDiscountAmount: 0,
    });
  });
});
