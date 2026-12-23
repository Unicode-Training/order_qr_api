# Báo cáo cho Frontend: `discountPercent` / `discountAmount` trong các API tính bill

> Phản hồi feedback: "Các API tính bill chưa có `discountPercent`, `discountAmount`, không khớp Figma".
> Kết luận: feedback **đúng**. Backend đã bổ sung, tài liệu chi tiết xem Swagger (`/api-docs`) hoặc `docs/openapi.json`.

## 1. Hai loại giảm giá

| Loại                          | Nguồn                                                   | Ở đâu trong response                          |
| ----------------------------- | ------------------------------------------------------- | --------------------------------------------- |
| **Khuyến mãi theo món**       | `originalPrice` của món trong thực đơn (giá gạch ngang) | Theo **dòng món** + tổng `itemDiscountAmount` |
| **Giảm giá tay khi thu tiền** | Nhân viên nhập `discountAmount` khi tạo thanh toán      | Cấp **hoá đơn** (`Bill`, `Payment`)           |

**Quan trọng:** khuyến mãi theo món **đã nằm sẵn trong `subtotal`** (subtotal tính theo giá bán). Các field mới chỉ để hiển thị — **không trừ thêm** vào tiền phải trả. Tiền phải trả (`total`) không thay đổi so với trước.

## 2. Field mới

### Mỗi dòng món (quote, đơn, `BillItem`)

| Field               | Kiểu            | Ý nghĩa                                                                                    |
| ------------------- | --------------- | ------------------------------------------------------------------------------------------ |
| `originalUnitPrice` | number          | Đơn giá theo giá gốc (giá gốc món + lựa chọn). Không khuyến mãi → bằng `unitPrice`         |
| `discountPercent`   | integer \| null | % giảm của món, cùng cách tính với `discountPercent` ở thực đơn. Không khuyến mãi → `null` |
| `discountAmount`    | number          | Tiền dòng được giảm = (giá gốc − giá bán) × số lượng. Không khuyến mãi → `0`               |

### Tổng (`totals` của đơn, quote, `bill` của phiên hiện tại, `Bill`)

| Field                | Kiểu   | Ý nghĩa                                                             |
| -------------------- | ------ | ------------------------------------------------------------------- |
| `originalSubtotal`   | number | Tổng tiền món theo giá gốc = `subtotal + itemDiscountAmount`        |
| `itemDiscountAmount` | number | Tổng tiền được giảm nhờ khuyến mãi theo món (món đã huỷ không tính) |

### Riêng `Bill` (giảm giá tay)

| Field             | Kiểu   | Ý nghĩa                                                                                         |
| ----------------- | ------ | ----------------------------------------------------------------------------------------------- |
| `discountAmount`  | number | Đã có từ trước. Preview bill luôn = `0` (chỉ có khi thu tiền)                                   |
| `discountPercent` | number | **Mới.** % của `discountAmount` trên `totalBeforeDiscount`, làm tròn 2 chữ số. Không giảm → `0` |

### `Payment`

| Field             | Kiểu   | Ý nghĩa                                                             |
| ----------------- | ------ | ------------------------------------------------------------------- |
| `discount`        | number | Đã có từ trước                                                      |
| `discountPercent` | number | **Mới.** = `discount / (total + discount)` × 100, làm tròn 2 chữ số |

Input khi thu tiền (`POST /admin/sessions/{id}/payments`) **không đổi**: vẫn gửi `discountAmount` (số tiền), chưa nhận `discountPercent` làm input — FE tự quy đổi % → tiền nếu UI cho nhập %.

## 3. Endpoint bị ảnh hưởng (chỉ thêm field, không xoá/đổi field cũ)

Dòng món + tổng:

- `POST /public/orders/quote`
- `POST /public/orders`, `POST /public/orders/{id}/cancel`
- `GET /public/sessions/current` (`bill`), `GET /public/sessions/current/orders`
- `GET /admin/orders`, `GET /admin/orders/board`, `GET /admin/orders/{id}`
- `PATCH /admin/orders/{id}/status`, `PATCH /admin/orders/{id}/items/{itemId}`
- `POST /admin/tables/{id}/orders`, `GET /admin/dashboard/recent-orders`

Bill (dòng món + tổng + `discountPercent`):

- `GET /public/sessions/current/bill`, `POST /public/sessions/current/request-bill`
- `GET /admin/tables/{id}/bill`, `GET /admin/sessions/{id}/bill`, `GET /admin/sessions/{id}`

Payment (`discountPercent`):

- `POST /admin/sessions/{id}/payments`, `GET /admin/payments`, `GET /admin/payments/{id}`, `POST /admin/payments/{id}/void`

## 4. Ví dụ

Cấu hình: VAT 8%, phí phục vụ 5%. Thực đơn: "Bít tết" giá 80.000 (giá gốc 100.000), sốt tiêu đen +10.000; "Trà đá" 5.000 (không khuyến mãi). Đặt 2 bít tết có sốt + 3 trà đá.

`GET /public/sessions/current/bill` (rút gọn):

```json
{
  "items": [
    {
      "name": "Bít tết",
      "quantity": 2,
      "unitPrice": 90000,
      "lineTotal": 180000,
      "originalUnitPrice": 110000,
      "discountPercent": 20,
      "discountAmount": 40000
    },
    {
      "name": "Trà đá",
      "quantity": 3,
      "unitPrice": 5000,
      "lineTotal": 15000,
      "originalUnitPrice": 5000,
      "discountPercent": null,
      "discountAmount": 0
    }
  ],
  "originalSubtotal": 235000,
  "itemDiscountAmount": 40000,
  "subtotal": 195000,
  "serviceCharge": 9750,
  "vatAmount": 16380,
  "totalBeforeDiscount": 221130,
  "discountAmount": 0,
  "discountPercent": 0,
  "total": 221130
}
```

Thu tiền với `discountAmount: 22113` → `Payment`:

```json
{ "discount": 22113, "discountPercent": 10, "total": 199017 }
```

Gợi ý hiển thị: dòng món gạch ngang `originalUnitPrice` khi `discountPercent !== null`; phần tổng hiển thị "Tạm tính (giá gốc)" = `originalSubtotal`, "Khuyến mãi món" = −`itemDiscountAmount`, rồi `subtotal`, phí, VAT, "Giảm giá" = −`discountAmount` (`discountPercent`%), `total`.

## 5. Lưu ý

- **Đơn cũ** (đặt trước khi có tính năng) không lưu giá gốc → coi như không khuyến mãi: `discountPercent: null`, `discountAmount: 0`, `originalSubtotal = subtotal`. Seed demo đã điền bổ sung cho các món demo đang khuyến mãi khi đủ điều kiện.
- Giá gốc được **chụp lúc đặt món**: đổi `originalPrice` trong thực đơn sau đó không làm thay đổi đơn đã đặt.
- Trên DB dùng chung hiện chỉ có 1 món đang khuyến mãi (`bit-tet-than-bo-uc`, 389.000 / 429.000). Muốn test thêm, đặt `originalPrice` cho món qua trang admin.
- Danh sách phiên admin (`GET /admin/sessions`, field `subtotal`) chưa có tổng giảm theo món.
- Số liệu ví dụ khớp với test `tests/itemDiscount.test.ts`.
