/** Schemas OpenAPI cho hoá đơn, thanh toán, đóng/chuyển/huỷ phiên bàn. */
import { itemDiscountTotalsProps, lineDiscountProps } from './swagger.orders';

const ORDER_STATUSES = ['pending', 'confirmed', 'preparing', 'ready', 'served', 'cancelled'];
const PAYMENT_METHODS = ['cash', 'bank_transfer', 'card'];
const SESSION_STATUSES = ['open', 'payment_requested', 'closed'];
const idProp = { type: 'string', example: '665f1c2e8b3a4d0012345678' };
const dateTime = { type: 'string', format: 'date-time' };

const billOrderRef = {
  type: 'object',
  properties: {
    id: idProp,
    orderNumber: { type: 'string', example: 'ORD-0012' },
    status: { type: 'string', enum: ORDER_STATUSES },
    createdAt: dateTime,
  },
};

const tableRef = {
  type: 'object',
  properties: {
    id: idProp,
    code: { type: 'string', example: 'B08' },
    status: { $ref: '#/components/schemas/TableStatus' },
  },
};

export const paymentSchemas = {
  BillItem: {
    type: 'object',
    properties: {
      orderId: idProp,
      orderNumber: { type: 'string', example: 'ORD-0012' },
      itemId: idProp,
      name: { type: 'string', example: 'Phở bò tái' },
      options: { type: 'array', items: { type: 'string' }, example: ['Lớn'] },
      quantity: { type: 'integer', example: 2 },
      unitPrice: { type: 'number', example: 70000 },
      lineTotal: { type: 'number', example: 140000 },
      ...lineDiscountProps,
      note: { type: 'string', nullable: true },
      itemStatus: { type: 'string', enum: ORDER_STATUSES },
    },
  },
  BillOrderRef: billOrderRef,
  Bill: {
    type: 'object',
    description:
      'Hoá đơn tạm tính: gộp mọi đơn không bị huỷ (bỏ món đã huỷ). Phí phục vụ = subtotal × %, VAT = (subtotal + phí) × %, làm tròn từng khoản.',
    properties: {
      sessionId: idProp,
      sessionStatus: { type: 'string', enum: ['open', 'payment_requested', 'closed'] },
      table: {
        type: 'object',
        properties: {
          id: idProp,
          code: { type: 'string', example: 'B08' },
          name: { type: 'string', example: 'Bàn 08' },
        },
      },
      openedAt: dateTime,
      guestCount: { type: 'integer', nullable: true, example: 4 },
      preferredPaymentMethod: { type: 'string', nullable: true, enum: [...PAYMENT_METHODS, null] },
      paymentRequestedAt: { ...dateTime, nullable: true },
      orders: { type: 'array', items: billOrderRef },
      items: { type: 'array', items: { $ref: '#/components/schemas/BillItem' } },
      itemCount: { type: 'integer', example: 5 },
      unfinishedOrders: {
        type: 'array',
        items: billOrderRef,
        description: 'Đơn còn pending/confirmed/preparing — chặn thu tiền nếu không force',
      },
      currency: { type: 'string', example: 'VND' },
      subtotal: { type: 'number', example: 200000 },
      serviceChargePercent: { type: 'number', example: 5 },
      serviceCharge: { type: 'number', example: 10000 },
      vatPercent: { type: 'number', example: 8 },
      vatAmount: { type: 'number', example: 16800 },
      ...itemDiscountTotalsProps,
      totalBeforeDiscount: { type: 'number', example: 226800 },
      discountAmount: {
        type: 'number',
        example: 0,
        description: 'Giảm giá cấp hoá đơn (nhân viên nhập khi thu tiền), trừ vào tổng sau VAT/phí',
      },
      discountPercent: {
        type: 'number',
        example: 0,
        description:
          '% của discountAmount trên totalBeforeDiscount (làm tròn 2 chữ số); không giảm → 0',
      },
      total: { type: 'number', example: 226800 },
      paymentMethods: { type: 'array', items: { type: 'string', enum: PAYMENT_METHODS } },
      bankTransfer: {
        type: 'object',
        nullable: true,
        description: 'Chỉ có khi nhà hàng bật bank_transfer',
        properties: {
          bankName: { type: 'string', example: 'Vietcombank' },
          accountNumber: { type: 'string', example: '0123456789' },
          accountName: { type: 'string', example: 'NGUYEN VAN A' },
          amount: { type: 'number', example: 226800 },
          transferContent: {
            type: 'string',
            example: 'B08 A1B2C3',
            description: 'Nội dung chuyển khoản gợi ý (mã bàn + 6 ký tự cuối mã phiên)',
          },
        },
      },
      generatedAt: dateTime,
    },
  },
  RequestBillResult: {
    type: 'object',
    properties: {
      bill: { $ref: '#/components/schemas/Bill' },
      serviceRequest: {
        type: 'object',
        properties: {
          id: idProp,
          type: { type: 'string', example: 'request_bill' },
          status: { type: 'string', enum: ['pending', 'acknowledged', 'done'] },
          createdAt: dateTime,
        },
      },
    },
  },
  RecordPaymentBody: {
    type: 'object',
    required: ['method'],
    properties: {
      method: {
        type: 'string',
        enum: PAYMENT_METHODS,
        description:
          'Phải nằm trong paymentMethods của cài đặt nhà hàng, nếu không → 422 PAYMENT_METHOD_UNAVAILABLE',
      },
      amountReceived: {
        type: 'number',
        minimum: 0,
        example: 250000,
        description: 'Tiền khách đưa — bắt buộc với cash; bank_transfer/card bỏ trống = đúng tổng',
      },
      discountAmount: {
        type: 'number',
        minimum: 0,
        default: 0,
        description: 'Số tiền giảm, trừ vào tổng sau VAT/phí',
      },
      discountReason: {
        type: 'string',
        maxLength: 300,
        nullable: true,
        description: 'Bắt buộc khi discountAmount > 0',
      },
      note: { type: 'string', maxLength: 500, nullable: true },
      force: {
        type: 'boolean',
        default: false,
        description: 'Vẫn thu tiền khi còn đơn pending/confirmed/preparing (lưu cảnh báo)',
      },
    },
  },
  Payment: {
    type: 'object',
    properties: {
      id: idProp,
      sessionId: idProp,
      table: { type: 'object', properties: { id: idProp, code: { type: 'string' } } },
      orderIds: { type: 'array', items: { type: 'string' } },
      currency: { type: 'string', example: 'VND' },
      subtotal: { type: 'number', example: 200000 },
      serviceChargePercent: { type: 'number', example: 5 },
      serviceCharge: { type: 'number', example: 10000 },
      vatPercent: { type: 'number', example: 8 },
      vat: { type: 'number', example: 16800 },
      discount: { type: 'number', example: 6800 },
      discountPercent: {
        type: 'number',
        example: 3,
        description: '% của discount trên tổng trước giảm (total + discount), làm tròn 2 chữ số',
      },
      discountReason: { type: 'string', nullable: true, example: 'Khách quen' },
      total: { type: 'number', example: 220000 },
      method: { type: 'string', enum: PAYMENT_METHODS },
      amountReceived: { type: 'number', example: 300000 },
      change: { type: 'number', example: 80000 },
      note: { type: 'string', nullable: true },
      forced: { type: 'boolean', example: false },
      warnings: { type: 'array', items: { type: 'string' } },
      paidAt: dateTime,
      businessDate: { type: 'string', example: '2026-11-18' },
      cashier: {
        type: 'object',
        properties: { id: idProp, fullName: { type: 'string', nullable: true } },
      },
      status: {
        type: 'string',
        enum: ['completed', 'voided'],
        description: 'voided = đã huỷ (ghi nhầm), không tính vào doanh thu',
      },
      voidedAt: { ...dateTime, nullable: true },
      voidedBy: {
        type: 'object',
        nullable: true,
        properties: { id: idProp, fullName: { type: 'string', nullable: true } },
      },
      voidReason: { type: 'string', nullable: true, example: 'Ghi nhầm phương thức' },
      createdAt: dateTime,
    },
  },
  VoidPaymentBody: {
    type: 'object',
    required: ['reason'],
    properties: {
      reason: {
        type: 'string',
        minLength: 1,
        maxLength: 300,
        example: 'Ghi nhầm tiền mặt, khách chuyển khoản',
      },
      reopenSession: {
        type: 'boolean',
        default: true,
        description:
          'Mở lại phiên (payment_requested, bàn needs_payment) để thu lại. Bàn đã có phiên khác → 409.',
      },
    },
  },
  VoidPaymentResult: {
    type: 'object',
    properties: {
      payment: { $ref: '#/components/schemas/Payment' },
      session: {
        type: 'object',
        nullable: true,
        description: 'null khi reopenSession=false',
        properties: { id: idProp, status: { type: 'string', example: 'payment_requested' } },
      },
      table: {
        nullable: true,
        allOf: [{ $ref: '#/components/schemas/PaymentTableRef' }],
      },
    },
  },
  ClosedSessionInfo: {
    type: 'object',
    properties: {
      id: idProp,
      status: { type: 'string', example: 'closed' },
      closeReason: { type: 'string', enum: ['paid', 'cancelled', 'expired'] },
      closedAt: dateTime,
    },
  },
  PaymentTableRef: tableRef,
  RecordPaymentResult: {
    type: 'object',
    properties: {
      payment: { $ref: '#/components/schemas/Payment' },
      session: { $ref: '#/components/schemas/ClosedSessionInfo' },
      table: { $ref: '#/components/schemas/PaymentTableRef' },
      warnings: { type: 'array', items: { type: 'string' } },
    },
  },
  MoveSessionResult: {
    type: 'object',
    properties: {
      session: {
        type: 'object',
        properties: {
          id: idProp,
          status: { type: 'string', enum: ['open', 'payment_requested'] },
          tableId: idProp,
        },
      },
      fromTable: { $ref: '#/components/schemas/PaymentTableRef' },
      toTable: { $ref: '#/components/schemas/PaymentTableRef' },
    },
  },
  PaymentSummary: {
    type: 'object',
    properties: {
      count: { type: 'integer', example: 12 },
      total: { type: 'number', example: 3450000 },
      byMethod: {
        type: 'object',
        properties: Object.fromEntries(
          PAYMENT_METHODS.map((method) => [
            method,
            {
              type: 'object',
              properties: { count: { type: 'integer' }, total: { type: 'number' } },
            },
          ]),
        ),
      },
    },
  },
  AdminSession: {
    type: 'object',
    description: 'Phiên bàn cho nhân viên (không có sessionToken)',
    properties: {
      id: idProp,
      table: {
        type: 'object',
        nullable: true,
        properties: {
          id: idProp,
          code: { type: 'string', example: 'B08' },
          name: { type: 'string', example: 'Bàn 08' },
        },
      },
      status: { type: 'string', enum: SESSION_STATUSES },
      guestCount: { type: 'integer', nullable: true, example: 4 },
      customerName: { type: 'string', nullable: true, example: 'Anh Minh' },
      note: { type: 'string', nullable: true },
      openedAt: dateTime,
      paymentRequestedAt: { ...dateTime, nullable: true },
      preferredPaymentMethod: { type: 'string', enum: PAYMENT_METHODS, nullable: true },
      closedAt: { ...dateTime, nullable: true },
      closeReason: { type: 'string', enum: ['paid', 'cancelled', 'expired'], nullable: true },
      closedBy: {
        type: 'object',
        nullable: true,
        properties: { id: idProp, fullName: { type: 'string', nullable: true } },
      },
      orderCount: { type: 'integer', example: 3, description: 'Số đơn không bị huỷ' },
      subtotal: {
        type: 'number',
        example: 455000,
        description: 'Tổng tiền món (trước phí phục vụ/VAT) của các đơn không bị huỷ',
      },
    },
  },
  AdminSessionDetail: {
    allOf: [
      { $ref: '#/components/schemas/AdminSession' },
      {
        type: 'object',
        properties: {
          orders: {
            type: 'array',
            description: 'Mọi đơn của phiên (kể cả đơn huỷ), cũ trước',
            items: { $ref: '#/components/schemas/AdminOrder' },
          },
          payment: {
            allOf: [{ $ref: '#/components/schemas/Payment' }],
            nullable: true,
            description: 'Chỉ khi phiên đã thanh toán',
          },
          bill: {
            allOf: [{ $ref: '#/components/schemas/Bill' }],
            nullable: true,
            description: 'Hoá đơn tạm tính — chỉ khi phiên chưa đóng',
          },
        },
      },
    ],
  },
  TableCurrentSession: {
    type: 'object',
    nullable: true,
    description: 'Phiên chưa đóng của bàn (null nếu bàn không có phiên)',
    properties: {
      id: idProp,
      status: { type: 'string', enum: ['open', 'payment_requested'] },
      guestCount: { type: 'integer', nullable: true, example: 4 },
      openedAt: dateTime,
      paymentRequestedAt: { ...dateTime, nullable: true },
      orderCount: { type: 'integer', example: 2, description: 'Số đơn không bị huỷ' },
    },
  },
};
