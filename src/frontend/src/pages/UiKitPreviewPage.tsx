import { useId, useState, type ReactNode } from 'react'
import {
  Button,
  ConfirmDialog,
  CursorPagination,
  DataTable,
  EmptyIllustration,
  EmptyState,
  ErrorState,
  Field,
  Icon,
  Input,
  LoadingSkeleton,
  Logo,
  Notice,
  Panel,
  Select,
  StatusBadge,
  Textarea,
  type Column,
  type EmptyKind,
  type IconName,
  type KnownStatus,
  type NoticeTone,
} from '../components/ui'
import { formatVnd } from '../lib/format'
import { usePageTitle } from '../lib/pageTitle'

const EMPTY_KINDS: EmptyKind[] = ['tickets', 'seats', 'film', 'search', 'schedule', 'reviews', 'bell', 'promotion']
const ICON_NAMES: IconName[] = ['overview', 'film', 'room', 'calendar', 'price', 'promotion', 'report', 'scan', 'ticket', 'seat', 'money', 'chart']

interface SampleRow {
  id: string
  title: string
  status: KnownStatus
  seats: number
  amount: number
}

const SAMPLE_ROWS: SampleRow[] = [
  { id: 'BK-7F3K2', title: 'Bò Sữa Bay, 19:30 tại Phòng 1', status: 'SUCCESS', seats: 2, amount: 247_500 },
  { id: 'BK-9M2P4', title: 'Đấu Trường Sinh Tử, 21:00 tại phòng IMAX', status: 'PENDING', seats: 3, amount: 360_000 },
  { id: 'BK-4C8N1', title: 'Vượt Kỷ Băng Hà, 14:30 tại Phòng 2', status: 'EXPIRED', seats: 1, amount: 75_000 },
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

const NOTICE_SAMPLES: { tone: NoticeTone; title: string; detail: string }[] = [
  { tone: 'error', title: 'Không thể giữ ghế G5', detail: 'Ghế G5 vừa được khách khác chọn. Mời bạn chọn ghế trống khác trên sơ đồ.' },
  { tone: 'warning', title: 'Suất chiếu đang có 12 ghế đã bán', detail: 'Khi huỷ suất chiếu, rạp sẽ hoàn tiền cho khách đã thanh toán.' },
  { tone: 'success', title: 'Đã thanh toán vé', detail: `Bạn đã thanh toán ${formatVnd(247_500)} cho hai vé phim Bò Sữa Bay.` },
  { tone: 'info', title: 'Đang phát hành vé điện tử', detail: 'Vé sẽ xuất hiện trong lịch sử đặt vé khi phát hành xong.' },
]

function SurfacePair({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <section className="min-w-0 space-y-4 bg-house p-4 sm:p-6">
        <h3 className="font-semibold text-screen">Nền trang</h3>
        {children}
      </section>
      <section className="min-w-0 space-y-4 bg-wall p-4 sm:p-6">
        <h3 className="font-semibold text-screen">Nền bảng điều khiển</h3>
        {children}
      </section>
    </div>
  )
}

function FieldSamples() {
  const nameId = useId()
  const formatId = useId()
  const noteId = useId()
  const prefixId = useId()
  const [name, setName] = useState('Phòng IMAX 01')
  const [format, setFormat] = useState('IMAX')
  const [note, setNote] = useState('')
  return (
    <div className="grid gap-5">
      <p id={prefixId} className="text-caption text-dust">Rạp đã có một phòng IMAX.</p>
      <Field id={`${nameId}-field`} label="Tên phòng chiếu" required hint="Dùng tên phòng in trên vé." error={name === 'Phòng IMAX 01' ? 'Tên phòng đã tồn tại.' : undefined}>
        <Input id={nameId} aria-describedby={`${prefixId} ${nameId}-hint ${nameId}-error`} value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
      <Field id={formatId} label="Định dạng chiếu" hint="Chọn định dạng mà phòng hỗ trợ." error={format === 'IMAX' ? 'Suất chiếu mẫu chỉ còn phòng 2D.' : undefined}>
        <Select required value={format} onChange={(event) => setFormat(event.target.value)}>
          <option value="2D">2D tiêu chuẩn</option>
          <option value="3D">3D</option>
          <option value="IMAX">IMAX</option>
        </Select>
      </Field>
      <Field id={noteId} label="Lý do đổi phòng" required hint="Ghi lý do để nhân viên đối chiếu." error={note.trim().length < 10 ? 'Nhập ít nhất 10 ký tự.' : undefined}>
        <Textarea value={note} onChange={(event) => setNote(event.target.value)} />
      </Field>
    </div>
  )
}

/** Visual review page for the shared UI primitives kit (/dev/ui-kit). */
export default function UiKitPreviewPage() {
  usePageTitle('Bộ thành phần giao diện dùng chung')
  const [dialogOpen, setDialogOpen] = useState(false)

  const columns: Column<SampleRow>[] = [
    { key: 'id', header: 'Mã đơn', tabular: true, render: (r) => <span className="font-semibold">{r.id}</span> },
    { key: 'title', header: 'Suất chiếu', render: (r) => r.title },
    { key: 'status', header: 'Trạng thái', render: (r) => <StatusBadge status={r.status} /> },
    { key: 'seats', header: 'Số ghế', align: 'right', tabular: true, render: (r) => r.seats },
    { key: 'amount', header: 'Thành tiền', align: 'right', tabular: true, render: (r) => formatVnd(r.amount) },
  ]

  return (
    <div className="mx-auto grid max-w-content grid-cols-1 gap-10 px-4 py-10 wrap-anywhere sm:px-6">
      <header>
        <h1 className="display-wide text-step-3 font-extrabold sm:text-step-4">Bộ thành phần giao diện dùng chung</h1>
      </header>

      <section className="grid grid-cols-1 gap-4">
        <h2 className="display-wide text-step-2 font-bold">Nút bấm</h2>
        <Panel className="flex flex-wrap items-center gap-3 [&>button]:min-w-0 [&>button]:max-w-full">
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

      <section className="grid grid-cols-1 gap-4">
        <h2 className="display-wide text-step-2 font-bold">Nhãn trạng thái</h2>
        <SurfacePair>
          <div className="flex flex-wrap gap-2.5">
            {ALL_STATUSES.map((status) => <StatusBadge key={status} status={status} />)}
          </div>
        </SurfacePair>
      </section>

      <section className="grid grid-cols-1 gap-4">
        <h2 className="display-wide text-step-2 font-bold">Biểu mẫu</h2>
        <SurfacePair><FieldSamples /></SurfacePair>
      </section>

      <section className="grid grid-cols-1 gap-4">
        <h2 className="display-wide text-step-2 font-bold">Thông báo</h2>
        <SurfacePair>
          {NOTICE_SAMPLES.map(({ tone, title, detail }) => (
            <div key={tone} className="grid gap-2">
              <Notice tone={tone} title={title} />
              <Notice tone={tone} title={title} action={tone === 'warning' && (
                <Button variant="secondary" size="sm" onClick={() => setDialogOpen(true)}>Xem thông tin suất chiếu</Button>
              )}>
                {detail}
              </Notice>
            </div>
          ))}
        </SurfacePair>
      </section>

      <section className="grid grid-cols-1 gap-4">
        <h2 className="display-wide text-step-2 font-bold">Bảng dữ liệu và phân trang</h2>
        <div>
          <DataTable columns={columns} rows={SAMPLE_ROWS} rowKey={(r) => r.id} caption="Danh sách đơn mẫu" />
          <CursorPagination hasMore loading={false} onLoadMore={() => undefined} />
        </div>
      </section>

      <section className="grid grid-cols-1 gap-4">
        <h2 className="display-wide text-step-2 font-bold">Trạng thái tải, rỗng và lỗi</h2>
        <SurfacePair>
          <h4 className="text-caption font-semibold text-dust">Danh sách suất chiếu</h4>
          <LoadingSkeleton rows={2} label="Đang tải danh sách suất chiếu" />
          <h4 className="text-caption font-semibold text-dust">Thẻ phim</h4>
          <LoadingSkeleton layout="cards" rows={2} label="Đang tải thẻ phim" />
          <h4 className="text-caption font-semibold text-dust">Tóm tắt phim</h4>
          <LoadingSkeleton layout="text" rows={3} label="Đang tải tóm tắt phim" />
          <EmptyState title="Chưa có suất chiếu" description="Thử chọn ngày chiếu khác." />
          <ErrorState title="Không tải được suất chiếu" description="Máy chủ chưa phản hồi. Kiểm tra kết nối rồi thử lại." onRetry={() => undefined} />
        </SurfacePair>
      </section>

      <section className="grid grid-cols-1 gap-4">
        <h2 className="display-wide text-step-2 font-bold">Hình minh hoạ và biểu tượng</h2>
        <ul className="flex flex-wrap gap-6">
          {EMPTY_KINDS.map((kind) => (
            <li key={kind} className="grid justify-items-center gap-2 text-caption text-dust">
              <EmptyIllustration kind={kind} />
              {kind}
            </li>
          ))}
        </ul>
        <ul className="flex flex-wrap gap-5">
          {ICON_NAMES.map((name) => (
            <li key={name} className="grid justify-items-center gap-1.5 text-caption text-dust">
              <span className="grid size-10 place-items-center rounded-control bg-raised text-screen"><Icon name={name} /></span>
              {name}
            </li>
          ))}
        </ul>
        <ul className="display-wide flex flex-wrap items-end gap-10 text-step-3 font-extrabold tracking-tight">
          <li><Logo markClassName="h-12" christmas={false} /></li>
          <li><Logo markClassName="h-12" christmas /></li>
        </ul>
      </section>

      <ConfirmDialog
        open={dialogOpen}
        title="Huỷ suất chiếu này?"
        description={
          <Notice tone="warning" title="Suất phim Bò Sữa Bay lúc 19:30">
            Phòng 1 có 2 ghế đang giữ và 10 vé đã thanh toán. Vé đã bán sẽ được hoàn tiền khi huỷ suất chiếu.
          </Notice>
        }
        cancelLabel="Ở lại trang này"
        confirmLabel="Xác nhận huỷ suất"
        confirmVariant="danger"
        onCancel={() => setDialogOpen(false)}
        onConfirm={() => setDialogOpen(false)}
      />
    </div>
  )
}
