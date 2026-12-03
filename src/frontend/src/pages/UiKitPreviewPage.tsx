import { useId, useState } from 'react'
import {
  Button,
  ConfirmDialog,
  CursorPagination,
  DataTable,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingSkeleton,
  Notice,
  Panel,
  Select,
  StatusBadge,
  Textarea,
  type Column,
  type KnownStatus,
} from '../components/ui'
import { formatVnd } from '../lib/format'
import { usePageTitle } from '../lib/pageTitle'

interface SampleRow {
  id: string
  title: string
  status: KnownStatus
  seats: number
  amount: number
}

const SAMPLE_ROWS: SampleRow[] = [
  { id: 'BK-7F3K2', title: 'Bò Sữa Bay · 19:30 Phòng 1', status: 'SUCCESS', seats: 2, amount: 247_500 },
  { id: 'BK-9M2P4', title: 'Đấu Trường Sinh Tử · 21:00 IMAX', status: 'PENDING', seats: 3, amount: 360_000 },
  { id: 'BK-4C8N1', title: 'Vượt Kỷ Băng Hà · 14:30 Phòng 2', status: 'EXPIRED', seats: 1, amount: 75_000 },
]

const ALL_STATUSES: KnownStatus[] = [
  'PENDING',
  'SUCCESS',
  'FAILED',
  'EXPIRED',
  'UNUSED',
  'USED',
  'CANCELLED',
  'VALID',
  'INVALID',
  'ACTIVE',
  'INACTIVE',
  'DRAFT',
  'COMPLETED',
  'NOW_SHOWING',
  'COMING_SOON',
]

/**
 * Visual review page for the shared UI primitives kit (/dev/ui-kit).
 * Helps the team verify tokens, contrast, spacing and components before building all 15+ screens.
 */
export default function UiKitPreviewPage() {
  usePageTitle('Bộ thành phần giao diện dùng chung')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [sampleName, setSampleName] = useState('Phòng chiếu IMAX 01')
  const [sampleError, setSampleError] = useState('Tên phòng đã tồn tại trong hệ thống.')
  const nameId = useId()
  const formatId = useId()
  const noteId = useId()

  const columns: Column<SampleRow>[] = [
    { key: 'id', header: 'Mã đơn', tabular: true, render: (r) => <span className="font-semibold">{r.id}</span> },
    { key: 'title', header: 'Suất chiếu', render: (r) => r.title },
    { key: 'status', header: 'Trạng thái', render: (r) => <StatusBadge status={r.status} /> },
    { key: 'seats', header: 'Số ghế', align: 'right', tabular: true, render: (r) => r.seats },
    { key: 'amount', header: 'Thành tiền', align: 'right', tabular: true, render: (r) => formatVnd(r.amount) },
  ]

  return (
    <div className="mx-auto grid max-w-content gap-10 px-4 py-10 sm:px-6">
      <header>
        <h1 className="display-wide text-step-4 font-extrabold">Bộ thành phần giao diện dùng chung</h1>
        <p className="mt-2 max-w-prose text-dust">
          Trang kiểm tra nhanh các thành phần trong <code className="text-screen">src/components/ui/</code> theo bảng màu
          Phòng chiếu (DESIGN.md) để cả 3 thành viên giữ giao diện đồng bộ.
        </p>
      </header>

      <section className="grid gap-4">
        <h2 className="display-wide text-step-2 font-bold">1. Nút bấm (Button)</h2>
        <Panel className="flex flex-wrap items-center gap-3">
          <Button variant="primary">Lưu thay đổi</Button>
          <Button variant="secondary">Quay lại</Button>
          <Button variant="danger">Huỷ suất chiếu</Button>
          <Button variant="ghost">Bỏ qua</Button>
          <Button variant="primary" disabled>
            Đang khoá
          </Button>
          <Button variant="primary" busy busyLabel="Đang xử lý…">
            Xác nhận
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setDialogOpen(true)}>
            Mở hộp thoại xác nhận
          </Button>
        </Panel>
      </section>

      <section className="grid gap-4">
        <h2 className="display-wide text-step-2 font-bold">2. Nhãn trạng thái (StatusBadge — icon + chữ)</h2>
        <Panel className="flex flex-wrap gap-2.5">
          {ALL_STATUSES.map((st) => (
            <StatusBadge key={st} status={st} />
          ))}
        </Panel>
      </section>

      <section className="grid gap-4">
        <h2 className="display-wide text-step-2 font-bold">3. Biểu mẫu (Field, Input, Select, Textarea)</h2>
        <Panel className="grid gap-5 sm:grid-cols-2">
          <Field id={nameId} label="Tên phòng chiếu" required error={sampleError || undefined}>
            <Input
              value={sampleName}
              onChange={(e) => {
                setSampleName(e.target.value)
                setSampleError('')
              }}
            />
          </Field>
          <Field id={formatId} label="Định dạng chiếu" hint="Khớp danh mục phòng của rạp.">
            <Select defaultValue="IMAX">
              <option value="2D">2D tiêu chuẩn</option>
              <option value="3D">3D</option>
              <option value="IMAX">IMAX</option>
            </Select>
          </Field>
          <div className="sm:col-span-2">
            <Field id={noteId} label="Ghi chú nội bộ">
              <Textarea placeholder="Nhập ghi chú nếu có…" />
            </Field>
          </div>
        </Panel>
      </section>

      <section className="grid gap-4">
        <h2 className="display-wide text-step-2 font-bold">4. Hộp thông báo (Notice)</h2>
        <div className="grid gap-3 md:grid-cols-2">
          <Notice tone="error" title="Không thể giữ ghế G5">
            Ghế G5 vừa được khách khác chọn. Mời bạn chọn ghế trống khác trên sơ đồ.
          </Notice>
          <Notice tone="warning" title="Suất chiếu đang có 12 ghế đã bán">
            Huỷ suất chiếu sẽ đóng bán vé ngay và xếp hàng hoàn tiền cho khách đã thanh toán.
          </Notice>
          <Notice tone="success" title="Vé hợp lệ — Có thể vào rạp">
            Ghế D8 (VIP) · Bò Sữa Bay · 19:30 Phòng 1.
          </Notice>
          <Notice tone="info" title="Đang phát hành vé điện tử">
            Hệ thống sẽ tự kiểm tra lại sau 3 giây.
          </Notice>
        </div>
      </section>

      <section className="grid gap-4">
        <h2 className="display-wide text-step-2 font-bold">5. Bảng dữ liệu & phân trang cursor (DataTable)</h2>
        <div>
          <DataTable columns={columns} rows={SAMPLE_ROWS} rowKey={(r) => r.id} caption="Danh sách đơn mẫu" />
          <CursorPagination hasMore loading={false} onLoadMore={() => undefined} />
        </div>
      </section>

      <section className="grid gap-4">
        <h2 className="display-wide text-step-2 font-bold">6. Trạng thái tải, rỗng và lỗi (StateViews)</h2>
        <div className="grid gap-4 lg:grid-cols-3">
          <LoadingSkeleton rows={2} />
          <EmptyState title="Chưa có dữ liệu" description="Chưa có bản ghi nào khớp bộ lọc hiện tại." />
          <ErrorState title="Không tải được dữ liệu" description="Máy chủ chưa phản hồi. Kiểm tra kết nối rồi thử lại." onRetry={() => undefined} />
        </div>
      </section>

      <ConfirmDialog
        open={dialogOpen}
        title="Huỷ suất chiếu này?"
        description="Suất 19:30 Phòng 1 hiện có 2 ghế đang giữ và 10 vé đã thanh toán. Thao tác này không thể hoàn tác."
        cancelLabel="Ở lại trang này"
        confirmLabel="Xác nhận huỷ suất"
        confirmVariant="danger"
        onCancel={() => setDialogOpen(false)}
        onConfirm={() => setDialogOpen(false)}
      />
    </div>
  )
}
