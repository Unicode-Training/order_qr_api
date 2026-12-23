import supertest from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { Area } from '../src/modules/areas/area.model';
import { Category } from '../src/modules/menu/category.model';
import { MenuItem } from '../src/modules/menu/menuItem.model';
import { Order } from '../src/modules/orders/order.model';
import { nextOrderNumber, toBusinessDate } from '../src/modules/orders/order.service';
import { Payment } from '../src/modules/payments/payment.model';
import { ServiceRequest } from '../src/modules/serviceRequests/serviceRequest.model';
import { TableSession } from '../src/modules/sessions/tableSession.model';
import { RestaurantSettings } from '../src/modules/settings/settings.model';
import { getSettings, patchSettings } from '../src/modules/settings/settings.service';
import { Table } from '../src/modules/tables/table.model';
import { User } from '../src/modules/users/user.model';
import {
  DEMO_CATEGORY_IMAGES,
  DEMO_MENU_ITEM_IMAGES,
  wikimediaImageUrl,
} from '../src/scripts/demoImages';
import {
  DEFAULT_DEMO_PASSWORD,
  DEMO_CATEGORIES,
  DEMO_DETAIL_RATIOS,
  DEMO_MENU_ITEMS,
  DEMO_RESTAURANT_NAME,
  DEMO_STAFF,
  parseSeedDemoArgs,
  seedDemo,
  stableFraction,
  type SeedDetailsResult,
} from '../src/scripts/seed-demo';
import { createUser, loginAs } from './helpers/auth';
import { setupTestDb } from './helpers/db';

setupTestDb();

// 14:00 giờ VN — đủ muộn để hôm nay đã có phiên thanh toán xong.
const NOW = new Date('2026-11-18T07:00:00.000Z');

describe('parseSeedDemoArgs', () => {
  it('nhận --reset/--yes, từ chối tham số lạ', () => {
    expect(parseSeedDemoArgs([])).toEqual({ reset: false, yes: false, images: true });
    expect(parseSeedDemoArgs(['--reset', '--yes'])).toEqual({
      reset: true,
      yes: true,
      images: true,
    });
    expect(parseSeedDemoArgs(['--no-images'])).toMatchObject({ images: false });
    expect(() => parseSeedDemoArgs(['--force'])).toThrow(/--force/);
  });
});

describe('seedDemo', () => {
  it('tạo đủ dữ liệu mẫu nhất quán', async () => {
    const result = await seedDemo({ now: NOW });
    expect(result.settingsApplied).toBe(true);
    expect(result.created).toEqual({
      areas: 3,
      tables: 20,
      categories: 5,
      menuItems: DEMO_MENU_ITEMS.length,
      staff: DEMO_STAFF.length,
    });
    expect(result.history.generated).toBe(true);
    expect(result.history.payments).toBeGreaterThan(100);

    const settings = await getSettings();
    expect(settings).toMatchObject({ name: DEMO_RESTAURANT_NAME, currency: 'VND', vatPercent: 8 });
    expect(await Area.countDocuments()).toBe(3);
    expect(await Table.countDocuments()).toBe(20);
    expect(await Category.countDocuments()).toBe(5);
    expect(await MenuItem.countDocuments()).toBeGreaterThanOrEqual(20);
    for (const item of await MenuItem.find().lean()) {
      expect(Number.isInteger(item.price)).toBe(true);
    }

    // Mỗi phiên đóng có đúng 1 thanh toán, tổng khớp các đơn không huỷ
    const payments = await Payment.find().lean();
    const closed = await TableSession.countDocuments({ status: 'closed' });
    expect(payments).toHaveLength(closed);
    for (const payment of payments.slice(0, 20)) {
      const orders = await Order.find({ _id: { $in: payment.orderIds } }).lean();
      expect(orders.every((o) => o.status === 'served')).toBe(true);
      expect(orders.reduce((s, o) => s + o.subtotal, 0)).toBe(payment.subtotal);
      expect(payment.total).toBe(payment.subtotal + payment.serviceCharge + payment.vat);
      expect(payment.paidAt.getTime()).toBeLessThan(NOW.getTime());
    }

    // Bàn đang có khách ↔ phiên chưa đóng; tối đa 1 phiên mở / bàn
    const active = await TableSession.find({ isActive: true }).lean();
    expect(active).toHaveLength(result.history.activeSessions);
    for (const session of active) {
      const table = await Table.findById(session.tableId).lean();
      expect(table!.status).toBe(
        session.status === 'payment_requested' ? 'needs_payment' : 'occupied',
      );
    }
    expect(await Table.countDocuments({ status: 'reserved' })).toBe(1);
    expect(await ServiceRequest.countDocuments({ status: 'pending' })).toBeGreaterThan(0);

    // Số đơn duy nhất theo ngày, createdAt giữ nguyên lịch sử
    const days = await Order.distinct('businessDate');
    expect(days.length).toBeGreaterThanOrEqual(14);
    const oldest = await Order.findOne().sort({ createdAt: 1 }).lean();
    expect(oldest!.createdAt.getTime()).toBeLessThan(NOW.getTime() - 13 * 86_400_000);
  });

  it('idempotent: chạy lại không tạo trùng, không ghi đè cài đặt đã sửa', async () => {
    await seedDemo({ now: NOW });
    await patchSettings({ name: 'Quán của tôi' });
    const counts = async () => ({
      tables: await Table.countDocuments(),
      items: await MenuItem.countDocuments(),
      orders: await Order.countDocuments(),
      payments: await Payment.countDocuments(),
      users: await User.countDocuments(),
    });
    const before = await counts();

    const again = await seedDemo({ now: NOW });
    expect(again.settingsApplied).toBe(false);
    expect(again.created).toEqual({ areas: 0, tables: 0, categories: 0, menuItems: 0, staff: 0 });
    expect(again.history.generated).toBe(false);
    expect(await counts()).toEqual(before);
    expect((await getSettings()).name).toBe('Quán của tôi');
  });

  it('--reset: xoá và tạo lại, giữ tài khoản không phải demo', async () => {
    await createUser({ email: 'owner@example.com' });
    await seedDemo({ now: NOW });
    await Table.create({ code: 'EXTRA', name: 'Bàn phụ' });

    const result = await seedDemo({ now: NOW, reset: true });
    expect(result.created.tables).toBe(20);
    expect(result.history.generated).toBe(true);
    expect(await Table.exists({ code: 'EXTRA' })).toBeNull();
    expect(await User.exists({ email: 'owner@example.com' })).not.toBeNull();
    expect(await User.countDocuments()).toBe(DEMO_STAFF.length + 1);
  });

  it('dashboard có số liệu, nhân viên demo đăng nhập được, đơn mới không trùng số', async () => {
    await seedDemo({ now: NOW });
    const app = createApp();
    const { accessToken } = await loginAs(app, DEMO_STAFF[0].email, DEFAULT_DEMO_PASSWORD);
    const auth = `Bearer ${accessToken}`;
    const today = toBusinessDate(NOW);

    const summary = await supertest(app)
      .get(`/api/v1/admin/dashboard/summary?date=${today}`)
      .set('Authorization', auth);
    expect(summary.status).toBe(200);
    expect(summary.body.data.revenue.today).toBeGreaterThan(0);
    expect(summary.body.data.revenue.yesterday).toBeGreaterThan(0);
    expect(summary.body.data.tables).toMatchObject({ serving: 5, needsPayment: 1, total: 20 });
    expect(summary.body.data.serviceTime.averageMinutes).toBeGreaterThan(0);

    const top = await supertest(app)
      .get('/api/v1/admin/dashboard/top-items')
      .set('Authorization', auth);
    expect(top.status).toBe(200);
    expect(JSON.stringify(top.body.data).length).toBeGreaterThan(50);

    // Đơn mới hôm nay tiếp nối bộ đếm (không trùng unique businessDate+orderNumber)
    const todayCount = await Order.countDocuments({ businessDate: today });
    expect(await nextOrderNumber(today)).toBe(`ORD-${String(todayCount + 1).padStart(4, '0')}`);
  });

  it('gắn ảnh cho mọi tài nguyên có ảnh (không cấu hình Cloudinary → lưu URL nguồn)', async () => {
    const result = await seedDemo({ now: NOW });
    const expected = 2 + DEMO_CATEGORIES.length + DEMO_MENU_ITEMS.length;
    expect(result.images).toEqual({ mode: 'link', applied: expected, failed: 0 });

    const settings = await getSettings();
    expect(settings.logo).toEqual({ url: expect.stringMatching(/^https:\/\//), publicId: null });
    expect(settings.coverImage?.url).toMatch(/^https:\/\/upload\.wikimedia\.org\//);
    for (const category of await Category.find().lean()) {
      expect(category.image?.url).toBe(wikimediaImageUrl(DEMO_CATEGORY_IMAGES[category.slug]!));
    }
    for (const item of await MenuItem.find().lean()) {
      expect(item.image?.url).toBe(wikimediaImageUrl(DEMO_MENU_ITEM_IMAGES[item.slug]!));
      expect(item.image?.publicId).toBeNull();
    }

    // API khách thấy ảnh (không lộ publicId)
    const app = createApp();
    const menu = await supertest(app).get('/api/v1/public/menu');
    const firstItem = JSON.stringify(menu.body.data);
    expect(firstItem).toContain('upload.wikimedia.org');
    expect(firstItem).not.toContain('publicId');
    const restaurant = await supertest(app).get('/api/v1/public/restaurant');
    expect(restaurant.body.data.logo.url).toBe(settings.logo!.url);

    // Chạy lại: không gắn thêm
    expect((await seedDemo({ now: NOW })).images.applied).toBe(0);
  });

  it('mỗi món/danh mục demo đều có nguồn ảnh, URL Wikimedia đúng định dạng', () => {
    for (const def of DEMO_CATEGORIES) expect(DEMO_CATEGORY_IMAGES[def.slug]).toBeDefined();
    for (const def of DEMO_MENU_ITEMS) expect(DEMO_MENU_ITEM_IMAGES[def.slug]).toBeDefined();
    expect(wikimediaImageUrl({ file: 'Tiramisu dessert.jpg', license: 'x' })).toBe(
      'https://upload.wikimedia.org/wikipedia/commons/thumb/0/0d/Tiramisu_dessert.jpg/960px-Tiramisu_dessert.jpg',
    );
    expect(wikimediaImageUrl({ file: 'Gỏi cuốn.jpg', license: 'x', width: null })).toBe(
      'https://upload.wikimedia.org/wikipedia/commons/9/90/G%E1%BB%8Fi_cu%E1%BB%91n.jpg',
    );
  });

  it('không ghi đè ảnh đã có, bỏ qua nhà hàng không phải demo, ảnh lỗi để null rồi thử lại', async () => {
    await seedDemo({ now: NOW, images: 'skip' });
    const custom = { url: 'https://example.com/my-tiramisu.jpg', publicId: null };
    await MenuItem.updateOne({ slug: 'tiramisu' }, { $set: { image: custom } });
    await patchSettings({ name: 'Quán của tôi' });

    const result = await seedDemo({
      now: NOW,
      resolveImage: async (target) => {
        if (target.name === 'demo-pizza-margherita') throw new Error('mạng lỗi');
        return { url: `https://cdn.example/${target.folder}/${target.name}.jpg`, publicId: null };
      },
    });
    // không có logo/ảnh bìa (đã đổi tên), bỏ tiramisu (có ảnh), pizza lỗi
    expect(result.images).toEqual({
      mode: 'link',
      applied: DEMO_CATEGORIES.length + DEMO_MENU_ITEMS.length - 2,
      failed: 1,
    });
    expect((await MenuItem.findOne({ slug: 'tiramisu' }).lean())!.image).toEqual(custom);
    expect((await MenuItem.findOne({ slug: 'pizza-margherita' }).lean())!.image).toBeNull();
    expect((await getSettings()).logo).toBeNull();
    expect((await Category.findOne({ slug: 'khai-vi' }).lean())!.image?.url).toBe(
      'https://cdn.example/categories/demo-khai-vi.jpg',
    );

    const retry = await seedDemo({ now: NOW, images: 'link' });
    expect(retry.images).toEqual({ mode: 'link', applied: 1, failed: 0 });
  });

  it("images: 'skip' không gắn ảnh", async () => {
    const result = await seedDemo({ now: NOW, images: 'skip' });
    expect(result.images).toEqual({ mode: 'skipped', applied: 0, failed: 0 });
    expect(await MenuItem.countDocuments({ image: { $ne: null } })).toBe(0);
    expect((await getSettings()).logo).toBeNull();
  });
});

describe('seedDemo — bổ sung field còn null', () => {
  const sumFilled = (filled: SeedDetailsResult) =>
    Object.values(filled).reduce((sum: number, n: number) => sum + n, 0);

  it('mọi món/danh mục demo đều có mô tả; stableFraction cố định trong [0, 1)', () => {
    for (const def of DEMO_CATEGORIES) expect(def.description.length).toBeGreaterThan(5);
    for (const def of DEMO_MENU_ITEMS) {
      expect(def.description.length).toBeGreaterThan(20);
      expect(def.description.length).toBeLessThanOrEqual(1000);
    }
    const values = Array.from({ length: 2000 }, (_, i) => stableFraction(`id-${i}:note`));
    expect(stableFraction('abc')).toBe(stableFraction('abc'));
    expect(values.every((v) => v >= 0 && v < 1)).toBe(true);
    const share = values.filter((v) => v < 0.2).length / values.length;
    expect(share).toBeGreaterThan(0.15);
    expect(share).toBeLessThan(0.25);
  });

  it('seed mới: điền mô tả, ghi chú bàn đặt trước, một phần tên khách/ghi chú; giữ null nghiệp vụ', async () => {
    const result = await seedDemo({ now: NOW, images: 'skip' });

    for (const item of await MenuItem.find().lean()) {
      const def = DEMO_MENU_ITEMS.find((d) => d.slug === item.slug)!;
      expect(item.description).toBe(def.description);
      expect(item.originalPrice).toBe(def.originalPrice ?? null);
    }
    for (const category of await Category.find().lean()) {
      expect(category.description).toBeTruthy();
      expect(category.icon).toBeTruthy();
    }
    const reserved = await Table.findOne({ status: 'reserved' }).lean();
    expect(reserved!.reservationNote).toMatch(/^Khách đặt trước lúc 19:00 – \d+ người$/);
    expect(await Table.countDocuments({ reservationNote: { $ne: null } })).toBe(1);
    for (const table of await Table.find().lean()) {
      expect(table.qrToken).toBeTruthy();
      expect(table.createdAt).toBeInstanceOf(Date);
      expect(table.updatedAt).toBeInstanceOf(Date);
    }

    const sessions = await TableSession.find().lean();
    const named = sessions.filter((s) => s.customerName).length / sessions.length;
    expect(named).toBeGreaterThan(0.15);
    expect(named).toBeLessThan(0.6);
    expect(sessions.some((s) => s.note)).toBe(true);
    expect(sessions.some((s) => s.note === null)).toBe(true);
    // null nghiệp vụ giữ nguyên
    for (const s of sessions.filter((x) => x.isActive)) {
      expect(s).toMatchObject({ closedAt: null, closeReason: null, closedBy: null });
    }
    const orders = await Order.find().lean();
    expect(orders.some((o) => o.note)).toBe(true);
    const items = orders.flatMap((o) => o.items);
    expect(items.some((i) => i.note)).toBe(true);
    expect(items.filter((i) => i.itemStatus !== 'cancelled').every((i) => !i.cancelReason)).toBe(
      true,
    );
    const payments = await Payment.find().lean();
    expect(payments.some((p) => p.note)).toBe(true);
    expect(payments.every((p) => p.discountReason === null && p.voidedAt === null)).toBe(true);
    expect(await ServiceRequest.countDocuments({ note: null })).toBe(0);

    expect(result.filled).toEqual({
      settings: 0,
      categories: 0,
      menuItems: 0,
      tables: 1,
      sessions:
        sessions.filter((s) => s.customerName).length + sessions.filter((s) => s.note).length,
      orders: orders.filter((o) => o.note).length,
      orderItems: items.filter((i) => i.note).length,
      orderItemPrices: 0, // seed mới đã chụp giá gốc ngay khi sinh đơn
      payments: payments.filter((p) => p.note).length,
      // yêu cầu request_water đã có ghi chú ngay khi sinh lịch sử
      serviceRequests: (await ServiceRequest.countDocuments()) - 1,
    });
    // Ghi chú hợp lệ theo schema
    for (const doc of await Order.find().limit(30)) await doc.validate();
    for (const doc of await TableSession.find().limit(30)) await doc.validate();

    // Chạy lại: không điền thêm
    const again = await seedDemo({ now: NOW, images: 'skip' });
    expect(sumFilled(again.filled)).toBe(0);
  });

  it('DB cũ: chỉ điền field null, không ghi đè giá trị đã có, giữ updatedAt/số liệu lịch sử', async () => {
    await seedDemo({ now: NOW, images: 'skip' });
    // Giả lập dữ liệu seed cũ: các field mô tả/ghi chú còn null, bàn thiếu hẳn reservationNote.
    await MenuItem.updateMany({}, { $set: { description: null } });
    await MenuItem.updateOne({ slug: 'tiramisu' }, { $set: { description: 'Mô tả riêng' } });
    await MenuItem.create({
      name: 'Món riêng của quán',
      slug: 'mon-rieng',
      categoryId: (await Category.findOne().lean())!._id,
      price: 50000,
    });
    await Category.updateMany({}, { $set: { description: null } });
    await RestaurantSettings.updateOne({ key: 'default' }, { $set: { slogan: null, wifi: null } });
    await Table.collection.updateMany({}, { $unset: { reservationNote: '' } });
    await TableSession.collection.updateMany({}, { $set: { customerName: null, note: null } });
    await Order.collection.updateMany({}, { $set: { note: null, 'items.$[].note': null } });
    await Payment.collection.updateMany({}, { $set: { note: null } });
    await ServiceRequest.collection.updateMany({}, { $set: { note: null } });
    // Phiên chắc chắn được chọn điền tên khách nhưng đã có tên → giữ nguyên.
    const sessions = await TableSession.find().lean();
    const chosen = sessions.find(
      (s) =>
        stableFraction(`${s._id.toHexString()}:customerName`) < DEMO_DETAIL_RATIOS.customerName,
    )!;
    await TableSession.collection.updateOne(
      { _id: chosen._id },
      { $set: { customerName: 'Khách riêng' } },
    );

    const snapshot = async () => ({
      sessions: (await TableSession.find().sort({ _id: 1 }).lean()).map((s) => [
        s.status,
        s.updatedAt.getTime(),
      ]),
      orders: (await Order.find().sort({ _id: 1 }).lean()).map((o) => [
        o.status,
        o.subtotal,
        o.items.length,
        o.updatedAt.getTime(),
      ]),
      payments: (await Payment.find().sort({ _id: 1 }).lean()).map((p) => [
        p.total,
        p.amountReceived,
        p.updatedAt.getTime(),
      ]),
      requests: (await ServiceRequest.find().sort({ _id: 1 }).lean()).map((r) => [
        r.status,
        r.updatedAt.getTime(),
      ]),
      // Bàn không được điền gì → updatedAt giữ nguyên (upsert bàn demo không chạm bàn đã có).
      tables: (await Table.find().sort({ code: 1 }).lean()).map((t) => [
        t.status,
        t.status === 'reserved' ? null : t.updatedAt.getTime(),
      ]),
    });
    const before = await snapshot();

    const result = await seedDemo({ now: NOW, images: 'skip' });
    expect(result.history.generated).toBe(false);
    expect(result.filled).toMatchObject({
      settings: 2,
      categories: DEMO_CATEGORIES.length,
      menuItems: DEMO_MENU_ITEMS.length - 1,
      tables: 1,
      serviceRequests: await ServiceRequest.countDocuments(),
    });
    expect(result.filled.sessions).toBeGreaterThan(0);
    expect(result.filled.orders).toBeGreaterThan(0);
    expect(result.filled.orderItems).toBeGreaterThan(0);
    expect(result.filled.payments).toBeGreaterThan(0);
    expect(await snapshot()).toEqual(before);

    expect((await MenuItem.findOne({ slug: 'tiramisu' }).lean())!.description).toBe('Mô tả riêng');
    expect((await MenuItem.findOne({ slug: 'mon-rieng' }).lean())!.description).toBeNull();
    expect(await MenuItem.countDocuments({ description: null })).toBe(1);
    expect((await TableSession.findById(chosen._id).lean())!.customerName).toBe('Khách riêng');
    const settings = await getSettings();
    expect(settings.slogan).toBeTruthy();
    expect(settings.wifi).toMatchObject({ ssid: 'LeBistro_Guest' });

    // Nhà hàng đã đổi tên → không đụng cài đặt; chạy lại không điền thêm gì.
    await patchSettings({ name: 'Quán của tôi' });
    await RestaurantSettings.updateOne({ key: 'default' }, { $set: { slogan: null } });
    const again = await seedDemo({ now: NOW, images: 'skip' });
    expect(sumFilled(again.filled)).toBe(0);
    expect((await getSettings()).slogan).toBeNull();
  });

  it('giá gốc món trong đơn: seed mới chụp ngay; DB cũ chỉ điền món đang khuyến mãi, giữ tiền/updatedAt', async () => {
    await seedDemo({ now: NOW, images: 'skip' });
    const discountedSlugs = DEMO_MENU_ITEMS.filter((d) => d.originalPrice).map((d) => d.slug);
    expect(discountedSlugs.length).toBeGreaterThanOrEqual(3);
    const discounted = await MenuItem.find({ slug: { $in: discountedSlugs } }).lean();
    const originalById = new Map(discounted.map((m) => [m._id.toHexString(), m.originalPrice]));
    const allItems = async () =>
      (await Order.find().sort({ _id: 1 }).lean()).flatMap((o) => o.items);

    // Seed mới: món khuyến mãi có giá gốc, món khác null.
    const fresh = await allItems();
    expect(fresh.some((i) => originalById.has(i.menuItemId.toHexString()))).toBe(true);
    for (const item of fresh) {
      expect(item.originalPriceSnapshot).toBe(
        originalById.get(item.menuItemId.toHexString()) ?? null,
      );
    }

    // Giả lập DB cũ: đơn chưa có field; một món đặt lúc giá khác (không điền), một món đã có giá trị (giữ).
    await Order.collection.updateMany({}, { $unset: { 'items.$[].originalPriceSnapshot': '' } });
    const steak = discounted.find((m) => m.slug === 'bit-tet-than-bo-uc')!;
    const steakOrders = await Order.find({ 'items.menuItemId': steak._id }).sort({ _id: 1 }).lean();
    expect(steakOrders.length).toBeGreaterThanOrEqual(2);
    await Order.collection.updateOne(
      { _id: steakOrders[0]!._id },
      { $set: { 'items.$[s].priceSnapshot': 350000 } },
      { arrayFilters: [{ 's.menuItemId': steak._id }] },
    );
    await Order.collection.updateOne(
      { _id: steakOrders[1]!._id },
      { $set: { 'items.$[s].originalPriceSnapshot': 500000 } },
      { arrayFilters: [{ 's.menuItemId': steak._id }] },
    );
    const money = async () =>
      (await Order.find().sort({ _id: 1 }).lean()).map((o) => [
        o.subtotal,
        o.items.map((i) => [i.unitPrice, i.lineTotal]),
        o.updatedAt.getTime(),
      ]);
    const before = await money();

    const result = await seedDemo({ now: NOW, images: 'skip' });
    expect(result.filled.orderItemPrices).toBeGreaterThan(0);
    expect(await money()).toEqual(before);
    const orders = await Order.find().sort({ _id: 1 }).lean();
    for (const order of orders) {
      for (const item of order.items) {
        const id = item.menuItemId.toHexString();
        if (order._id.equals(steakOrders[0]!._id) && item.menuItemId.equals(steak._id)) {
          expect(item.originalPriceSnapshot).toBeUndefined();
        } else if (order._id.equals(steakOrders[1]!._id) && item.menuItemId.equals(steak._id)) {
          expect(item.originalPriceSnapshot).toBe(500000);
        } else if (originalById.has(id)) {
          expect(item.originalPriceSnapshot).toBe(originalById.get(id));
        } else {
          expect(item.originalPriceSnapshot).toBeUndefined();
        }
      }
    }

    const again = await seedDemo({ now: NOW, images: 'skip' });
    expect(again.filled.orderItemPrices).toBe(0);
  });
});
