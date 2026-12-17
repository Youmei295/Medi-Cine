import { useCreateShortcut } from '../../hooks/useCreateShortcut'
import { useEffect, useState } from 'react'
import { listAdminPromotions, updatePromotion } from '../../api/adminPromotions'
import { ApiHttpError, generateIdempotencyKey } from '../../api/client'
import { Button, ConfirmDialog, DataTable, EmptyState, ErrorState, LoadingSkeleton, Notice, StatusBadge, type Column } from '../../components/ui'
import { SEAT_TYPE_LABEL } from '../../components/seat-map/seatVisual'
import { formatDate, formatTime, formatVnd } from '../../lib/format'
import { usePageTitle } from '../../lib/pageTitle'
import type { Promotion } from '../../types/api'
import PromotionForm from './PromotionForm'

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

  const columns: Column<Promotion>[] = [
    { key: 'code', header: 'Mã khuyến mãi', render: (p) => <><strong className="break-all">{p.code}</strong><p className="text-dust">{p.name}</p></> },
    { key: 'discount', header: 'Mức giảm', tabular: true, nowrap: true, render: (p) => <>
      {p.discountType === 'PERCENTAGE' ? (p.value / 100).toLocaleString('vi-VN') + '%' : formatVnd(p.value)}
      {p.maxDiscount !== null && <p className="text-caption text-dust">Tối đa {formatVnd(p.maxDiscount)}</p>}
    </> },
    { key: 'period', header: 'Hiệu lực', render: (p) => <>{formatDate(p.startsAt)} {formatTime(p.startsAt)}<p>đến {formatDate(p.endsAt)} {formatTime(p.endsAt)}</p></> },
    { key: 'scope', header: 'Điều kiện', render: scopeSummary },
    { key: 'status', header: 'Trạng thái', nowrap: true, render: (p) => (
      <StatusBadge status={p.active ? 'ACTIVE' : 'INACTIVE'} className="whitespace-nowrap" />
    ) },
    { key: 'actions', header: 'Thao tác', nowrap: true, render: (p) => <div className="flex gap-2">
      <Button data-row-action="edit" variant="secondary" size="sm" aria-label={'Chỉnh sửa mã ' + p.code} onClick={() => { setEditor(p); setFeedback(null) }}>Chỉnh sửa</Button>
      {p.active && <Button data-row-action="deactivate" variant="danger" size="sm" aria-label={'Ngừng mã ' + p.code} onClick={() => {
        setFeedback(null)
        setStop({ row: p, key: generateIdempotencyKey('promo_stop') })
      }}>Ngừng</Button>}
    </div> },
  ]

  return <section className="min-w-0 space-y-5">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="display-wide text-step-3 font-bold">Quản lý khuyến mãi</h1>
      {rows && <Button id="promo-create" onClick={() => { setFeedback(null); setEditor('new') }}>Tạo mã</Button>}
    </header>
    {feedback && !stop && <Notice tone={feedback.error ? 'error' : 'success'} title={feedback.text} />}
    {editor && <PromotionForm original={editor === 'new' ? undefined : editor} onCancel={() => setEditor(null)}
      onSaved={(row) => saved(row, 'Đã lưu mã ' + row.code + '.')} onConflict={conflict} />}
    {failed ? <ErrorState title="Chưa tải được khuyến mãi" description="Kiểm tra kết nối rồi bấm &quot;Thử lại&quot; để tải lại danh sách." onRetry={reload} /> :
      !rows ? <LoadingSkeleton label="Đang tải khuyến mãi" /> :
      rows.length ? <DataTable columns={columns} rows={rows} rowKey={(row) => row.id} dataRowKey={(row) => row.code} caption="Danh sách mã khuyến mãi" /> :
      <EmptyState illustration="promotion" title="Chưa có mã khuyến mãi" description="Chọn Tạo mã để thiết lập chương trình đầu tiên." />}
    <ConfirmDialog confirmId="promotion-deactivate-confirm" cancelId="promotion-deactivate-cancel" open={!!stop} title={'Ngừng mã ' + (stop?.row.code ?? '') + '?'} busy={busy}
      description={<><p>Các đơn đã dùng mã giữ nguyên. Đơn mới sẽ không thể áp dụng mã này.</p>
        {stop && feedback?.error && <p role="alert" className="mt-2">{feedback.text}</p>}</>}
      confirmLabel="Ngừng mã" confirmVariant="danger" onCancel={() => { setStop(null); setFeedback(null) }} onConfirm={deactivate} />
  </section>
}
