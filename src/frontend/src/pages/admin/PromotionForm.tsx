import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { collectPages, createPromotion, getAdminPromotion, updatePromotion, type PromotionInput } from '../../api/adminPromotions'
import { listAdminMoviesApi } from '../../api/adminMovies'
import { listAdminRoomsApi } from '../../api/adminRooms'
import { listAdminShowtimesApi } from '../../api/adminShowtimes'
import { ApiHttpError, generateIdempotencyKey } from '../../api/client'
import { ConfirmDialog, ErrorState, Field, FormDialog, Input, LoadingSkeleton, Notice } from '../../components/ui'
import { SEAT_TYPE_LABEL } from '../../components/seat-map/seatVisual'
import { CatalogueIcon } from './CatalogueControls'
import { SeatTypeIcon } from '../../components/admin/SeatTypeIcon'
import { formatDate, formatTime, formatVnd, formatShortDate } from '../../lib/format'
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

  if (data) return <Editor {...props} data={data} />
  return <FormDialog width="wide" title={id ? 'Sửa khuyến mãi' : 'Tạo mã khuyến mãi'} onClose={props.onCancel}>
    {failed ? <ErrorState title="Chưa tải được biểu mẫu" description="Kiểm tra kết nối rồi tải lại."
      onRetry={() => { setFailed(false); setAttempt((n) => n + 1) }} /> :
      <LoadingSkeleton label="Đang tải biểu mẫu" />}
  </FormDialog>
}

const maxMoney = 9_000_000_000_000
const seats = Object.keys(SEAT_TYPE_LABEL) as SeatType[]

function vietnamTime(iso?: string) {
  if (!iso) return ''
  return new Date(Date.parse(iso) + 7 * 3600000).toISOString().slice(0, 23)
}

type Errors = Record<string, string>
type Choice = { id: string; label: string }

function Choices({ name, title, options, selected, onSelect, error }: {
  name: string; title: string; options: Choice[]; selected: string[]; onSelect: (ids: string[]) => void; error?: string
}) {
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const panelId = 'promo-options-' + name
  useLayoutEffect(() => {
    if (!open) return
    const menu = panel.current!
    const button = trigger.current!
    const position = () => {
      const box = button.getBoundingClientRect()
      const below = window.innerHeight - box.bottom
      const above = below < 300 && box.top > below
      Object.assign(menu.style, {
        left: box.left + 'px', width: box.width + 'px',
        top: above ? 'auto' : box.bottom + 4 + 'px',
        bottom: above ? window.innerHeight - box.top + 4 + 'px' : 'auto',
        maxHeight: Math.min(300, (above ? box.top : below) - 12) + 'px',
      })
    }
    position()
    menu.querySelector('input')?.focus({ preventScroll: true })
    const scroller = button.closest('form')?.querySelector('.overflow-y-auto')
    const close = () => menu.hidePopover()
    scroller?.addEventListener('scroll', close)
    window.addEventListener('resize', position)
    return () => {
      scroller?.removeEventListener('scroll', close)
      window.removeEventListener('resize', position)
    }
  }, [open])

  const available = new Set(options.map((option) => option.id))
  const missing = selected.filter((id) => !available.has(id))
  const matches = [...missing.map((id) => ({ id, label: 'Lựa chọn cũ ngoài danh sách' })), ...options]
    .filter(({ label }) => label.toLocaleLowerCase('vi').includes(search.trim().toLocaleLowerCase('vi')))
  const noun = title.toLowerCase()
  return <div className="min-w-0">
    <button type="button" ref={trigger} popoverTarget={panelId} aria-expanded={open}
      className="flex h-11 w-full items-center justify-between rounded-control border border-seat-line bg-house px-3 aria-expanded:border-lamp">
      {selected.length ? `Đã chọn ${selected.length} ${noun}` : 'Tất cả ' + noun}
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" className="text-dust">
        <path d="m3 6 5 5 5-5" strokeWidth="1.6" />
      </svg>
    </button>
    <div ref={panel} id={panelId} popover="auto" role="group" aria-label={title}
      onToggle={(event) => {
        const visible = event.currentTarget.matches(':popover-open')
        setOpen(visible)
        if (!visible) setSearch('')
      }}
      className="fixed inset-auto m-0 flex-col overflow-hidden rounded-control border border-seat-line bg-wall p-2 text-screen shadow-xl [&:popover-open]:flex">
      <input type="search" aria-label={'Tìm ' + noun} placeholder={'Tìm ' + noun + '…'}
        className="mb-2 w-full shrink-0 rounded-control border border-seat-line bg-house px-3 py-2"
        value={search} onChange={(e) => { e.stopPropagation(); setSearch(e.target.value) }}
        onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }} />
      <div className="min-h-0 overflow-y-auto overscroll-contain text-sm">
        {matches.map(({ id, label }) =>
          <label key={id} className="flex cursor-pointer items-center gap-2 rounded-control p-2 hover:bg-aisle">
            <input data-option-label={label} type="checkbox" name={name} value={id} checked={selected.includes(id)}
              onChange={(e) => onSelect(e.target.checked ? [...selected, id] : selected.filter((value) => value !== id))} />
            {label}
          </label>)}
        {!matches.length && <p className="p-2 text-dust">Không có kết quả.</p>}
      </div>
      <div className="mt-1 flex shrink-0 items-center justify-between border-t border-aisle text-sm">
        <button type="button" disabled={!selected.length} data-form-change className="p-2 text-dust disabled:opacity-50"
          onClick={() => onSelect([])}>Bỏ chọn tất cả</button>
        <button type="button" className="p-2 font-semibold text-lamp" popoverTarget={panelId} popoverTargetAction="hide">Xong</button>
      </div>
    </div>
    {error && <p role="alert" className="text-sm text-velvet">{error}</p>}
  </div>
}

const money = new Intl.NumberFormat('vi-VN')
function formatAmount(value: string) {
  return value && /^\d+$/.test(value) ? money.format(Number(value)) : value
}

function changeMoney(input: HTMLInputElement, set: (value: string) => void, event: InputEvent) {
  if ((event.inputType === 'insertFromPaste' || event.data?.includes('.')) &&
    !/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(input.value)) return
  const digits = input.value.replaceAll('.', '')
  if (!/^\d{0,13}$/.test(digits)) return
  const tail = input.value.slice(input.selectionStart ?? input.value.length).replaceAll('.', '').length
  input.value = formatAmount(digits)
  let cursor = input.value.length
  for (let n = tail; n > 0 && cursor > 0;) {
    if (input.value[--cursor] !== '.') n--
  }
  input.setSelectionRange(cursor, cursor)
  set(digits)
}

function previewTime(value: string) {
  const iso = value + '+07:00'
  return Number.isFinite(Date.parse(iso)) ? formatShortDate(iso) + ' ' + formatTime(iso) : '…'
}

function PromotionTime({ id, name, label, value, onChange, error }: {
  id: string; name: string; label: string; value: string; onChange: (value: string) => void; error?: string
}) {
  // Native editing follows browser locale. Show a consistent Vietnamese date when not editing.
  return <div>
    <label className="font-semibold" htmlFor={id}>{label} <span aria-hidden="true" className="text-velvet">*</span></label>
    <div className="relative mt-1.5">
      <Input id={id} name={name} type="datetime-local" required step="any" value={value}
        aria-invalid={!!error} aria-describedby={error ? id + '-error' : undefined}
        onChange={(e) => onChange(e.target.value)}
        className="peer w-full min-w-0 rounded-control border border-seat-line bg-house px-3 text-transparent [color-scheme:dark] focus:border-lamp focus:text-screen aria-invalid:border-velvet" />
      <span className={`pointer-events-none absolute inset-y-px left-1 right-10 flex items-center bg-house pl-2 peer-focus:hidden ${value ? 'text-screen' : 'text-dust'}`}>
        {value ? previewTime(value) : 'dd/mm/yyyy hh:mm'}
      </span>
    </div>
    {error && <p id={id + '-error'} className="mt-1 text-sm text-velvet">{error}</p>}
  </div>
}

function Editor({ data, onCancel, onSaved, onConflict }: Props & { data: References }) {
  const original = data.promotion
  const [discountType, setDiscountType] = useState<DiscountType>(original?.discountType ?? 'FIXED_AMOUNT')
  const percent = discountType === 'PERCENTAGE'
  const [promoCode, setPromoCode] = useState(original?.code ?? '')
  const [start, setStart] = useState(vietnamTime(original?.startsAt))
  const [end, setEnd] = useState(vietnamTime(original?.endsAt))
  const [fixed, setFixed] = useState(original && !percent ? String(original.value) : '')
  const [rate, setRate] = useState(original && percent ? String(original.value / 100) : '')
  const [limit, setLimit] = useState(String(original?.maxDiscount ?? ''))
  const [minimum, setMinimum] = useState(String(original?.conditions.minimumSubtotal ?? ''))
  const [movieIds, setMovies] = useState(original?.conditions.movieIds ?? [])
  const [showtimeIds, setShowtimes] = useState(original?.conditions.showtimeIds ?? [])
  const [seatTypes, setSeats] = useState(original?.conditions.seatTypes ?? [])
  const fixedCap = original?.discountType === 'FIXED_AMOUNT' && original.maxDiscount != null
  const showCap = percent || fixedCap
  const selectedMovies = new Set(movieIds)
  const [openedAt] = useState(Date.now)
  const availableShows = data.showtimes.filter((show) => showtimeIds.includes(show.id) || (
    show.status === 'ACTIVE' && show.cancellationStatus === 'NONE' && Date.parse(show.startsAt) > openedAt &&
    (!movieIds.length || selectedMovies.has(show.movieId))
  ))
  const conflicts = data.showtimes.some((show) => showtimeIds.includes(show.id) && movieIds.length && !selectedMovies.has(show.movieId))

  const [errors, setErrors] = useState<Errors>({})
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState<PromotionInput | null>(null)
  const [busy, setBusy] = useState(false)
  const last = useRef({ payload: '', key: '' })
  const summary = useRef<HTMLDivElement>(null)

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
    const fields: Errors = {}
    const code = read('code')
    const name = read('name')
    if (!/^[A-Z0-9_-]{1,40}$/.test(code)) fields.code = 'Nhập 1–40 chữ in hoa, chữ số, dấu gạch ngang hoặc gạch dưới.'
    if (!name || [...name].length > 100) fields.name = 'Nhập tên từ 1 đến 100 ký tự.'
    const starts = Date.parse(read('startsAt') + '+07:00')
    const ends = Date.parse(read('endsAt') + '+07:00')
    if (!Number.isFinite(starts)) fields.startsAt = 'Chọn thời điểm bắt đầu.'
    if (!Number.isFinite(ends) || ends <= starts) fields.endsAt = 'Thời điểm kết thúc phải sau thời điểm bắt đầu.'
    const raw = percent ? rate : fixed
    const value = percent ? Math.round(Number(raw) * 100) : Number(raw)
    if (!Number.isSafeInteger(value) || value < 1 || value > (percent ? 10000 : maxMoney) ||
      (percent && !/^\d+(\.\d{1,2})?$/.test(raw))) fields.value = percent
        ? 'Nhập từ 0,01 đến 100%, tối đa hai chữ số thập phân.' : 'Nhập số tiền nguyên dương trong giới hạn 9.000 tỷ đồng.'
    const cap = showCap && limit ? Number(limit) : null
    if ((percent && cap === null) || (cap !== null && (!Number.isSafeInteger(cap) || cap < (percent ? 1 : 0) || cap > maxMoney))) {
      fields.maxDiscount = 'Kiểm tra số tiền giảm tối đa; mã phần trăm cần mức trần lớn hơn 0.'
    }
    const minimumSubtotal = Number(minimum)
    if (!Number.isSafeInteger(minimumSubtotal) || minimumSubtotal < 0 || minimumSubtotal > maxMoney) fields['conditions.minimumSubtotal'] = 'Nhập số tiền nguyên từ 0 đến 9.000 tỷ đồng.'
    if (conflicts) fields['conditions.showtimeIds'] = 'Bỏ các suất không thuộc phim đã chọn.'
    if (movieIds.length > 100) fields['conditions.movieIds'] = 'Chọn tối đa 100 phim.'
    if (showtimeIds.length > 100) fields['conditions.showtimeIds'] = 'Chọn tối đa 100 suất.'
    if (Object.keys(fields).length) return report('Kiểm tra các trường được đánh dấu bên dưới.', fields)
    const input: PromotionInput = {
      code, name, startsAt: new Date(starts).toISOString(), endsAt: new Date(ends).toISOString(),
      active: original?.active ?? true, discountType, value, maxDiscount: cap,
      conditions: { minimumSubtotal, movieIds, showtimeIds, seatTypes },
    }
    if (original) setPending(input)
    else void save(input)
  }

  const movies = data.movies.map((m) => ({ id: m.id, label: m.title }))
  const movieNames = new Map(movies.map((m) => [m.id, m.label]))
  const roomNames = new Map(data.rooms.map((room) => [room.id, room.name]))
  // Show room names, never raw UUIDs; join with commas (DESIGN.md: no middle-dot strings).
  const showtimes = availableShows.map((s) => ({ id: s.id, label:
    `${movieNames.get(s.movieId) ?? 'Phim không rõ'}, ${formatTime(s.startsAt)} ${formatDate(s.startsAt)}, ${roomNames.get(s.roomId) ?? 'phòng không rõ'} (${s.format})`,
  }))
  const discount = percent ? (rate && rate.replace('.', ',') + '%') : (fixed && formatVnd(Number(fixed)))
  const scope = [Number(minimum) > 0 && 'Đơn từ ' + formatVnd(Number(minimum)), movieIds.length > 0 && movieIds.length + ' phim',
    showtimeIds.length > 0 && showtimeIds.length + ' suất', ...seatTypes.map((seat) => SEAT_TYPE_LABEL[seat])].filter(Boolean).join(', ')
  return <>
    <FormDialog width="wide" title={original ? 'Sửa khuyến mãi' : 'Tạo mã khuyến mãi'} busy={busy}
      onSubmit={submit} onClose={onCancel} cancelId="promo-cancel"
      submitId="promo-save" submitLabel={original ? 'Lưu khuyến mãi' : 'Tạo khuyến mãi'}>
      {message && <div ref={summary} tabIndex={-1}><Notice title={message} /></div>}
      <fieldset disabled={busy} className="grid min-w-0 gap-x-4 gap-y-3 sm:grid-cols-2">
        <legend className="mb-2 w-full font-bold text-lamp">Thông tin chương trình
          <span className="float-right text-sm font-normal text-dust">Giờ Việt Nam</span>
        </legend>
        <div className="relative">
          <Field id="promo-code" label="Mã khuyến mãi" required error={errors.code}>
            <Input name="code" className="pr-12" placeholder="SUMMER20" value={promoCode} onChange={(e) => setPromoCode(e.target.value.toUpperCase())} />
          </Field>
          <button type="button" title="Tạo mã ngẫu nhiên" aria-label="Tạo mã ngẫu nhiên" data-form-change
            className="absolute right-1 top-[calc(1lh+0.5rem)] grid size-10 place-items-center rounded-control text-dust hover:bg-aisle hover:text-lamp"
            onClick={() => setPromoCode(crypto.randomUUID().slice(0, 8).toUpperCase())}>
            <CatalogueIcon name="refresh" />
          </button>
        </div>
        <Field id="promo-name" label="Tên chương trình" required error={errors.name}>
          <Input name="name" placeholder="Ưu đãi mùa hè" defaultValue={original?.name} />
        </Field>
        <PromotionTime id="promo-start" name="startsAt" label="Bắt đầu" value={start} onChange={setStart} error={errors.startsAt} />
        <PromotionTime id="promo-end" name="endsAt" label="Kết thúc" value={end} onChange={setEnd} error={errors.endsAt} />
      </fieldset>
      <fieldset disabled={busy} className={`grid min-w-0 gap-3 border-t border-aisle pt-3 ${showCap ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
        <div className="col-span-full flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold text-lamp">Thiết lập giảm giá</h3>
          <div id="promo-type" role="group" aria-label="Cách giảm giá" className="flex rounded-control border border-seat-line bg-house p-1 max-sm:w-full">
            {(['FIXED_AMOUNT', 'PERCENTAGE'] as const).map((type) =>
              <button key={type} type="button" name="discountType" value={type} aria-pressed={discountType === type}
                className="flex-1 whitespace-nowrap rounded-control px-2 py-2 text-sm font-semibold text-dust hover:text-screen aria-pressed:bg-lamp aria-pressed:text-house sm:px-4"
                onClick={() => setDiscountType(type)}>
                {type === 'FIXED_AMOUNT' ? '₫ Số tiền cố định' : '% Theo phần trăm'}
              </button>)}
          </div>
        </div>
        <Field id="promo-value" label={percent ? 'Mức giảm (%)' : 'Mức giảm (₫)'} required error={errors.value}>
          {percent ? <Input key="rate" type="number" step="0.01" name="value" value={rate} onChange={(e) => setRate(e.target.value)} />
            : <Input key="fixed" inputMode="numeric" name="value" value={formatAmount(fixed)} onChange={(e) => changeMoney(e.target, setFixed, e.nativeEvent as InputEvent)} />}
        </Field>
        {showCap && <Field id="promo-cap" label="Giảm tối đa (₫)" required={percent} error={errors.maxDiscount}>
          <Input inputMode="numeric" name="maxDiscount" value={formatAmount(limit)} onChange={(e) => changeMoney(e.target, setLimit, e.nativeEvent as InputEvent)} />
        </Field>}
        <Field id="promo-min" label="Đơn tối thiểu (₫)" error={errors['conditions.minimumSubtotal']}>
          <Input inputMode="numeric" placeholder="0" name="minimumSubtotal" value={formatAmount(minimum)} onChange={(e) => changeMoney(e.target, setMinimum, e.nativeEvent as InputEvent)} />
        </Field>
      </fieldset>
      <fieldset disabled={busy} className="min-w-0 space-y-3 border-t border-aisle pt-3">
        <h3 className="font-bold text-lamp">Phạm vi áp dụng</h3>
        <div className="grid items-start gap-3 sm:grid-cols-2">
          <Choices title="Phim" name="movieIds" options={movies} selected={movieIds} onSelect={setMovies} error={errors['conditions.movieIds']} />
          <Choices title="Suất chiếu" name="showtimeIds" options={showtimes} selected={showtimeIds} onSelect={setShowtimes}
            error={conflicts ? 'Có suất ngoài phạm vi phim. Bỏ chọn suất đó hoặc đổi phim.' : errors['conditions.showtimeIds']} />
        </div>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Loại ghế">
          <span className="mr-1 font-semibold max-sm:w-full">Loại ghế</span>
          {[null, ...seats].map((seat) => <button key={seat ?? 'all'} type="button"
            aria-pressed={seat ? seatTypes.includes(seat) : !seatTypes.length}
            className="flex min-h-10 items-center justify-center gap-2 rounded-control border border-seat-line px-3 py-2 text-sm font-semibold text-dust hover:border-lamp aria-pressed:border-lamp aria-pressed:bg-lamp aria-pressed:text-house max-sm:flex-[1_0_42%]"
            onClick={() => setSeats(!seat ? [] : seatTypes.includes(seat) ? seatTypes.filter((id) => id !== seat) : [...seatTypes, seat])}>
            {seat ? <><SeatTypeIcon seatType={seat} className="shrink-0" />{SEAT_TYPE_LABEL[seat]}</> : 'Tất cả'}
          </button>)}
        </div>
        {errors['conditions.seatTypes'] && <p className="text-velvet">{errors['conditions.seatTypes']}</p>}
      </fieldset>
      {(promoCode || discount || scope || start || end || (showCap && limit)) &&
        <section aria-label="Xem trước" className="space-y-1 rounded-control border-l-2 border-lamp bg-house px-4 py-3 text-sm text-dust">
          <div className="flex flex-wrap items-center justify-between gap-x-3 font-semibold">
            <strong className="wrap-anywhere text-screen">{promoCode || 'Xem trước'}</strong>
            {discount && <span className="text-lamp">Giảm {discount}</span>}
          </div>
          {showCap && limit && <p>Giảm tối đa {formatVnd(Number(limit))}</p>}
          <p>{scope || 'Áp dụng cho mọi đơn'}</p>
          {(start || end) && <p>{start && 'Từ ' + previewTime(start)}{end && (start ? ' đến ' : 'Đến ') + previewTime(end)}</p>}
        </section>}
    </FormDialog>
    <ConfirmDialog confirmId="promotion-edit-confirm" cancelId="promotion-edit-cancel" open={!!pending} title="Lưu thay đổi khuyến mãi?" description="Các đơn đã dùng mã giữ nguyên. Điều kiện mới áp dụng cho lần sử dụng sau."
      confirmLabel="Xác nhận lưu" onCancel={() => setPending(null)} onConfirm={() => { if (pending) void save(pending) }} />
  </>
}
