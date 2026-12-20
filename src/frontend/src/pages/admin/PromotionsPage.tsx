import { useCreateShortcut } from '../../hooks/useCreateShortcut'
import { useEffect, useState } from 'react'
import { listAdminPromotions, updatePromotion } from '../../api/adminPromotions'
import { ApiHttpError, generateIdempotencyKey } from '../../api/client'
import { Button, ConfirmDialog, EmptyState, ErrorState, LoadingSkeleton, Notice, type Column } from '../../components/ui'
import { SEAT_TYPE_LABEL } from '../../components/seat-map/seatVisual'
import { formatShortDate, formatTime, formatVnd } from '../../lib/format'
import { usePageTitle } from '../../lib/pageTitle'
import type { Promotion } from '../../types/api'
import { CatalogueHeader, CatalogueIcon, CatalogueToolbar } from './CatalogueControls'
import PromotionForm from './PromotionForm'

const states = {
  live: { label: 'Đang áp dụng', color: 'text-moss' },
  future: { label: 'Sắp diễn ra', color: 'text-sky-300' },
  expired: { label: 'Đã hết hạn', color: 'text-dust' },
  stopped: { label: 'Đã ngừng', color: 'text-lamp' },
}
const kinds = { FIXED_AMOUNT: 'Số tiền cố định', PERCENTAGE: 'Theo phần trăm' }

function statusOf(p: Promotion, now: number) {
  if (!p.active) return 'stopped'
  if (now < Date.parse(p.startsAt)) return 'future'
  return now >= Date.parse(p.endsAt) ? 'expired' : 'live'
}

function scopeSummary({ conditions: c }: Promotion) {
  const parts = []
  if (c.minimumSubtotal) parts.push('Đơn từ ' + formatVnd(c.minimumSubtotal))
  if (c.movieIds.length) parts.push(c.movieIds.length + ' phim')
  if (c.showtimeIds.length) parts.push(c.showtimeIds.length + ' suất')
  parts.push(...c.seatTypes.map((seat) => SEAT_TYPE_LABEL[seat]))
  return parts.join(', ') || 'Mọi đơn'
}

export default function PromotionsPage() {
  usePageTitle('Quản lý khuyến mãi')
  const [rows, setRows] = useState<Promotion[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [editor, setEditor] = useState<Promotion | 'new' | null>(null)
  const [stop, setStop] = useState<{ row: Promotion; key: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null)

  useCreateShortcut(Boolean(rows), () => setEditor('new'))

  useEffect(() => {
    const controller = new AbortController()
    listAdminPromotions(controller.signal).then(
      (items) => { if (!controller.signal.aborted) setRows(items) },
      () => { if (!controller.signal.aborted) setFailed(true) },
    )
    return () => controller.abort()
  }, [attempt])

  function reload() {
    setRows(null)
    setFailed(false)
    setAttempt((n) => n + 1)
  }

  function saved(row: Promotion, text: string) {
    setRows((old) => old?.some((p) => p.id === row.id)
      ? old.map((p) => p.id === row.id ? row : p)
      : [row, ...(old ?? [])])
    setFeedback({ text })
    setEditor(null)
    setStop(null)
  }

  function conflict() {
    setEditor(null)
    setStop(null)
    setFeedback({ error: true, text: 'Mã vừa được người khác thay đổi. Hãy xem lại dữ liệu mới trước khi tiếp tục.' })
    reload()
  }

  async function deactivate() {
    if (!stop) return
    setBusy(true)
    try {
      const row = await updatePromotion(stop.row.id, { active: false, expectedVersion: stop.row.version }, stop.key)
      saved(row, 'Đã ngừng mã ' + row.code + '.')
    } catch (error) {
      if (error instanceof ApiHttpError && error.body.code === 'VERSION_CONFLICT') conflict()
      else setFeedback({ error: true, text: 'Chưa ngừng được mã. Bạn có thể thử lại.' })
    } finally {
      setBusy(false)
    }
  }

  const [now, setNow] = useState(Date.now)
  const [status, setStatus] = useState('all')
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('')
  useEffect(() => {
    const update = () => setNow(Date.now())
    const timer = window.setInterval(update, 15000)
    window.addEventListener('focus', update)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', update)
    }
  }, [])

  const items = rows ?? []
  const statuses = [
    { value: 'all', label: 'Tất cả', total: items.length },
    ...Object.entries(states).map(([value, { label }]) => ({
      value, label, total: items.filter((p) => statusOf(p, now) === value).length,
    })),
  ]
  const term = query.trim().toLocaleLowerCase('vi')
  const visible = items.filter((p) =>
    (status === 'all' || statusOf(p, now) === status) &&
    (!kind || kinds[p.discountType] === kind) &&
    (p.code + ' ' + p.name).toLocaleLowerCase('vi').includes(term))

  async function copy(code: string) {
    try {
      await navigator.clipboard.writeText(code)
      setFeedback({ text: 'Đã sao chép ' + code + '.' })
    } catch {
      setFeedback({ text: 'Hãy sao chép thủ công mã ' + code + '.', error: true })
    }
  }

  const columns: Column<Promotion>[] = [
    { key: 'code', header: 'Mã khuyến mãi', render: (p) => <>
      <div className="flex items-center gap-1">
        <strong className="break-all">{p.code}</strong>
        <button type="button" title="Sao chép mã" aria-label={'Sao chép mã ' + p.code}
          className="grid size-9 shrink-0 place-items-center text-dust hover:text-lamp" onClick={() => copy(p.code)}>
          <svg width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.8" aria-hidden="true">
            <rect x="8" y="8" width="13" height="13" rx="2" /><path d="M16 5V3H3v13h2" />
          </svg>
        </button>
      </div>
      <p className="wrap-anywhere text-sm text-dust">{p.name}</p>
    </> },
    { key: 'discount', header: 'Mức giảm', tabular: true, render: (p) => <>
      <strong>{p.discountType === 'PERCENTAGE' ? (p.value / 100).toLocaleString('vi-VN') + '%' : formatVnd(p.value)}</strong>
      {p.maxDiscount !== null && <p className="text-caption text-dust">Tối đa {formatVnd(p.maxDiscount)}</p>}
    </> },
    { key: 'period', header: 'Hiệu lực', render: (p) => <div className="text-sm tabular-nums">
      <p>{formatShortDate(p.startsAt)} {formatTime(p.startsAt)}</p>
      <p className="text-dust">đến {formatShortDate(p.endsAt)} {formatTime(p.endsAt)}</p>
    </div> },
    { key: 'scope', header: 'Điều kiện', render: (p) => <span className="text-sm">{scopeSummary(p)}</span> },
    { key: 'status', header: 'Trạng thái', render: (p) => {
      const state = states[statusOf(p, now)]
      return <span className={`inline-flex items-center gap-2 whitespace-nowrap text-sm ${state.color}`}>
        <span className="size-2 rounded-full bg-current" />{state.label}
      </span>
    } },
    { key: 'actions', header: 'Thao tác', align: 'right', render: (p) => <div className="flex justify-end gap-1">
      <button type="button" data-row-action="edit" title="Chỉnh sửa" aria-label={'Chỉnh sửa mã ' + p.code}
        className="grid size-10 place-items-center rounded-control text-dust hover:bg-aisle hover:text-screen"
        onClick={() => { setEditor(p); setFeedback(null) }}><CatalogueIcon name="edit" /></button>
      {p.active && <button type="button" data-row-action="deactivate" title="Ngừng mã" aria-label={'Ngừng mã ' + p.code}
        className="grid size-10 place-items-center rounded-control text-velvet hover:bg-velvet/10" onClick={() => {
          setFeedback(null)
          setStop({ row: p, key: generateIdempotencyKey('promo_stop') })
        }}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="12" cy="12" r="9" /><path d="m6 6 12 12" />
        </svg>
      </button>}
    </div> },
  ]

  return <section className="@container min-w-0 space-y-5">
    <CatalogueHeader title="Quản lý khuyến mãi" shortTitle="Khuyến mãi" count={rows?.length} unit="mã"
      loading={!rows && !failed} onRefresh={reload} createId="promo-create" createLabel="Tạo mã" createDisabled={!rows}
      onCreate={() => { setFeedback(null); setEditor('new') }} />
    {!!rows?.length && <div className="max-sm:[&_#promo-status]:grid max-sm:[&_#promo-status]:grid-cols-5 max-sm:[&_#promo-status]:gap-x-1 max-sm:[&_#promo-status_button]:flex-col max-sm:[&_#promo-status_button]:justify-between max-sm:[&_#promo-status_button]:whitespace-normal max-sm:[&_#promo-status_button]:leading-tight">
      <CatalogueToolbar prefix="promo" statuses={statuses} status={status} onStatus={setStatus}
      searchTerm="mã hoặc tên" query={query} onQuery={setQuery}
      filter={{ name: 'kind', label: 'hình thức', options: Object.values(kinds), value: kind, onChange: setKind }} />
    </div>}
    {feedback && !stop && <Notice tone={feedback.error ? 'error' : 'success'} title={feedback.text} />}
    {editor && <PromotionForm original={editor === 'new' ? undefined : editor} onCancel={() => setEditor(null)}
      onSaved={(row) => saved(row, 'Đã lưu mã ' + row.code + '.')} onConflict={conflict} />}
    {failed ? <ErrorState title="Chưa tải được khuyến mãi" description="Kiểm tra kết nối rồi bấm &quot;Thử lại&quot; để tải lại danh sách." onRetry={reload} /> :
      !rows ? <LoadingSkeleton label="Đang tải khuyến mãi" /> :
      visible.length ? (
        <div className="@min-[56rem]:overflow-hidden @min-[56rem]:rounded-panel @min-[56rem]:border @min-[56rem]:border-aisle">
        <table className="block w-full text-left @min-[56rem]:table @min-[56rem]:rounded-panel @min-[56rem]:bg-wall">
          <caption className="sr-only">Danh sách mã khuyến mãi</caption>
          <thead className="@max-[56rem]:sr-only">
            <tr>{columns.map((col) => <th key={col.key} scope="col"
              className="whitespace-nowrap px-3 py-3 text-sm font-semibold text-dust last:text-right">{col.header}</th>)}</tr>
          </thead>
          <tbody className="block space-y-3 @min-[56rem]:table-row-group">
            {visible.map((p) => <tr key={p.id} data-row-key={p.code}
              className="grid grid-cols-[minmax(0,1fr)_auto] gap-y-3 rounded-panel border border-aisle bg-wall p-4 @min-[56rem]:table-row @min-[56rem]:border-x-0 @min-[56rem]:last:border-b-0">
              {columns.map((col) => {
                const actions = col.key === 'actions'
                const heading = actions || col.key === 'code'
                return <td key={col.key} className={`@min-[56rem]:table-cell @min-[56rem]:px-3 @min-[56rem]:py-3 ${heading
                  ? 'row-start-1 @max-[56rem]:border-b @max-[56rem]:border-aisle @max-[56rem]:pb-3'
                  : 'col-span-full flex justify-between gap-2 @max-[56rem]:text-right'} ${actions ? 'col-start-2' : ''}`}>
                  {!heading && <span aria-hidden="true" className="shrink-0 text-sm text-dust @min-[56rem]:hidden">{col.header}</span>}
                  <div className={col.tabular ? 'tabular-nums' : ''}>{col.render(p)}</div>
                </td>
              })}
            </tr>)}
          </tbody>
        </table>
        </div>
      ) : rows.length ? <div className="space-y-3 py-8 text-center">
        <p>Không tìm thấy mã phù hợp.</p>
        <Button variant="secondary" onClick={() => { setStatus('all'); setKind(''); setQuery('') }}>Xóa bộ lọc</Button>
      </div> :
      <EmptyState illustration="promotion" title="Chưa có mã khuyến mãi" description="Chọn Tạo mã để thiết lập chương trình đầu tiên." />}
    <ConfirmDialog confirmId="promotion-deactivate-confirm" cancelId="promotion-deactivate-cancel" open={!!stop} title={'Ngừng mã ' + (stop?.row.code ?? '') + '?'} busy={busy}
      description={<><p>Các đơn đã dùng mã giữ nguyên. Đơn mới sẽ không thể áp dụng mã này.</p>
        {stop && feedback?.error && <p role="alert" className="mt-2">{feedback.text}</p>}</>}
      confirmLabel="Ngừng mã" confirmVariant="danger" onCancel={() => { setStop(null); setFeedback(null) }} onConfirm={deactivate} />
  </section>
}
