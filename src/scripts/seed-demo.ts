/**
 * Seed dữ liệu demo "Le Bistro & Grill": cài đặt nhà hàng, khu vực, ~20 bàn, danh mục, ~20 món (VND),
 * vài tài khoản nhân viên, các phiên/đơn/thanh toán lịch sử 14 ngày (để dashboard có số liệu) và
 * vài bàn đang phục vụ ở thời điểm chạy. Gắn ảnh cho mọi tài nguyên có ảnh: logo + ảnh bìa nhà hàng,
 * ảnh danh mục, ảnh món (xem `demoImages.ts`).
 *
 * Bổ sung field còn `null` cho dữ liệu đã có (xem `seedDetails`): mô tả/biểu tượng danh mục, mô tả +
 * thời gian chế biến món, thông tin nhà hàng demo, ghi chú bàn đặt trước, và — cho một phần bản ghi như
 * dữ liệu thật — tên khách/ghi chú phiên, ghi chú đơn/món, ghi chú thanh toán, ghi chú yêu cầu phục vụ.
 * Chỉ ghi khi field đang `null` → không ghi đè giá trị đã có; field `null` mang nghĩa nghiệp vụ
 * (closedAt của phiên đang mở, voidedAt, originalPrice khi không giảm giá…) được giữ nguyên.
 *
 *   npm run seed:demo              # idempotent: chỉ thêm phần còn thiếu, không ghi đè dữ liệu đã có
 *   npm run seed:demo -- --reset   # xoá dữ liệu nghiệp vụ (giữ tài khoản không phải demo) rồi seed lại
 *   npm run seed:demo -- --no-images  # không gắn ảnh (vd. máy không có mạng)
 *
 * Không chạy --reset trên production trừ khi thêm `--yes`.
 */
import { Types, type Model as MongooseModel } from 'mongoose';
import { z } from 'zod';
import { connectDatabase, disconnectDatabase } from '../config/database';
import { passwordSchema } from '../modules/auth/auth.schema';
import { RefreshToken } from '../modules/auth/refreshToken.model';
import { Area } from '../modules/areas/area.model';
import { Category } from '../modules/menu/category.model';
import type { IImage } from '../modules/menu/image.model';
import { MenuItem, type IMenuItem, type MenuItemTag } from '../modules/menu/menuItem.model';
import {
  Order,
  OrderCounter,
  type IOrderItem,
  type IStatusHistoryEntry,
  type OrderStatus,
} from '../modules/orders/order.model';
import { toBusinessDate } from '../modules/orders/order.service';
import { calculateBillTotals } from '../modules/orders/pricing';
import { Payment } from '../modules/payments/payment.model';
import {
  ServiceRequest,
  type ServiceRequestType,
} from '../modules/serviceRequests/serviceRequest.model';
import { TableSession } from '../modules/sessions/tableSession.model';
import { RestaurantSettings, SETTINGS_SINGLETON_KEY } from '../modules/settings/settings.model';
import {
  DEFAULT_RESTAURANT_NAME,
  restaurantSettingsSchema,
  type PaymentMethod,
  type RestaurantSettingsData,
} from '../modules/settings/settings.schema';
import { getSettings, replaceSettings } from '../modules/settings/settings.service';
import { Table, type TableStatus } from '../modules/tables/table.model';
import {
  isCloudinaryConfigured,
  uploadImage,
  type UploadFolder,
} from '../modules/uploads/cloudinary.service';
import { detectImageType, MAX_UPLOAD_BYTES } from '../modules/uploads/upload.middleware';
import { User } from '../modules/users/user.model';
import { logger } from '../utils/logger';
import { hashPassword } from '../utils/password';
import { zonedTimeToUtc } from '../utils/zonedDate';
import {
  DEMO_CATEGORY_IMAGES,
  DEMO_MENU_ITEM_IMAGES,
  DEMO_RESTAURANT_IMAGES,
  wikimediaImageUrl,
  type DemoImageSource,
} from './demoImages';

export const DEMO_RESTAURANT_NAME = 'Le Bistro & Grill';
export const DEFAULT_DEMO_PASSWORD = 'Demo@123456';
const HISTORY_DAYS = 14;
const MINUTE = 60_000;

// ------------------------------------------------------------------ Dữ liệu mẫu

const DEMO_SETTINGS = {
  name: DEMO_RESTAURANT_NAME,
  slogan: 'Ẩm thực Âu – hương vị Việt',
  description:
    'Bistro phong cách Pháp với bít tết, hải sản nướng và mì Ý thủ công. Gọi món trực tiếp tại bàn bằng mã QR.',
  address: '45 Nguyễn Huệ, Phường Bến Nghé, Quận 1, TP. Hồ Chí Minh',
  phone: '028 3822 4567',
  email: 'hello@lebistro.example',
  wifi: { ssid: 'LeBistro_Guest', password: 'bistro2024' },
  openingHours: [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
    dayOfWeek,
    slots: [{ open: '10:00', close: dayOfWeek === 5 || dayOfWeek === 6 ? '23:30' : '22:30' }],
  })),
  currency: 'VND',
  vatPercent: 8,
  serviceChargePercent: 5,
  ordering: {
    enabled: true,
    requireStaffConfirm: true,
    allowOrderOutsideOpeningHours: false,
    maxItemQuantityPerOrder: 20,
  },
  paymentMethods: ['cash', 'bank_transfer', 'card'],
  bankTransferInfo: {
    bankName: 'Vietcombank',
    accountNumber: '0071001234567',
    accountName: 'CONG TY TNHH LE BISTRO',
  },
};

export const DEMO_AREAS = [
  { name: 'Tầng 1 - Sảnh chính', sortOrder: 1, prefix: 'A', count: 8, capacities: [2, 4] },
  { name: 'Tầng 2 - Phòng VIP', sortOrder: 2, prefix: 'V', count: 6, capacities: [6, 8] },
  { name: 'Sân vườn', sortOrder: 3, prefix: 'S', count: 6, capacities: [4] },
] as const;

export const DEMO_CATEGORIES = [
  { slug: 'khai-vi', name: 'Khai vị', icon: '🥗', description: 'Món nhẹ mở đầu bữa ăn' },
  {
    slug: 'bit-tet-nuong',
    name: 'Bít tết & Nướng',
    icon: '🥩',
    description: 'Thịt nướng than hoa',
  },
  { slug: 'mon-chinh', name: 'Món chính', icon: '🍝', description: 'Mì Ý, pizza, hải sản' },
  {
    slug: 'trang-mieng',
    name: 'Tráng miệng',
    icon: '🍰',
    description: 'Bánh ngọt và kem kết thúc bữa ăn',
  },
  { slug: 'do-uong', name: 'Đồ uống', icon: '🍹', description: 'Nước ép, trà, cà phê, rượu vang' },
] as const;

type CategorySlug = (typeof DEMO_CATEGORIES)[number]['slug'];

interface DemoMenuItem {
  slug: string;
  name: string;
  category: CategorySlug;
  price: number;
  originalPrice?: number;
  description: string;
  tags?: MenuItemTag[];
  isAvailable?: boolean;
  prep?: number;
  optionGroups?: {
    name: string;
    required: boolean;
    maxSelect: number;
    options: { name: string; priceDelta: number }[];
  }[];
  /** Trọng số khi sinh đơn lịch sử (món bán chạy hơn). */
  weight: number;
}

const DONENESS = {
  name: 'Mức chín',
  required: true,
  maxSelect: 1,
  options: [
    { name: 'Tái (Rare)', priceDelta: 0 },
    { name: 'Vừa (Medium)', priceDelta: 0 },
    { name: 'Chín kỹ (Well done)', priceDelta: 0 },
  ],
};
const SAUCE = {
  name: 'Sốt',
  required: false,
  maxSelect: 2,
  options: [
    { name: 'Sốt tiêu đen', priceDelta: 0 },
    { name: 'Sốt nấm', priceDelta: 15000 },
    { name: 'Bơ tỏi', priceDelta: 10000 },
  ],
};

export const DEMO_MENU_ITEMS: DemoMenuItem[] = [
  // Khai vị
  {
    slug: 'sup-bi-do-kem-tuoi',
    name: 'Súp bí đỏ kem tươi',
    description:
      'Bí đỏ hầm mềm xay mịn cùng kem tươi và bơ, rắc hạt bí rang, dùng kèm bánh mì nướng giòn.',
    category: 'khai-vi',
    price: 65000,
    tags: ['vegetarian'],
    prep: 8,
    weight: 5,
  },
  {
    slug: 'salad-caesar-ga-nuong',
    name: 'Salad Caesar gà nướng',
    description:
      'Xà lách romaine trộn sốt Caesar, phô mai Parmesan, bánh mì nướng giòn và ức gà nướng thảo mộc.',
    category: 'khai-vi',
    price: 95000,
    tags: ['bestseller'],
    prep: 10,
    weight: 7,
  },
  {
    slug: 'banh-mi-bo-toi',
    name: 'Bánh mì bơ tỏi',
    description:
      'Bánh mì baguette nướng giòn phết bơ tỏi và rau mùi tây, hợp ăn kèm súp hoặc mì Ý.',
    category: 'khai-vi',
    price: 45000,
    tags: ['vegetarian'],
    prep: 6,
    weight: 6,
  },
  {
    slug: 'goi-cuon-tom-thit',
    name: 'Gỏi cuốn tôm thịt',
    description:
      'Bánh tráng cuốn tôm, thịt heo luộc, bún và rau sống, chấm tương đậu phộng béo bùi.',
    category: 'khai-vi',
    price: 69000,
    prep: 8,
    weight: 4,
  },
  // Bít tết & Nướng
  {
    slug: 'bit-tet-than-bo-uc',
    name: 'Bít tết thăn bò Úc 200g',
    category: 'bit-tet-nuong',
    price: 389000,
    originalPrice: 429000,
    description: 'Thăn ngoại bò Úc ăn ngũ cốc, kèm khoai tây nghiền và rau củ nướng.',
    tags: ['bestseller', 'chef_recommend'],
    prep: 20,
    optionGroups: [DONENESS, SAUCE],
    weight: 9,
  },
  {
    slug: 'suon-cuu-nuong-thao-moc',
    name: 'Sườn cừu nướng thảo mộc',
    description:
      'Sườn cừu Úc ướp hương thảo, tỏi và mù tạt Dijon, nướng than hoa, kèm khoai tây đút lò và sốt bạc hà.',
    category: 'bit-tet-nuong',
    price: 459000,
    tags: ['chef_recommend'],
    prep: 25,
    optionGroups: [DONENESS],
    isAvailable: false,
    weight: 3,
  },
  {
    slug: 'ba-chi-heo-nuong-mat-ong',
    name: 'Ba chỉ heo nướng mật ong',
    description:
      'Ba chỉ heo ướp mật ong, tỏi và tiêu đen, nướng than hoa cháy cạnh, kèm salad rau mầm và sốt BBQ nhà làm.',
    category: 'bit-tet-nuong',
    price: 189000,
    prep: 18,
    weight: 6,
  },
  {
    slug: 'ga-nuong-la-chanh',
    name: 'Gà nướng lá chanh',
    description:
      'Đùi gà ướp sả, ớt và lá chanh, nướng than hoa da giòn, chấm muối ớt xanh cay nồng.',
    category: 'bit-tet-nuong',
    price: 169000,
    tags: ['spicy'],
    prep: 20,
    weight: 5,
  },
  // Món chính
  {
    slug: 'ca-hoi-ap-chao-sot-chanh-day',
    name: 'Cá hồi áp chảo sốt chanh dây',
    description:
      'Phi lê cá hồi Na Uy áp chảo da giòn, rưới sốt chanh dây chua ngọt, kèm măng tây và khoai tây bi.',
    category: 'mon-chinh',
    price: 289000,
    tags: ['chef_recommend'],
    prep: 18,
    weight: 6,
  },
  {
    slug: 'mi-y-sot-bo-bam',
    name: 'Mì Ý sốt bò bằm',
    description:
      'Mì spaghetti sốt bò bằm Bolognese hầm cùng cà chua và rau thơm, rắc phô mai Parmesan.',
    category: 'mon-chinh',
    price: 149000,
    tags: ['bestseller'],
    prep: 12,
    weight: 9,
  },
  {
    slug: 'mi-y-hai-san-sot-kem',
    name: 'Mì Ý hải sản sốt kem',
    description:
      'Mì fettuccine sốt kem với tôm, mực, nghêu và nấm, thoảng hương tỏi và rượu vang trắng.',
    category: 'mon-chinh',
    price: 179000,
    prep: 14,
    weight: 6,
  },
  {
    slug: 'pizza-margherita',
    name: 'Pizza Margherita',
    description:
      'Đế bánh mỏng nướng lò, sốt cà chua, phô mai mozzarella tươi và lá húng quế. Có cỡ 20 cm và 30 cm.',
    category: 'mon-chinh',
    price: 159000,
    originalPrice: 189000,
    tags: ['vegetarian', 'new'],
    prep: 15,
    optionGroups: [
      {
        name: 'Kích cỡ',
        required: true,
        maxSelect: 1,
        options: [
          { name: '20 cm', priceDelta: 0 },
          { name: '30 cm', priceDelta: 60000 },
        ],
      },
    ],
    weight: 7,
  },
  {
    slug: 'com-chien-hai-san',
    name: 'Cơm chiên hải sản',
    description:
      'Cơm chiên lửa lớn với tôm, mực, trứng và rau củ, nêm sốt ớt cay nhẹ, ăn kèm dưa leo.',
    category: 'mon-chinh',
    price: 129000,
    tags: ['spicy'],
    prep: 12,
    weight: 5,
  },
  // Tráng miệng
  {
    slug: 'tiramisu',
    name: 'Tiramisu',
    description:
      'Bánh quy thấm cà phê espresso xen lớp kem mascarpone mềm mịn, phủ bột cacao — công thức Ý truyền thống.',
    category: 'trang-mieng',
    price: 79000,
    tags: ['bestseller'],
    prep: 3,
    weight: 6,
  },
  {
    slug: 'banh-flan-caramel',
    name: 'Bánh flan caramel',
    description: 'Bánh flan trứng sữa hấp mềm mịn, phủ lớp caramel đắng nhẹ, dùng lạnh.',
    category: 'trang-mieng',
    price: 39000,
    prep: 3,
    weight: 4,
  },
  {
    slug: 'kem-vani-dau-tay',
    name: 'Kem vani dâu tây',
    description: 'Kem vani dùng kèm dâu tây tươi Đà Lạt và sốt dâu nhà làm, chua ngọt mát lạnh.',
    category: 'trang-mieng',
    price: 55000,
    tags: ['new'],
    prep: 3,
    weight: 3,
  },
  // Đồ uống
  {
    slug: 'nuoc-cam-ep',
    name: 'Nước cam ép',
    description: 'Cam tươi ép nguyên chất khi gọi món, không thêm đường, giàu vitamin C.',
    category: 'do-uong',
    price: 49000,
    prep: 4,
    weight: 7,
  },
  {
    slug: 'tra-dao-cam-sa',
    name: 'Trà đào cam sả',
    description: 'Trà đen ủ lạnh với đào ngâm, cam tươi và sả, thanh mát, thơm dịu.',
    category: 'do-uong',
    price: 45000,
    originalPrice: 55000,
    tags: ['bestseller'],
    prep: 4,
    weight: 8,
  },
  {
    slug: 'ca-phe-sua-da',
    name: 'Cà phê sữa đá',
    description: 'Cà phê phin Robusta pha đậm, hoà sữa đặc và đá — đúng vị cà phê Sài Gòn.',
    category: 'do-uong',
    price: 39000,
    prep: 3,
    weight: 6,
  },
  {
    slug: 'ruou-vang-do-ly',
    name: 'Rượu vang đỏ (ly)',
    description:
      'Ly vang đỏ 150 ml dòng Cabernet Sauvignon, hương trái cây chín, hợp với bít tết và thịt nướng.',
    category: 'do-uong',
    price: 129000,
    prep: 2,
    weight: 4,
  },
  {
    slug: 'bia-heineken',
    name: 'Bia Heineken',
    description: 'Bia Heineken chai 330 ml, phục vụ lạnh, kèm đá theo yêu cầu.',
    category: 'do-uong',
    price: 35000,
    prep: 1,
    weight: 7,
  },
  {
    slug: 'nuoc-suoi',
    name: 'Nước suối',
    description: 'Nước khoáng đóng chai 500 ml, phục vụ lạnh.',
    category: 'do-uong',
    price: 20000,
    prep: 1,
    weight: 5,
  },
];

/** Tài khoản nhân viên mẫu — hệ thống không phân quyền theo vai trò, ai đăng nhập cũng toàn quyền. */
export const DEMO_STAFF = [
  { fullName: 'Nguyễn Minh Anh', email: 'minhanh@lebistro.example' },
  { fullName: 'Trần Quốc Bảo', email: 'quocbao@lebistro.example' },
  { fullName: 'Lê Thu Hà', email: 'thuha@lebistro.example' },
  { fullName: 'Phạm Đức Long', email: 'duclong@lebistro.example' },
] as const;

/**
 * Tỉ lệ bản ghi lịch sử được điền field tuỳ chọn (dữ liệu thật cũng chỉ một phần có tên khách/ghi
 * chú). Bản ghi được chọn cố định theo `_id` (xem `stableFraction`) → chạy lại không chọn thêm.
 */
export const DEMO_DETAIL_RATIOS = {
  customerName: 0.35,
  sessionNote: 0.2,
  orderNote: 0.2,
  itemNote: 0.15,
  paymentNote: 0.15,
} as const;

const DEMO_CUSTOMER_NAMES = [
  'Anh Tuấn',
  'Chị Hương',
  'Anh Khoa',
  'Chị Mai',
  'Gia đình anh Phúc',
  'Chị Ngọc Anh',
  'Anh Dũng',
  'Nhóm bạn chị Thảo',
  'Anh Hoàng',
  'Chị Linh',
  'Anh Quân',
  'Đoàn khách công ty',
];

const DEMO_SESSION_NOTES = [
  'Khách đặt bàn trước qua điện thoại',
  'Tổ chức sinh nhật – chuẩn bị bánh và nến',
  'Có trẻ nhỏ, cần ghế em bé',
  'Khách quen, ưu tiên phục vụ nhanh',
  'Khách dị ứng đậu phộng',
  'Tiếp khách công ty, cần xuất hoá đơn VAT',
  'Khách muốn ngồi khu yên tĩnh',
];

const DEMO_ORDER_NOTES = [
  'Lên món khai vị trước',
  'Mang đồ uống ra trước',
  'Lên món cùng lúc giúp mình',
  'Ít cay giúp mình',
  'Cho thêm chén nhỏ',
  'Không bỏ ngò',
];

/** Ghi chú từng món trong đơn: theo danh mục, riêng vài món có ghi chú riêng. */
const DEMO_ITEM_NOTES_BY_CATEGORY: Record<CategorySlug, string[]> = {
  'khai-vi': ['Để riêng nước sốt', 'Không hành', 'Lên trước món chính'],
  'bit-tet-nuong': ['Sốt để riêng', 'Cắt sẵn giúp mình', 'Ít muối'],
  'mon-chinh': ['Không hành', 'Ít dầu mỡ', 'Làm nhanh giúp mình'],
  'trang-mieng': ['Mang ra sau món chính', 'Thêm 1 muỗng'],
  'do-uong': ['Ít đá', 'Không đá', 'Mang ra trước'],
};
const DEMO_ITEM_NOTES: Record<string, string[]> = {
  'ga-nuong-la-chanh': ['Ít cay', 'Sốt để riêng'],
  'com-chien-hai-san': ['Ít cay', 'Không hành'],
  'pizza-margherita': ['Cắt 8 miếng', 'Thêm lá húng quế'],
  'tra-dao-cam-sa': ['Ít đường', 'Ít đá'],
  'ca-phe-sua-da': ['Ít ngọt', 'Đá để riêng'],
  'ruou-vang-do-ly': ['Mang ra cùng món chính'],
  'bia-heineken': ['Không đá', 'Ướp lạnh thêm'],
  'nuoc-suoi': ['Không lấy lạnh'],
};

const DEMO_PAYMENT_NOTES: Record<PaymentMethod, string[]> = {
  cash: ['Thu tại quầy', 'Khách quen', 'Khách lấy hoá đơn VAT'],
  bank_transfer: ['Chuyển khoản qua mã QR', 'Đã đối soát chuyển khoản', 'Khách lấy hoá đơn VAT'],
  card: ['Quẹt thẻ tại bàn', 'Thanh toán thẻ Visa', 'Khách lấy hoá đơn VAT'],
};

const DEMO_REQUEST_NOTES: Record<ServiceRequestType, string> = {
  call_staff: 'Cho xin thêm khăn giấy',
  request_water: 'Thêm 2 ly đá',
  request_utensils: 'Cho xin thêm 2 bộ chén đũa',
  request_bill: 'Xuất hoá đơn VAT giúp mình',
  other: 'Cho mình xin mật khẩu wifi',
};

/** Ghi chú cho bàn demo đang `reserved` mà chưa có ghi chú. */
const reservationNoteFor = (capacity: number) => `Khách đặt trước lúc 19:00 – ${capacity} người`;

// ------------------------------------------------------------------ Tiện ích

/** PRNG có seed (mulberry32) → dữ liệu lịch sử giống nhau giữa các lần chạy. */
function createRandom(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  const weighted = <T>(items: readonly T[], weight: (item: T) => number): T => {
    const total = items.reduce((sum, item) => sum + weight(item), 0);
    let roll = next() * total;
    for (const item of items) {
      roll -= weight(item);
      if (roll < 0) return item;
    }
    return items[items.length - 1]!;
  };
  return { next, int, pick, weighted };
}
type Random = ReturnType<typeof createRandom>;

const addMinutes = (date: Date, minutes: number) => new Date(date.getTime() + minutes * MINUTE);

/** Số trong [0, 1) cố định theo khoá (FNV-1a + trộn bit) → cùng bản ghi luôn cho cùng kết quả. */
export function stableFraction(key: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
  }
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
}

const stablePick = <T>(items: readonly T[], key: string): T =>
  items[Math.floor(stableFraction(`${key}#pick`) * items.length)]!;

const demoTableCode = (prefix: string, index: number) =>
  `${prefix}${String(index).padStart(2, '0')}`;

// ------------------------------------------------------------------ Seed danh mục

export interface SeedDemoOptions {
  reset?: boolean;
  /** Mốc "bây giờ" (để test). */
  now?: Date;
  /** Mật khẩu cho tài khoản demo mới tạo (mặc định SEED_DEMO_PASSWORD hoặc Demo@123456). */
  password?: string;
  /**
   * Gắn ảnh demo: `auto` (mặc định) = tải ảnh nguồn rồi upload lên Cloudinary nếu đã cấu hình,
   * ngược lại lưu thẳng URL nguồn; `link` = luôn lưu URL nguồn; `skip` = không gắn ảnh.
   */
  images?: DemoImageMode;
  /** Thay cách lấy ảnh (để test). */
  resolveImage?: DemoImageResolver;
}

export type DemoImageMode = 'auto' | 'link' | 'skip';

/** Một chỗ cần ảnh: thư mục Cloudinary + tên ảnh cố định + nguồn. */
export interface DemoImageTarget {
  folder: UploadFolder;
  /** Tên ảnh cố định trong thư mục, vd. `demo-tiramisu`. */
  name: string;
  source: DemoImageSource;
}

export type DemoImageResolver = (target: DemoImageTarget) => Promise<IImage>;

export interface SeedDemoResult {
  reset: boolean;
  settingsApplied: boolean;
  created: { areas: number; tables: number; categories: number; menuItems: number; staff: number };
  history: {
    generated: boolean;
    sessions: number;
    orders: number;
    payments: number;
    activeSessions: number;
  };
  /** Số field còn `null` vừa được điền (chạy lại → toàn 0). */
  filled: SeedDetailsResult;
  images: {
    /** `cloudinary` = đã upload; `link` = lưu URL nguồn; `skipped` = không gắn ảnh. */
    mode: 'cloudinary' | 'link' | 'skipped';
    /** Số chỗ vừa được gắn ảnh (logo, ảnh bìa, danh mục, món). */
    applied: number;
    /** Số ảnh không lấy được (giữ nguyên `null`, chạy lại seed sẽ thử lại). */
    failed: number;
  };
}

async function resetDemoData(): Promise<void> {
  const demoUserIds = (
    await User.find({ email: { $in: DEMO_STAFF.map((s) => s.email) } }, { _id: 1 }).lean()
  ).map((u) => u._id);
  await Promise.all([
    Area.deleteMany({}),
    Table.deleteMany({}),
    Category.deleteMany({}),
    MenuItem.deleteMany({}),
    TableSession.deleteMany({}),
    Order.deleteMany({}),
    OrderCounter.deleteMany({}),
    Payment.deleteMany({}),
    ServiceRequest.deleteMany({}),
    RestaurantSettings.deleteMany({}),
    RefreshToken.deleteMany({ user: { $in: demoUserIds } }),
    User.deleteMany({ _id: { $in: demoUserIds } }),
  ]);
}

/** Áp cài đặt demo khi nhà hàng còn tên mặc định (không ghi đè cài đặt người dùng đã sửa). */
async function seedSettings(): Promise<boolean> {
  const current = await getSettings();
  if (current.name !== DEFAULT_RESTAURANT_NAME) return false;
  await replaceSettings(restaurantSettingsSchema.parse(DEMO_SETTINGS) as RestaurantSettingsData);
  return true;
}

async function seedAreasAndTables(): Promise<{ areas: number; tables: number }> {
  let areas = 0;
  let tables = 0;
  for (const def of DEMO_AREAS) {
    let area = await Area.findOne({ name: def.name });
    if (!area) {
      area = await Area.create({ name: def.name, sortOrder: def.sortOrder });
      areas += 1;
    }
    for (let i = 1; i <= def.count; i += 1) {
      const code = demoTableCode(def.prefix, i);
      const createdAt = new Date();
      // timestamps: false → bàn đã có không bị đổi updatedAt mỗi lần chạy lại (tự đặt mốc khi tạo mới).
      const result = await Table.updateOne(
        { code },
        {
          $setOnInsert: {
            code,
            name: `Bàn ${code}`,
            areaId: area._id,
            capacity: def.capacities[(i - 1) % def.capacities.length],
            createdAt,
            updatedAt: createdAt,
          },
        },
        { upsert: true, timestamps: false },
      );
      tables += result.upsertedCount;
    }
  }
  return { areas, tables };
}

async function seedMenu(): Promise<{ categories: number; menuItems: number }> {
  let categories = 0;
  let menuItems = 0;
  const categoryIds = new Map<string, Types.ObjectId>();
  for (const [index, def] of DEMO_CATEGORIES.entries()) {
    let category = await Category.findOne({ slug: def.slug });
    if (!category) {
      category = await Category.create({ ...def, sortOrder: index + 1 });
      categories += 1;
    }
    categoryIds.set(def.slug, category._id);
  }
  for (const [index, def] of DEMO_MENU_ITEMS.entries()) {
    if (await MenuItem.exists({ slug: def.slug })) continue;
    await MenuItem.create({
      name: def.name,
      slug: def.slug,
      description: def.description,
      categoryId: categoryIds.get(def.category),
      price: def.price,
      originalPrice: def.originalPrice ?? null,
      tags: def.tags ?? [],
      isAvailable: def.isAvailable ?? true,
      preparationTimeMinutes: def.prep ?? null,
      sortOrder: index + 1,
      optionGroups: def.optionGroups ?? [],
    });
    menuItems += 1;
  }
  return { categories, menuItems };
}

async function seedStaff(password: string): Promise<number> {
  let created = 0;
  let passwordHash: string | undefined;
  for (const staff of DEMO_STAFF) {
    if (await User.exists({ email: staff.email })) continue;
    passwordHash ??= await hashPassword(password);
    await User.create({ ...staff, passwordHash });
    created += 1;
  }
  return created;
}

// ------------------------------------------------------------------ Ảnh

const IMAGE_DOWNLOAD_TIMEOUT_MS = 20_000;
const IMAGE_CONCURRENCY = 4;

/** Tải ảnh nguồn (kiểm tra kiểu file bằng magic bytes + giới hạn dung lượng như API upload). */
async function downloadImage(url: string): Promise<Buffer> {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'order-qr-api-seed-demo/1.0' },
    signal: AbortSignal.timeout(IMAGE_DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_UPLOAD_BYTES) throw new Error(`ảnh quá lớn (${buffer.length} bytes)`);
  if (!detectImageType(buffer)) throw new Error('không phải ảnh JPEG/PNG/WEBP');
  return buffer;
}

/** Tải ảnh nguồn rồi upload lên Cloudinary với tên cố định → chạy lại/--reset không sinh ảnh trùng. */
const cloudinaryResolver: DemoImageResolver = async ({ folder, name, source }) => {
  const buffer = await downloadImage(wikimediaImageUrl(source));
  const uploaded = await uploadImage(buffer, folder, { publicId: name });
  return { url: uploaded.url, publicId: uploaded.publicId };
};

/** Lưu thẳng URL nguồn (không có publicId → API sẽ không bao giờ xoá ảnh này trên Cloudinary). */
const linkResolver: DemoImageResolver = async ({ source }) => ({
  url: wikimediaImageUrl(source),
  publicId: null,
});

interface ImageJob {
  target: DemoImageTarget;
  /** Ghi ảnh vào DB nếu chỗ đó vẫn chưa có ảnh; trả `true` nếu đã ghi. */
  apply: (image: IImage) => Promise<boolean>;
}

/** Các chỗ có ảnh nhưng đang trống (không ghi đè ảnh người dùng đã đặt). */
async function collectImageJobs(): Promise<ImageJob[]> {
  const jobs: ImageJob[] = [];

  const settings = await getSettings();
  // Chỉ gắn logo/ảnh bìa cho nhà hàng demo (không đụng nhà hàng thật đã đổi tên).
  if (settings.name === DEMO_RESTAURANT_NAME) {
    for (const field of ['logo', 'coverImage'] as const) {
      if (settings[field]) continue;
      jobs.push({
        target: {
          folder: 'restaurant',
          name: `demo-${field === 'logo' ? 'logo' : 'cover'}`,
          source: DEMO_RESTAURANT_IMAGES[field],
        },
        apply: async (image) =>
          (
            await RestaurantSettings.updateOne(
              { key: 'default', [field]: null },
              { $set: { [field]: image } },
            )
          ).modifiedCount > 0,
      });
    }
  }

  const categories = await Category.find(
    { slug: { $in: Object.keys(DEMO_CATEGORY_IMAGES) }, image: null },
    { slug: 1 },
  ).lean();
  for (const category of categories) {
    jobs.push({
      target: {
        folder: 'categories',
        name: `demo-${category.slug}`,
        source: DEMO_CATEGORY_IMAGES[category.slug]!,
      },
      apply: async (image) =>
        (await Category.updateOne({ _id: category._id, image: null }, { $set: { image } }))
          .modifiedCount > 0,
    });
  }

  const items = await MenuItem.find(
    { slug: { $in: Object.keys(DEMO_MENU_ITEM_IMAGES) }, image: null },
    { slug: 1 },
  ).lean();
  for (const item of items) {
    jobs.push({
      target: {
        folder: 'menu-items',
        name: `demo-${item.slug}`,
        source: DEMO_MENU_ITEM_IMAGES[item.slug]!,
      },
      apply: async (image) =>
        (await MenuItem.updateOne({ _id: item._id, image: null }, { $set: { image } }))
          .modifiedCount > 0,
    });
  }
  return jobs;
}

async function seedImages(
  mode: DemoImageMode,
  customResolver: DemoImageResolver | undefined,
): Promise<SeedDemoResult['images']> {
  if (mode === 'skip') return { mode: 'skipped', applied: 0, failed: 0 };
  const useCloudinary = !customResolver && mode === 'auto' && isCloudinaryConfigured();
  const resolve = customResolver ?? (useCloudinary ? cloudinaryResolver : linkResolver);

  const jobs = await collectImageJobs();
  let applied = 0;
  let failed = 0;
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const job = jobs[next++]!;
      try {
        if (await job.apply(await resolve(job.target))) applied += 1;
      } catch (err) {
        failed += 1;
        logger.warn(
          `Không gắn được ảnh ${job.target.folder}/${job.target.name}: ` +
            (err instanceof Error ? err.message : String(err)),
        );
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(IMAGE_CONCURRENCY, jobs.length) }, worker));
  return { mode: useCloudinary ? 'cloudinary' : 'link', applied, failed };
}

// ------------------------------------------------------------------ Lịch sử phiên / đơn / thanh toán

type MenuDoc = Pick<IMenuItem, 'name' | 'price' | 'slug' | 'optionGroups' | 'isAvailable'> & {
  _id: Types.ObjectId;
};
type TableDoc = { _id: Types.ObjectId; code: string; capacity: number };

interface Ctx {
  rnd: Random;
  menu: MenuDoc[];
  staffIds: Types.ObjectId[];
  pricing: { currency: string; vatPercent: number; serviceChargePercent: number };
  paymentMethods: PaymentMethod[];
  sessions: Record<string, unknown>[];
  orders: (Record<string, unknown> & { businessDate: string; createdAt: Date })[];
  payments: Record<string, unknown>[];
  requests: Record<string, unknown>[];
  tableStatus: Map<string, TableStatus>;
}

const weightOf = (item: MenuDoc) =>
  DEMO_MENU_ITEMS.find((def) => def.slug === item.slug)?.weight ?? 3;

/** Giá gốc chụp vào món của đơn (như luồng đặt món thật): chỉ khi lớn hơn giá bán. */
function originalPriceOf(item: { price: number; originalPrice?: number | null }): number | null {
  return item.originalPrice != null && item.originalPrice > item.price ? item.originalPrice : null;
}

function buildItems(ctx: Ctx, status: OrderStatus, count: number): IOrderItem[] {
  const { rnd } = ctx;
  const available = ctx.menu.filter((item) => item.isAvailable);
  const chosen = new Map<string, IOrderItem>();
  for (let i = 0; i < count; i += 1) {
    const menuItem = rnd.weighted(available, weightOf);
    const selectedOptions = menuItem.optionGroups
      .filter((group) => group.required || rnd.next() < 0.3)
      .map((group) => {
        const option = rnd.pick(group.options);
        return {
          groupId: group._id,
          groupName: group.name,
          optionId: option._id,
          optionName: option.name,
          priceDelta: option.priceDelta,
        };
      });
    const key = `${menuItem._id.toString()}|${selectedOptions.map((o) => o.optionId.toString()).join(',')}`;
    const existing = chosen.get(key);
    if (existing) {
      existing.quantity += 1;
      existing.lineTotal = existing.unitPrice * existing.quantity;
      continue;
    }
    const unitPrice = menuItem.price + selectedOptions.reduce((sum, o) => sum + o.priceDelta, 0);
    const quantity = rnd.next() < 0.25 ? 2 : 1;
    chosen.set(key, {
      _id: new Types.ObjectId(),
      menuItemId: menuItem._id,
      nameSnapshot: menuItem.name,
      priceSnapshot: menuItem.price,
      originalPriceSnapshot: originalPriceOf(menuItem),
      quantity,
      selectedOptions,
      unitPrice,
      lineTotal: unitPrice * quantity,
      note: null,
      itemStatus: status,
      cancelReason: status === 'cancelled' ? 'Khách đổi ý' : null,
    });
  }
  return [...chosen.values()];
}

const STATUS_FLOW: OrderStatus[] = ['pending', 'confirmed', 'preparing', 'ready', 'served'];

/** Lịch sử trạng thái: guest tạo pending → nhân viên chuyển dần tới `finalStatus`. */
function buildHistory(
  ctx: Ctx,
  createdAt: Date,
  finalStatus: OrderStatus,
): { history: IStatusHistoryEntry[]; updatedAt: Date } {
  const staff = { type: 'staff' as const, userId: ctx.rnd.pick(ctx.staffIds) };
  const history: IStatusHistoryEntry[] = [
    { status: 'pending', at: createdAt, by: { type: 'guest', userId: null }, note: null },
  ];
  let at = createdAt;
  if (finalStatus === 'cancelled') {
    at = addMinutes(at, ctx.rnd.int(1, 4));
    history.push({ status: 'cancelled', at, by: staff, note: 'Khách đổi ý' });
    return { history, updatedAt: at };
  }
  const gaps: Partial<Record<OrderStatus, [number, number]>> = {
    confirmed: [1, 3],
    preparing: [1, 4],
    ready: [8, 20],
    served: [1, 4],
  };
  for (const status of STATUS_FLOW.slice(1, STATUS_FLOW.indexOf(finalStatus) + 1)) {
    const [min, max] = gaps[status]!;
    at = addMinutes(at, ctx.rnd.int(min, max));
    history.push({ status, at, by: staff, note: null });
  }
  return { history, updatedAt: at };
}

function addOrder(
  ctx: Ctx,
  session: { _id: Types.ObjectId; tableId: Types.ObjectId },
  createdAt: Date,
  status: OrderStatus,
): { subtotal: number; id: Types.ObjectId; endedAt: Date } {
  const items = buildItems(ctx, status, ctx.rnd.int(1, 4));
  const { history, updatedAt } = buildHistory(ctx, createdAt, status);
  const subtotal =
    status === 'cancelled' ? 0 : items.reduce((sum, item) => sum + item.lineTotal, 0);
  const _id = new Types.ObjectId();
  ctx.orders.push({
    _id,
    orderNumber: '',
    businessDate: toBusinessDate(createdAt),
    sessionId: session._id,
    tableId: session.tableId,
    items,
    note: null,
    status,
    subtotal,
    statusHistory: history,
    createdAt,
    updatedAt,
  });
  return { subtotal, id: _id, endedAt: updatedAt };
}

/** Phiên đã đóng + thanh toán. */
function addClosedSession(ctx: Ctx, table: TableDoc, openedAt: Date, cutoff: Date): void {
  const { rnd } = ctx;
  const orderCountBefore = ctx.orders.length;
  const session = { _id: new Types.ObjectId(), tableId: table._id };
  const orderCount = rnd.next() < 0.6 ? 1 : rnd.int(2, 3);
  let subtotal = 0;
  let lastAt = openedAt;
  const orderIds: Types.ObjectId[] = [];
  for (let i = 0; i < orderCount; i += 1) {
    const createdAt = addMinutes(openedAt, i === 0 ? rnd.int(2, 6) : rnd.int(20, 45) * i);
    const status: OrderStatus = i > 0 && rnd.next() < 0.1 ? 'cancelled' : 'served';
    const order = addOrder(ctx, session, createdAt, status);
    if (status !== 'cancelled') {
      subtotal += order.subtotal;
      orderIds.push(order.id);
    }
    if (order.endedAt > lastAt) lastAt = order.endedAt;
  }
  const paidAt = addMinutes(lastAt, rnd.int(25, 60));
  // Phiên chưa kịp thanh toán tại thời điểm seed → bỏ (huỷ các đơn vừa sinh).
  if (paidAt > cutoff) {
    ctx.orders.length = orderCountBefore;
    return;
  }
  const totals = calculateBillTotals(subtotal, ctx.pricing);
  const method = rnd.weighted(ctx.paymentMethods, (m) =>
    m === 'cash' ? 5 : m === 'bank_transfer' ? 4 : 2,
  );
  const amountReceived =
    method === 'cash' ? Math.ceil(totals.total / 50_000) * 50_000 : totals.total;
  const cashierId = rnd.pick(ctx.staffIds);
  ctx.sessions.push({
    ...session,
    status: 'closed',
    isActive: false,
    guestCount: Math.min(table.capacity, rnd.int(1, 6)),
    openedAt,
    closedAt: paidAt,
    closeReason: 'paid',
    closedBy: cashierId,
    createdAt: openedAt,
    updatedAt: paidAt,
  });
  ctx.payments.push({
    sessionId: session._id,
    tableId: table._id,
    tableCode: table.code,
    orderIds,
    currency: totals.currency,
    subtotal: totals.subtotal,
    serviceChargePercent: totals.serviceChargePercent,
    serviceCharge: totals.serviceCharge,
    vatPercent: totals.vatPercent,
    vat: totals.vatAmount,
    discount: 0,
    discountReason: null,
    total: totals.total,
    method,
    amountReceived,
    change: amountReceived - totals.total,
    note: null,
    forced: false,
    warnings: [],
    paidAt,
    businessDate: toBusinessDate(paidAt),
    cashierId,
    createdAt: paidAt,
    updatedAt: paidAt,
  });
}

/** Khung giờ đông khách (giờ địa phương) → trọng số. */
const HOURS = [11, 12, 13, 14, 17, 18, 19, 20, 21];
const hourWeight = (hour: number) =>
  hour === 12 || hour === 19 ? 4 : hour === 18 || hour === 20 ? 3 : 2;

function generateClosedSessions(ctx: Ctx, tables: TableDoc[], now: Date): void {
  const { rnd } = ctx;
  const today = toBusinessDate(now);
  for (let dayOffset = HISTORY_DAYS; dayOffset >= 0; dayOffset -= 1) {
    const date = toBusinessDate(
      new Date(zonedTimeToUtc(today, 12).getTime() - dayOffset * 86_400_000),
    );
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const isWeekend = weekday === 0 || weekday === 5 || weekday === 6;
    const sessionCount = rnd.int(isWeekend ? 14 : 8, isWeekend ? 22 : 14);
    for (let i = 0; i < sessionCount; i += 1) {
      const hour = rnd.weighted(HOURS, hourWeight);
      const openedAt = addMinutes(zonedTimeToUtc(date, hour), rnd.int(0, 50));
      // Hôm nay: chỉ giữ phiên đã thanh toán xong trước thời điểm seed.
      addClosedSession(ctx, rnd.pick(tables), openedAt, addMinutes(now, -5));
    }
  }
}

/** Các bàn đang có khách ở thời điểm seed (để màn Live Orders / bàn có dữ liệu). */
function generateActiveSessions(ctx: Ctx, tables: TableDoc[], now: Date): number {
  const { rnd } = ctx;
  const plans: { statuses: OrderStatus[]; paymentRequested?: boolean; request?: string }[] = [
    { statuses: ['served', 'preparing'] },
    { statuses: ['confirmed'], request: 'request_water' },
    { statuses: ['pending'] },
    { statuses: ['ready', 'pending'], request: 'call_staff' },
    { statuses: ['served', 'served'], paymentRequested: true },
  ];
  plans.forEach((plan, index) => {
    const table = tables[index * 3]!;
    const openedAt = addMinutes(now, -rnd.int(35, 70));
    const session = { _id: new Types.ObjectId(), tableId: table._id };
    let lastAt = openedAt;
    plan.statuses.forEach((status, i) => {
      // Đơn sau tạo cách đơn trước, đơn cuối luôn trước hiện tại.
      const createdAt = addMinutes(openedAt, 3 + i * 18);
      const order = addOrder(ctx, session, createdAt, status);
      if (order.endedAt > lastAt) lastAt = order.endedAt;
    });
    const paymentRequestedAt = plan.paymentRequested ? addMinutes(now, -3) : null;
    ctx.sessions.push({
      ...session,
      status: plan.paymentRequested ? 'payment_requested' : 'open',
      isActive: true,
      guestCount: Math.min(table.capacity, rnd.int(2, 4)),
      openedAt,
      preferredPaymentMethod: plan.paymentRequested ? 'bank_transfer' : null,
      paymentRequestedAt,
      createdAt: openedAt,
      updatedAt: paymentRequestedAt ?? lastAt,
    });
    const requestType = plan.paymentRequested ? 'request_bill' : plan.request;
    if (requestType) {
      const createdAt = paymentRequestedAt ?? addMinutes(now, -rnd.int(1, 5));
      ctx.requests.push({
        sessionId: session._id,
        tableId: table._id,
        type: requestType,
        note: requestType === 'request_water' ? 'Thêm 2 ly đá' : null,
        status: 'pending',
        preferredMethod: plan.paymentRequested ? 'bank_transfer' : null,
        createdAt,
        updatedAt: createdAt,
      });
    }
    ctx.tableStatus.set(table._id.toString(), plan.paymentRequested ? 'needs_payment' : 'occupied');
  });
  // Một bàn đặt trước.
  const reserved = tables[tables.length - 1];
  if (reserved) ctx.tableStatus.set(reserved._id.toString(), 'reserved');
  return plans.length;
}

/** Đánh số đơn ORD-0001… theo từng ngày kinh doanh, rồi đồng bộ bộ đếm để đơn mới không trùng. */
async function assignOrderNumbers(ctx: Ctx): Promise<void> {
  ctx.orders.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const seqByDate = new Map<string, number>();
  for (const order of ctx.orders) {
    const seq = (seqByDate.get(order.businessDate) ?? 0) + 1;
    seqByDate.set(order.businessDate, seq);
    order.orderNumber = `ORD-${String(seq).padStart(4, '0')}`;
  }
  await Promise.all(
    [...seqByDate].map(([key, seq]) =>
      OrderCounter.updateOne({ key }, { $max: { seq } }, { upsert: true }),
    ),
  );
}

/**
 * Validate bằng schema Mongoose (chạy cả hook pre-validate, vd. TableSession.isActive) rồi ghi thẳng
 * vào collection để giữ nguyên createdAt/updatedAt lịch sử (Mongoose timestamps sẽ ghi đè).
 */
async function insertWithTimestamps(
  model: MongooseModel<any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  docs: Record<string, unknown>[],
): Promise<void> {
  if (docs.length === 0) return;
  const hydrated = docs.map((doc) => new model(doc));
  await Promise.all(hydrated.map((doc) => doc.validate()));
  await model.collection.insertMany(hydrated.map((doc) => doc.toObject({ depopulate: true })));
}

async function seedHistory(now: Date): Promise<SeedDemoResult['history']> {
  const skipped = { generated: false, sessions: 0, orders: 0, payments: 0, activeSessions: 0 };
  const [hasOrders, hasSessions, hasPayments] = await Promise.all([
    Order.exists({}),
    TableSession.exists({}),
    Payment.exists({}),
  ]);
  if (hasOrders || hasSessions || hasPayments) return skipped;

  const settings = await getSettings();
  const tables = await Table.find({ isActive: true }, { code: 1, capacity: 1 })
    .sort({ code: 1 })
    .lean<TableDoc[]>();
  const menu = await MenuItem.find({ isActive: true }).lean<MenuDoc[]>();
  const staffIds = (
    await User.find({ email: { $in: DEMO_STAFF.map((s) => s.email) } }, { _id: 1 }).lean()
  ).map((u) => u._id);
  if (tables.length === 0 || menu.length === 0 || staffIds.length === 0) return skipped;

  const ctx: Ctx = {
    rnd: createRandom(20240601),
    menu,
    staffIds,
    pricing: {
      currency: settings.currency,
      vatPercent: settings.vatPercent,
      serviceChargePercent: settings.serviceChargePercent,
    },
    paymentMethods: settings.paymentMethods,
    sessions: [],
    orders: [],
    payments: [],
    requests: [],
    tableStatus: new Map(),
  };

  const activeTables = tables.slice(0, -1);
  const activeSessions = generateActiveSessions(ctx, activeTables, now);
  generateClosedSessions(ctx, tables, now);
  await assignOrderNumbers(ctx);

  await insertWithTimestamps(TableSession, ctx.sessions);
  await insertWithTimestamps(Order, ctx.orders);
  await insertWithTimestamps(Payment, ctx.payments);
  await insertWithTimestamps(ServiceRequest, ctx.requests);
  await Table.updateMany({}, { $set: { status: 'available' } });
  await Promise.all(
    [...ctx.tableStatus].map(([id, status]) => Table.updateOne({ _id: id }, { $set: { status } })),
  );

  return {
    generated: true,
    sessions: ctx.sessions.length,
    orders: ctx.orders.length,
    payments: ctx.payments.length,
    activeSessions,
  };
}

// ------------------------------------------------------------------ Bổ sung field còn trống

/** Số field vừa được điền (trước đó `null`) theo từng loại dữ liệu. */
export interface SeedDetailsResult {
  settings: number;
  categories: number;
  menuItems: number;
  tables: number;
  sessions: number;
  orders: number;
  orderItems: number;
  /** Số đơn cũ vừa được điền giá gốc (`originalPriceSnapshot`) cho món đang khuyến mãi. */
  orderItemPrices: number;
  payments: number;
  serviceRequests: number;
}

interface FillOp {
  /** Luôn kèm điều kiện field đang `null` → không ghi đè giá trị đã có (kể cả khi ghi đồng thời). */
  filter: Record<string, unknown>;
  set: Record<string, unknown>;
  arrayFilters?: Record<string, unknown>[];
}

const fillWhenNull = (filter: Record<string, unknown>, field: string, value: unknown): FillOp => ({
  filter: { ...filter, [field]: null },
  set: { [field]: value },
});

/**
 * Giá trị cố định cho (bản ghi, field), hoặc `undefined` nếu bản ghi nằm ngoài tỉ lệ được điền.
 * Chạy lại luôn chọn đúng các bản ghi cũ → không điền dần thêm sau mỗi lần chạy.
 */
function detailFor<T>(
  id: Types.ObjectId,
  field: string,
  ratio: number,
  items: readonly T[],
): T | undefined {
  const key = `${id.toHexString()}:${field}`;
  if (items.length === 0 || stableFraction(key) >= ratio) return undefined;
  return stablePick(items, key);
}

/**
 * Ghi theo lô, trả số lệnh đã sửa document (= số field được điền). `keepTimestamps`: ghi thẳng
 * collection, giữ nguyên `updatedAt` của dữ liệu lịch sử (job tự đóng phiên trống dựa vào mốc này);
 * ngược lại đi qua Mongoose (cast kiểu + cập nhật `updatedAt`).
 */
/** Như `applyFills` nhưng mỗi thao tác áp cho mọi bản ghi khớp (updateMany), luôn giữ `updatedAt`. */
async function applyFillsMany<T>(model: MongooseModel<T>, fills: FillOp[]): Promise<number> {
  if (fills.length === 0) return 0;
  const ops = fills.map(({ filter, set, arrayFilters }) => ({
    updateMany: { filter, update: { $set: set }, ...(arrayFilters ? { arrayFilters } : {}) },
  }));
  const result = await model.collection.bulkWrite(ops, { ordered: false });
  return result.modifiedCount;
}

async function applyFills(
  model: MongooseModel<any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  fills: FillOp[],
  keepTimestamps: boolean,
): Promise<number> {
  if (fills.length === 0) return 0;
  const ops = fills.map(({ filter, set, arrayFilters }) => ({
    updateOne: { filter, update: { $set: set }, ...(arrayFilters ? { arrayFilters } : {}) },
  }));
  const result = keepTimestamps
    ? await model.collection.bulkWrite(ops, { ordered: false })
    : await model.bulkWrite(ops, { ordered: false });
  return result.modifiedCount;
}

const SETTINGS_DETAIL_FIELDS = [
  'slogan',
  'description',
  'address',
  'phone',
  'email',
  'wifi',
  'bankTransferInfo',
] as const;

/**
 * Điền các field đang `null` của dữ liệu demo đã có. Không tạo/xoá bản ghi, không đổi số liệu (giá,
 * tổng tiền, trạng thái, mốc thời gian) và không đụng field `null` mang nghĩa nghiệp vụ.
 */
async function seedDetails(): Promise<SeedDetailsResult> {
  // Cài đặt: chỉ nhà hàng demo (nhà hàng thật đã đổi tên thì giữ nguyên).
  const settingFills = SETTINGS_DETAIL_FIELDS.map((field) =>
    fillWhenNull(
      { key: SETTINGS_SINGLETON_KEY, name: DEMO_RESTAURANT_NAME },
      field,
      DEMO_SETTINGS[field],
    ),
  );

  const categoryFills = DEMO_CATEGORIES.flatMap((def) => [
    fillWhenNull({ slug: def.slug }, 'description', def.description),
    fillWhenNull({ slug: def.slug }, 'icon', def.icon),
  ]);
  const menuItemFills = DEMO_MENU_ITEMS.flatMap((def) => [
    fillWhenNull({ slug: def.slug }, 'description', def.description),
    ...(def.prep === undefined
      ? []
      : [fillWhenNull({ slug: def.slug }, 'preparationTimeMinutes', def.prep)]),
  ]);

  // Bàn demo đang đặt trước nhưng chưa có ghi chú.
  const demoTableCodes = DEMO_AREAS.flatMap((def) =>
    Array.from({ length: def.count }, (_, i) => demoTableCode(def.prefix, i + 1)),
  );
  const reservedTables = await Table.find(
    { code: { $in: demoTableCodes }, status: 'reserved', reservationNote: null },
    { capacity: 1 },
  ).lean();
  const tableFills = reservedTables.map((table) =>
    fillWhenNull(
      { _id: table._id, status: 'reserved' },
      'reservationNote',
      reservationNoteFor(table.capacity),
    ),
  );

  // Phiên: tên khách + ghi chú cho một phần phiên.
  const sessions = await TableSession.find(
    { $or: [{ customerName: null }, { note: null }] },
    { customerName: 1, note: 1 },
  ).lean();
  const sessionFills: FillOp[] = [];
  for (const session of sessions) {
    const customerName =
      session.customerName == null
        ? detailFor(
            session._id,
            'customerName',
            DEMO_DETAIL_RATIOS.customerName,
            DEMO_CUSTOMER_NAMES,
          )
        : undefined;
    if (customerName) {
      sessionFills.push(fillWhenNull({ _id: session._id }, 'customerName', customerName));
    }
    const note =
      session.note == null
        ? detailFor(session._id, 'note', DEMO_DETAIL_RATIOS.sessionNote, DEMO_SESSION_NOTES)
        : undefined;
    if (note) sessionFills.push(fillWhenNull({ _id: session._id }, 'note', note));
  }

  // Đơn: ghi chú đơn + ghi chú từng món (chỉ món demo, ghi chú hợp với món/danh mục).
  const demoBySlug = new Map(DEMO_MENU_ITEMS.map((def) => [def.slug, def]));
  const demoMenu = await MenuItem.find(
    { slug: { $in: [...demoBySlug.keys()] } },
    { slug: 1 },
  ).lean();
  const slugById = new Map(demoMenu.map((item) => [item._id.toHexString(), item.slug]));
  const orders = await Order.find(
    { $or: [{ note: null }, { 'items.note': null }] },
    { note: 1, 'items._id': 1, 'items.menuItemId': 1, 'items.note': 1 },
  ).lean<
    {
      _id: Types.ObjectId;
      note: string | null;
      items: Pick<IOrderItem, '_id' | 'menuItemId' | 'note'>[];
    }[]
  >();
  const orderFills: FillOp[] = [];
  const orderItemFills: FillOp[] = [];
  for (const order of orders) {
    const note =
      order.note == null
        ? detailFor(order._id, 'note', DEMO_DETAIL_RATIOS.orderNote, DEMO_ORDER_NOTES)
        : undefined;
    if (note) orderFills.push(fillWhenNull({ _id: order._id }, 'note', note));
    for (const item of order.items) {
      const slug = item.menuItemId && slugById.get(item.menuItemId.toHexString());
      if (item.note != null || !item._id || !slug) continue;
      const itemNote = detailFor(
        item._id,
        'note',
        DEMO_DETAIL_RATIOS.itemNote,
        DEMO_ITEM_NOTES[slug] ?? DEMO_ITEM_NOTES_BY_CATEGORY[demoBySlug.get(slug)!.category],
      );
      if (!itemNote) continue;
      orderItemFills.push({
        filter: { _id: order._id },
        set: { 'items.$[item].note': itemNote },
        arrayFilters: [{ 'item._id': item._id, 'item.note': null }],
      });
    }
  }

  // Giá gốc của món trong đơn cũ (tạo trước khi có `originalPriceSnapshot`): chỉ món demo đang có
  // khuyến mãi và đơn chụp đúng giá bán hiện tại (giá chưa đổi từ lúc đặt). Không đổi tiền của đơn.
  const discountedMenu = await MenuItem.find(
    { slug: { $in: [...demoBySlug.keys()] }, originalPrice: { $ne: null } },
    { price: 1, originalPrice: 1 },
  ).lean();
  const orderItemPriceFills: FillOp[] = [];
  for (const item of discountedMenu) {
    const originalPriceSnapshot = originalPriceOf(item);
    if (originalPriceSnapshot === null) continue;
    orderItemPriceFills.push({
      filter: {
        items: {
          $elemMatch: {
            menuItemId: item._id,
            priceSnapshot: item.price,
            originalPriceSnapshot: null,
          },
        },
      },
      set: { 'items.$[item].originalPriceSnapshot': originalPriceSnapshot },
      arrayFilters: [
        {
          'item.menuItemId': item._id,
          'item.priceSnapshot': item.price,
          'item.originalPriceSnapshot': null,
        },
      ],
    });
  }

  // Thanh toán: ghi chú hợp với phương thức (không đụng discountReason — chỉ có khi giảm giá).
  const payments = await Payment.find({ note: null }, { method: 1 }).lean();
  const paymentFills = payments.flatMap((payment) => {
    const note = detailFor(
      payment._id,
      'note',
      DEMO_DETAIL_RATIOS.paymentNote,
      DEMO_PAYMENT_NOTES[payment.method as PaymentMethod] ?? [],
    );
    return note ? [fillWhenNull({ _id: payment._id }, 'note', note)] : [];
  });

  // Yêu cầu phục vụ: ghi chú theo loại yêu cầu.
  const requests = await ServiceRequest.find({ note: null }, { type: 1 }).lean();
  const requestFills = requests.flatMap((request) => {
    const note = DEMO_REQUEST_NOTES[request.type];
    return note ? [fillWhenNull({ _id: request._id }, 'note', note)] : [];
  });

  const [
    settingsCount,
    categories,
    menuItems,
    tables,
    sessionCount,
    orderCount,
    orderItems,
    orderItemPrices,
    paymentCount,
    serviceRequests,
  ] = await Promise.all([
    applyFills(RestaurantSettings, settingFills, false),
    applyFills(Category, categoryFills, false),
    applyFills(MenuItem, menuItemFills, false),
    applyFills(Table, tableFills, false),
    applyFills(TableSession, sessionFills, true),
    applyFills(Order, orderFills, true),
    applyFills(Order, orderItemFills, true),
    applyFillsMany(Order, orderItemPriceFills),
    applyFills(Payment, paymentFills, true),
    applyFills(ServiceRequest, requestFills, true),
  ]);
  return {
    settings: settingsCount,
    categories,
    menuItems,
    tables,
    sessions: sessionCount,
    orders: orderCount,
    orderItems,
    orderItemPrices,
    payments: paymentCount,
    serviceRequests,
  };
}

// ------------------------------------------------------------------ Entry

export async function seedDemo(options: SeedDemoOptions = {}): Promise<SeedDemoResult> {
  const now = options.now ?? new Date();
  const password = passwordSchema.parse(
    options.password ?? (process.env.SEED_DEMO_PASSWORD || DEFAULT_DEMO_PASSWORD),
  );
  const reset = options.reset ?? false;
  if (reset) await resetDemoData();

  const settingsApplied = await seedSettings();
  const { areas, tables } = await seedAreasAndTables();
  const { categories, menuItems } = await seedMenu();
  const staff = await seedStaff(password);
  const history = await seedHistory(now);
  const filled = await seedDetails();
  const images = await seedImages(options.images ?? 'auto', options.resolveImage);

  return {
    reset,
    settingsApplied,
    created: { areas, tables, categories, menuItems, staff },
    history,
    filled,
    images,
  };
}

const FILLED_LABELS: Record<keyof SeedDetailsResult, string> = {
  settings: 'cài đặt',
  categories: 'danh mục',
  menuItems: 'món',
  tables: 'bàn',
  sessions: 'phiên',
  orders: 'đơn',
  orderItems: 'món trong đơn',
  orderItemPrices: 'đơn có giá gốc món',
  payments: 'thanh toán',
  serviceRequests: 'yêu cầu phục vụ',
};

const CLI_FLAGS = ['--reset', '--yes', '--no-images'];
const cliSchema = z.object({ reset: z.boolean(), yes: z.boolean(), images: z.boolean() });

export function parseSeedDemoArgs(argv: string[]): z.infer<typeof cliSchema> {
  const unknown = argv.filter((arg) => !CLI_FLAGS.includes(arg));
  if (unknown.length > 0) {
    throw new Error(
      `Tham số không hợp lệ: ${unknown.join(' ')} (chỉ hỗ trợ ${CLI_FLAGS.join(', ')})`,
    );
  }
  return cliSchema.parse({
    reset: argv.includes('--reset'),
    yes: argv.includes('--yes'),
    images: !argv.includes('--no-images'),
  });
}

async function main(): Promise<void> {
  const args = parseSeedDemoArgs(process.argv.slice(2));
  if (args.reset && process.env.NODE_ENV === 'production' && !args.yes) {
    throw new Error(
      'Từ chối --reset khi NODE_ENV=production. Thêm --yes nếu thật sự muốn xoá dữ liệu.',
    );
  }
  await connectDatabase();
  try {
    const result = await seedDemo({ reset: args.reset, images: args.images ? 'auto' : 'skip' });
    const { created, history, images } = result;
    if (result.reset) logger.warn('Đã xoá dữ liệu nghiệp vụ cũ (--reset)');
    logger.info(
      result.settingsApplied
        ? `Đã áp cài đặt nhà hàng "${DEMO_RESTAURANT_NAME}"`
        : 'Cài đặt nhà hàng đã khác mặc định — giữ nguyên',
    );
    logger.info(
      `Tạo mới: ${created.areas} khu vực, ${created.tables} bàn, ${created.categories} danh mục, ` +
        `${created.menuItems} món, ${created.staff} nhân viên`,
    );
    if (history.generated) {
      logger.info(
        `Lịch sử: ${history.sessions} phiên (${history.activeSessions} đang mở), ` +
          `${history.orders} đơn, ${history.payments} thanh toán`,
      );
    } else {
      logger.warn('Đã có phiên/đơn/thanh toán — bỏ qua sinh lịch sử (dùng --reset để tạo lại)');
    }
    const filledParts = (Object.keys(FILLED_LABELS) as (keyof SeedDetailsResult)[])
      .filter((key) => result.filled[key] > 0)
      .map((key) => `${FILLED_LABELS[key]} ${result.filled[key]}`);
    logger.info(
      filledParts.length > 0
        ? `Bổ sung field còn trống: ${filledParts.join(', ')}`
        : 'Không còn field trống cần bổ sung',
    );
    if (images.mode === 'skipped') {
      logger.info('Bỏ qua ảnh (--no-images)');
    } else {
      logger.info(
        `Ảnh: gắn ${images.applied} ảnh ` +
          (images.mode === 'cloudinary'
            ? '(đã upload lên Cloudinary)'
            : '(lưu URL Wikimedia — chưa cấu hình Cloudinary)'),
      );
      if (images.failed > 0) {
        logger.warn(`${images.failed} ảnh lỗi — chạy lại seed:demo để thử lại`);
      }
    }
    if (created.staff > 0) {
      logger.info(
        `Tài khoản demo: ${DEMO_STAFF.map((s) => s.email).join(', ')} ` +
          `(mật khẩu: SEED_DEMO_PASSWORD hoặc mặc định ${DEFAULT_DEMO_PASSWORD})`,
      );
    }
  } finally {
    await disconnectDatabase();
  }
}

if (require.main === module) {
  main().catch((err: unknown) => {
    logger.error(
      err instanceof Error ? err.message : 'Seed demo thất bại',
      err instanceof Error ? undefined : err,
    );
    process.exit(1);
  });
}
