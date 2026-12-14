import { useEffect, useRef, useState, type FormEvent } from 'react'
import { collectPages, createPromotion, getAdminPromotion, updatePromotion, type PromotionInput } from '../../api/adminPromotions'
import { listAdminMoviesApi } from '../../api/adminMovies'
import { listAdminRoomsApi } from '../../api/adminRooms'
import { listAdminShowtimesApi } from '../../api/adminShowtimes'
import { ApiHttpError, generateIdempotencyKey } from '../../api/client'
import { Button, ConfirmDialog, ErrorState, Field, Input, LoadingSkeleton, Notice, Panel, Select } from '../../components/ui'
import { SEAT_TYPE_LABEL } from '../../components/seat-map/seatVisual'
import { formatDate, formatTime } from '../../lib/format'
import type { AdminRoom, DiscountType, Movie, Promotion, SeatType, Showtime } from '../../types/api'

interface Props {
  original?: Promotion
  onSaved: (row: Promotion) => void
  onConflict: () => void
  onCancel: () => void
}

interface References {
  promotion?: Promotion
  movies: Movie[]
  rooms: AdminRoom[]
  showtimes: Showtime[]
}

export default function PromotionForm(props: Props) {
  const [data, setData] = useState<References | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const id = props.original?.id
  useEffect(() => {
    const controller = new AbortController()
    const load = async () => {
      const [movies, rooms, showtimes, promotion] = await Promise.all([
        collectPages((cursor) => listAdminMoviesApi({ limit: 100, cursor }, controller.signal)),
        collectPages((cursor) => listAdminRoomsApi({ limit: 100, cursor }, controller.signal)),
        collectPages((cursor) => listAdminShowtimesApi({ limit: 100, cursor }, controller.signal)),
        id ? getAdminPromotion(id) : undefined,
      ])
      if (!controller.signal.aborted) setData({ movies, rooms, showtimes, promotion })
    }
    load().catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [id, attempt])

  if (failed) return <ErrorState title="Chưa tải được biểu mẫu" description="Kiểm tra kết nối rồi tải lại."
    onRetry={() => { setFailed(false); setAttempt((n) => n + 1) }}
    secondaryAction={<Button variant="secondary" onClick={props.onCancel}>Quay lại</Button>} />
  return data ? <Editor {...props} data={data} /> : <LoadingSkeleton label="Đang tải biểu mẫu" />
}

const maxMoney = 9_000_000_000_000
const seats = Object.keys(SEAT_TYPE_LABEL) as SeatType[]

function vietnamTime(iso?: string) {
  if (!iso) return ''
  return new Date(Date.parse(iso) + 7 * 3600000).toISOString().slice(0, 23)
}

type Errors = Record<string, string>
type Choice = { id: string; label: string }

function Choices({ name, title, options, selected, error }: {
  name: string; title: string; options: Choice[]; selected: string[]; error?: string
}) {
  const missing = selected.filter((id) => !options.some((option) => option.id === id))
  return <fieldset className="min-w-0 space-y-2" aria-describedby={error ? name + '-error' : undefined}>
    <legend className="font-semibold">{title}</legend>
    <div className="max-h-48 space-y-1 overflow-y-auto">
      {[...options, ...missing.map((id) => ({ id, label: 'Mục đã chọn trước đây, nay không còn trong danh sách' }))].map(({ id, label }) =>
        <label key={id} className="flex items-center gap-2 py-1">
          <input data-option-label={label} type="checkbox" name={name} value={id} defaultChecked={selected.includes(id)} />{label}
        </label>)}
      {!options.length && !missing.length && <p className="text-dust">Chưa có dữ liệu</p>}
    </div>
    {error && <p id={name + '-error'} className="text-velvet">{error}</p>}
  </fieldset>
}

function Editor({ data, onCancel, onSaved, onConflict }: Props & { data: References }) {
  const original = data.promotion
  const [discountType, setDiscountType] = useState<DiscountType>(original?.discountType ?? 'FIXED_AMOUNT')
  const [errors, setErrors] = useState<Errors>({})
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState<PromotionInput | null>(null)
  const [busy, setBusy] = useState(false)
  const last = useRef({ payload: '', key: '' })
  const summary = useRef<HTMLDivElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => { title.current?.focus() }, [])

  function report(text: string, fields: Errors = {}) {
    setErrors(fields)
    setMessage(text)
    requestAnimationFrame(() => summary.current?.focus())
  }

  async function save(input: PromotionInput) {
    setPending(null)
    setBusy(true)
    setMessage('')
    setErrors({})
    const payload = JSON.stringify(input)
    if (last.current.payload !== payload) last.current = { payload, key: generateIdempotencyKey('promotion') }
    try {
      const saved = original
        ? await updatePromotion(original.id, { ...input, expectedVersion: original.version }, last.current.key)
        : await createPromotion(input, last.current.key)
      onSaved(saved)
    } catch (error) {
      const body = error instanceof ApiHttpError ? error.body : undefined
      if (body?.code === 'VERSION_CONFLICT') onConflict()
      else if (body?.code === 'PROMOTION_CODE_DUPLICATE') report('Mã khuyến mãi đã tồn tại.', { code: 'Hãy chọn mã khác.' })
      else if (body?.code === 'INVALID_REFERENCE' || body?.code === 'VALIDATION_ERROR') {
        const reason = body.code === 'INVALID_REFERENCE' ? 'Lựa chọn không còn hợp lệ.' : 'Giá trị chưa hợp lệ.'
        report('Kiểm tra lại thông tin khuyến mãi.', Object.fromEntries(body.details.map((d) => [d.field, reason])))
      } else {
        if (body?.code === 'IDEMPOTENCY_KEY_REUSED') last.current.payload = ''
        report('Chưa lưu được khuyến mãi. Kiểm tra kết nối rồi bấm "Lưu khuyến mãi" lần nữa.')
      }
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const read = (name: string) => String(form.get(name) ?? '').trim()
    const selected = (name: string) => form.getAll(name).map(String)
    const fields: Errors = {}
    const code = read('code')
    const name = read('name')
    if (!/^[A-Z0-9_-]{1,40}$/.test(code)) fields.code = 'Nhập 1–40 chữ in hoa, chữ số, dấu gạch ngang hoặc gạch dưới.'
    if (!name || [...name].length > 100) fields.name = 'Nhập tên từ 1 đến 100 ký tự.'
    const starts = Date.parse(read('startsAt') + '+07:00')
    const ends = Date.parse(read('endsAt') + '+07:00')
    if (!Number.isFinite(starts)) fields.startsAt = 'Chọn thời điểm bắt đầu.'
    if (!Number.isFinite(ends) || ends <= starts) fields.endsAt = 'Thời điểm kết thúc phải sau thời điểm bắt đầu.'
    const percent = discountType === 'PERCENTAGE'
    const raw = read('value')
    const value = percent ? Math.round(Number(raw) * 100) : Number(raw)
    if (!Number.isSafeInteger(value) || value < 1 || value > (percent ? 10000 : maxMoney) ||
      (percent && !/^\d+(\.\d{1,2})?$/.test(raw))) fields.value = percent
        ? 'Nhập từ 0,01 đến 100%, tối đa hai chữ số thập phân.' : 'Nhập số tiền nguyên dương trong giới hạn 9.000 tỷ đồng.'
    const cap = read('maxDiscount') === '' ? null : Number(read('maxDiscount'))
    if ((percent && cap === null) || (cap !== null && (!Number.isSafeInteger(cap) || cap < (percent ? 1 : 0) || cap > maxMoney))) {
      fields.maxDiscount = 'Kiểm tra số tiền giảm tối đa; mã phần trăm cần mức trần lớn hơn 0.'
    }
    const minimumSubtotal = Number(read('minimumSubtotal'))
    if (!Number.isSafeInteger(minimumSubtotal) || minimumSubtotal < 0 || minimumSubtotal > maxMoney) fields['conditions.minimumSubtotal'] = 'Nhập số tiền nguyên từ 0 đến 9.000 tỷ đồng.'
    const movieIds = selected('movieIds')
    const showtimeIds = selected('showtimeIds')
    if (movieIds.length > 100) fields['conditions.movieIds'] = 'Chọn tối đa 100 phim.'
    if (showtimeIds.length > 100) fields['conditions.showtimeIds'] = 'Chọn tối đa 100 suất.'
    if (Object.keys(fields).length) return report('Kiểm tra các trường được đánh dấu bên dưới.', fields)
    const input: PromotionInput = {
      code, name, startsAt: new Date(starts).toISOString(), endsAt: new Date(ends).toISOString(),
      active: original?.active ?? true, discountType, value, maxDiscount: cap,
      conditions: { minimumSubtotal, movieIds, showtimeIds, seatTypes: selected('seatTypes') as SeatType[] },
    }
    if (original) setPending(input)
    else void save(input)
  }

  const movies = data.movies.map((m) => ({ id: m.id, label: m.title }))
  const movieNames = new Map(movies.map((m) => [m.id, m.label]))
  const roomNames = new Map(data.rooms.map((room) => [room.id, room.name]))
  // Show room names, never raw UUIDs; join with commas (DESIGN.md: no middle-dot strings).
  const showtimes = data.showtimes.map((s) => ({ id: s.id, label:
    `${movieNames.get(s.movieId) ?? 'Phim không rõ'}, ${formatTime(s.startsAt)} ${formatDate(s.startsAt)}, ${roomNames.get(s.roomId) ?? 'phòng không rõ'} (${s.format})`,
  }))
  return <Panel>
    <h2 ref={title} tabIndex={-1} className="display-wide text-step-2 font-bold">{original ? 'Sửa khuyến mãi' : 'Tạo khuyến mãi'}</h2>
    <form noValidate onSubmit={submit} className="mt-5 space-y-5">
      {message && <div ref={summary} tabIndex={-1}><Notice title={message} /></div>}
      <fieldset disabled={busy} className="grid gap-4 sm:grid-cols-2">
        <Field id="promo-code" label="Mã khuyến mãi" required error={errors.code}><Input name="code" defaultValue={original?.code} required /></Field>
        <Field id="promo-name" label="Tên chương trình" required error={errors.name}><Input name="name" defaultValue={original?.name} required /></Field>
        <Field id="promo-start" label="Bắt đầu (giờ Việt Nam)" required error={errors.startsAt}><Input type="datetime-local" step="any" name="startsAt" defaultValue={vietnamTime(original?.startsAt)} required /></Field>
        <Field id="promo-end" label="Kết thúc (giờ Việt Nam)" required error={errors.endsAt}><Input type="datetime-local" step="any" name="endsAt" defaultValue={vietnamTime(original?.endsAt)} required /></Field>
        <Field id="promo-type" label="Cách giảm giá"><Select name="discountType" value={discountType} onChange={(e) => setDiscountType(e.target.value as DiscountType)}>
          <option value="FIXED_AMOUNT">Số tiền cố định</option><option value="PERCENTAGE">Theo phần trăm</option>
        </Select></Field>
        <Field id="promo-value" label={discountType === 'PERCENTAGE' ? 'Mức giảm (%)' : 'Mức giảm (₫)'} required error={errors.value}>
          <Input key={discountType} type="number" step={discountType === 'PERCENTAGE' ? '0.01' : '1'} name="value"
            defaultValue={original?.discountType === discountType ? original.value / (discountType === 'PERCENTAGE' ? 100 : 1) : ''} required />
        </Field>
        <Field id="promo-cap" label="Giảm tối đa (₫)" required={discountType === 'PERCENTAGE'} error={errors.maxDiscount}>
          <Input type="number" name="maxDiscount" defaultValue={original?.maxDiscount ?? ''} required={discountType === 'PERCENTAGE'} />
        </Field>
        <Field id="promo-min" label="Giá trị đơn tối thiểu (₫)" error={errors['conditions.minimumSubtotal']}>
          <Input type="number" name="minimumSubtotal" defaultValue={original?.conditions.minimumSubtotal ?? 0} />
        </Field>
      </fieldset>
      <fieldset disabled={busy} className="space-y-4">
        <legend className="font-semibold">Phạm vi áp dụng</legend>
        <p className="text-dust">Để trống từng nhóm để áp dụng cho tất cả lựa chọn trong nhóm đó.</p>
        <Choices title="Phim" name="movieIds" options={movies} selected={original?.conditions.movieIds ?? []} error={errors['conditions.movieIds']} />
        <Choices title="Suất chiếu" name="showtimeIds" options={showtimes} selected={original?.conditions.showtimeIds ?? []} error={errors['conditions.showtimeIds']} />
        <Choices title="Loại ghế" name="seatTypes" options={seats.map((id) => ({ id, label: SEAT_TYPE_LABEL[id] }))}
          selected={original?.conditions.seatTypes ?? []} error={errors['conditions.seatTypes']} />
      </fieldset>
      <div className="flex flex-wrap gap-3">
        <Button id="promo-save" type="submit" busy={busy} busyLabel="Đang lưu…">Lưu khuyến mãi</Button>
        <Button id="promo-cancel" variant="secondary" disabled={busy} onClick={onCancel}>Huỷ</Button>
      </div>
    </form>
    <ConfirmDialog confirmId="promotion-edit-confirm" cancelId="promotion-edit-cancel" open={!!pending} title="Lưu thay đổi khuyến mãi?" description="Các đơn đã dùng mã giữ nguyên. Điều kiện mới áp dụng cho lần sử dụng sau."
      confirmLabel="Xác nhận lưu" onCancel={() => setPending(null)} onConfirm={() => { if (pending) void save(pending) }} />
  </Panel>
}
