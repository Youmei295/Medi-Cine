import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from 'react'
import {
  createRoomApi,
  getAdminRoomApi,
  listAdminRoomsApi,
  replaceRoomLayoutApi,
  updateRoomApi,
} from '../../api/adminRooms'
import { ApiHttpError } from '../../api/client'
import { SEAT_TYPE_LABEL } from '../../components/seat-map/seatVisual'
import {
  Button,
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
  type Column,
} from '../../components/ui'
import { usePageTitle } from '../../lib/pageTitle'
import type {
  AdminRoom,
  RoomOperationalStatus,
  ScreenFormat,
  SeatConfig,
  SeatOperationalStatus,
  SeatType,
} from '../../types/api'

const PAGE_SIZE = 20
const FORMATS: ScreenFormat[] = ['2D', '3D', 'IMAX']

type BrushTool = 'REGULAR' | 'VIP' | 'SWEETBOX' | 'OUT_OF_SERVICE' | 'AISLE' | 'SELECT'

const BRUSH_OPTIONS: { id: BrushTool; label: string; hint: string }[] = [
  { id: 'REGULAR', label: 'Ghế thường', hint: 'Đặt hoặc đổi sang ghế thường đang hoạt động' },
  { id: 'VIP', label: 'Ghế VIP', hint: 'Đặt hoặc đổi sang ghế VIP đang hoạt động' },
  { id: 'SWEETBOX', label: 'Ghế đôi', hint: 'Đặt hoặc đổi sang ghế đôi (Sweetbox)' },
  { id: 'OUT_OF_SERVICE', label: 'Tạm ngưng ghế', hint: 'Đánh dấu ghế OUT_OF_SERVICE hoặc mở lại' },
  { id: 'AISLE', label: 'Lối đi (ô trống)', hint: 'Xoá ghế khỏi ô để tạo lối đi' },
  { id: 'SELECT', label: 'Chọn sửa nhãn', hint: 'Chọn ghế để đổi mã nhãn thủ công' },
]

interface ErrorBanner {
  code: string
  title: string
  message: string
}

function cellKey(row: number, col: number): string {
  return `${row}:${col}`
}

function rowCode(row: number): string {
  if (row >= 1 && row <= 26) return String.fromCharCode(64 + row)
  return `R${row}`
}

function newSeatUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

function generateUniqueLabel(row: number, col: number, existingLabels: Set<string>): string {
  const base = `${rowCode(row)}${col}`
  if (!existingLabels.has(base)) return base
  const fallback = `R${row}-${col}`
  if (!existingLabels.has(fallback)) return fallback
  let idx = 1
  while (existingLabels.has(`${fallback}-${idx}`)) idx += 1
  return `${fallback}-${idx}`
}

function describeRoomError(err: unknown): ErrorBanner {
  if (err instanceof ApiHttpError) {
    const code = err.body.code
    if (err.status === 409 && code === 'ROOM_NAME_DUPLICATE') {
      return {
        code,
        title: 'Tên phòng chiếu đã tồn tại (409 ROOM_NAME_DUPLICATE)',
        message: 'Đã có phòng chiếu khác sử dụng tên này. Vui lòng chọn tên phòng khác.',
      }
    }
    if (err.status === 409 && code === 'LAYOUT_IN_USE') {
      return {
        code,
        title: 'Phòng chiếu đang có suất chiếu hoạt động (409 LAYOUT_IN_USE)',
        message:
          'Không thể thay đổi định dạng, trạng thái hoặc sơ đồ ghế khi phòng vẫn còn suất chiếu đang hoạt động chưa kết thúc dọn phòng.',
      }
    }
    if (err.status === 409 && code === 'VERSION_CONFLICT') {
      const currentVersion = err.body.context?.currentVersion
      return {
        code,
        title: 'Xung đột phiên bản phòng chiếu (409 VERSION_CONFLICT)',
        message:
          currentVersion !== undefined
            ? `Phòng chiếu vừa được cập nhật lên phiên bản v${currentVersion}. Tải lại dữ liệu phòng mới nhất trước khi lưu.`
            : 'Phòng chiếu vừa được cập nhật ở nơi khác. Tải lại dữ liệu mới nhất trước khi lưu.',
      }
    }
    if (err.status === 422 && code === 'DUPLICATE_SEAT_LABEL') {
      return {
        code,
        title: 'Trùng nhãn ghế trong phòng chiếu (422 DUPLICATE_SEAT_LABEL)',
        message: 'Mỗi ghế trong cùng một phòng phải có nhãn duy nhất. Hãy đổi nhãn bị trùng hoặc bấm Đặt lại nhãn tự động.',
      }
    }
    if (err.status === 422 && code === 'INVALID_LAYOUT') {
      return {
        code,
        title: 'Sơ đồ ghế chưa hợp lệ (422 INVALID_LAYOUT)',
        message: err.body.message || 'Kiểm tra lại kích thước hàng/cột và cấu hình ghế trong sơ đồ.',
      }
    }
    return {
      code,
      title: `Không thể lưu phòng chiếu (${err.status} ${code})`,
      message: err.body.message,
    }
  }
  return {
    code: 'UNKNOWN_ERROR',
    title: 'Không kết nối được tới máy chủ',
    message: 'Kiểm tra kết nối mạng rồi thử lại.',
  }
}

function buildSeatMap(seats: SeatConfig[]): Map<string, SeatConfig> {
  const map = new Map<string, SeatConfig>()
  for (const s of seats) {
    map.set(cellKey(s.row, s.number), { ...s })
  }
  return map
}

function seatCellStyle(seat: SeatConfig | undefined, isSelected: boolean, isDuplicate: boolean): string {
  const ring = isSelected ? ' ring-2 ring-lamp ring-offset-1 ring-offset-wall' : ''
  if (!seat) {
    return `border-dashed border-aisle bg-transparent text-dust/70 hover:border-seat-line hover:text-screen${ring}`
  }
  if (isDuplicate) {
    return `border-velvet bg-velvet/15 text-velvet font-semibold${ring}`
  }
  if (seat.operationalStatus === 'OUT_OF_SERVICE') {
    return `border-velvet/70 bg-velvet/10 text-velvet line-through${ring}`
  }
  if (seat.type === 'VIP') {
    return `border-lamp/70 bg-lamp/15 text-screen font-semibold hover:border-lamp${ring}`
  }
  if (seat.type === 'SWEETBOX') {
    return `border-moss/70 bg-moss/15 text-screen font-semibold hover:border-moss${ring}`
  }
  return `border-seat-line bg-house text-screen hover:border-lamp${ring}`
}

/**
 * FE-10 (UC08) — Quản lý phòng chiếu & Trình chỉnh sửa sơ đồ ghế 2D (/admin/rooms).
 * Kết nối listAdminRooms, createRoom, getAdminRoom, updateRoom, replaceRoomLayout.
 */
export default function RoomLayoutEditor() {
  usePageTitle('Quản lý phòng chiếu và sơ đồ ghế')

  const [attempt, setAttempt] = useState(0)
  const [listState, setListState] = useState<{
    attempt: number
    status: 'ready' | 'error'
    items: AdminRoom[]
    nextCursor: string | null
    errorMessage?: string
  } | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)

  // Create room form state
  const [showCreate, setShowCreate] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createFormat, setCreateFormat] = useState<ScreenFormat>('2D')
  const [createRows, setCreateRows] = useState('6')
  const [createCols, setCreateCols] = useState('10')
  const [createFieldError, setCreateFieldError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<ErrorBanner | null>(null)

  // Feedback banner
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; title: string; message: string } | null>(null)

  // Active room being edited (fetched fresh via getAdminRoom)
  const [loadingRoomId, setLoadingRoomId] = useState<string | null>(null)
  const [activeRoom, setActiveRoom] = useState<AdminRoom | null>(null)

  // Metadata edit state
  const [metaName, setMetaName] = useState('')
  const [metaFormat, setMetaFormat] = useState<ScreenFormat>('2D')
  const [metaStatus, setMetaStatus] = useState<RoomOperationalStatus>('ACTIVE')
  const [savingMeta, setSavingMeta] = useState(false)
  const [metaError, setMetaError] = useState<ErrorBanner | null>(null)

  // 2D seat layout draft state
  const [draftRows, setDraftRows] = useState(6)
  const [draftCols, setDraftCols] = useState(10)
  const [rowsInput, setRowsInput] = useState('6')
  const [colsInput, setColsInput] = useState('10')
  const [seatGrid, setSeatGrid] = useState<Map<string, SeatConfig>>(() => new Map())
  const [brush, setBrush] = useState<BrushTool>('REGULAR')
  const [selectedCell, setSelectedCell] = useState<string | null>(null)
  const [savingLayout, setSavingLayout] = useState(false)
  const [layoutError, setLayoutError] = useState<ErrorBanner | null>(null)

  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    listAdminRoomsApi({ limit: PAGE_SIZE }, controller.signal)
      .then((page) => {
        if (!alive) return
        setListState({
          attempt,
          status: 'ready',
          items: page.items,
          nextCursor: page.nextCursor,
        })
      })
      .catch((err: unknown) => {
        if (!alive) return
        setListState({
          attempt,
          status: 'error',
          items: [],
          nextCursor: null,
          errorMessage: err instanceof ApiHttpError ? err.body.message : 'Không kết nối được tới máy chủ.',
        })
      })
    return () => {
      alive = false
      controller.abort()
    }
  }, [attempt])

  const currentList = listState?.attempt === attempt ? listState : null
  const isLoading = currentList === null
  const isError = currentList?.status === 'error'
  const rooms = useMemo(() => (currentList?.status === 'ready' ? currentList.items : []), [currentList])
  const nextCursor = currentList?.status === 'ready' ? currentList.nextCursor : null

  const upsertRoom = useCallback((saved: AdminRoom) => {
    setListState((prev) => {
      if (!prev || prev.status !== 'ready') return prev
      const exists = prev.items.some((r) => r.id === saved.id)
      return {
        ...prev,
        items: exists ? prev.items.map((r) => (r.id === saved.id ? saved : r)) : [saved, ...prev.items],
      }
    })
  }, [])

  const hydrateWorkspace = useCallback((room: AdminRoom) => {
    setActiveRoom(room)
    setMetaName(room.name)
    setMetaFormat(room.format)
    setMetaStatus(room.operationalStatus)
    setMetaError(null)
    setDraftRows(room.rows)
    setDraftCols(room.columns)
    setRowsInput(String(room.rows))
    setColsInput(String(room.columns))
    setSeatGrid(buildSeatMap(room.seats))
    setSelectedCell(null)
    setLayoutError(null)
  }, [])

  const openRoom = useCallback(
    async (roomId: string) => {
      setFeedback(null)
      setLoadingRoomId(roomId)
      try {
        const fresh = await getAdminRoomApi(roomId)
        upsertRoom(fresh)
        hydrateWorkspace(fresh)
      } catch (err: unknown) {
        setFeedback({
          tone: 'error',
          title: 'Không tải được chi tiết phòng chiếu',
          message: err instanceof ApiHttpError ? err.body.message : 'Vui lòng thử lại sau.',
        })
      } finally {
        setLoadingRoomId(null)
      }
    },
    [hydrateWorkspace, upsertRoom],
  )

  const handleLoadMore = useCallback(() => {
    if (!nextCursor || loadingMore) return
    setLoadingMore(true)
    listAdminRoomsApi({ limit: PAGE_SIZE, cursor: nextCursor })
      .then((page) => {
        setListState((prev) => {
          if (!prev || prev.status !== 'ready') return prev
          const seen = new Set(prev.items.map((r) => r.id))
          const appended = page.items.filter((r) => !seen.has(r.id))
          return {
            ...prev,
            items: [...prev.items, ...appended],
            nextCursor: page.nextCursor,
          }
        })
      })
      .catch(() => undefined)
      .finally(() => setLoadingMore(false))
  }, [nextCursor, loadingMore])

  const handleCreateRoom = async (e: FormEvent) => {
    e.preventDefault()
    setCreateError(null)
    setCreateFieldError(null)

    const name = createName.trim()
    const rows = Number(createRows)
    const columns = Number(createCols)
    if (!name || name.length > 100) {
      setCreateFieldError('Tên phòng phải từ 1 đến 100 ký tự.')
      return
    }
    if (!Number.isInteger(rows) || rows < 1 || rows > 100) {
      setCreateFieldError('Số hàng phải là số nguyên từ 1 đến 100.')
      return
    }
    if (!Number.isInteger(columns) || columns < 1 || columns > 100) {
      setCreateFieldError('Số cột phải là số nguyên từ 1 đến 100.')
      return
    }

    setCreating(true)
    try {
      const created = await createRoomApi({ name, format: createFormat, rows, columns })
      upsertRoom(created)
      hydrateWorkspace(created)
      setShowCreate(false)
      setCreateName('')
      setFeedback({
        tone: 'success',
        title: `Đã tạo phòng chiếu “${created.name}”`,
        message: `Hệ thống đã khởi tạo ${created.seats.length} ghế thường (${created.rows} × ${created.columns}). Bạn có thể chỉnh sửa sơ đồ ghế ngay bên dưới.`,
      })
    } catch (err: unknown) {
      setCreateError(describeRoomError(err))
    } finally {
      setCreating(false)
    }
  }

  const handleSaveMeta = async (e: FormEvent) => {
    e.preventDefault()
    if (!activeRoom) return
    const name = metaName.trim()
    if (!name || name.length > 100) {
      setMetaError({
        code: 'VALIDATION_ERROR',
        title: 'Tên phòng chưa hợp lệ',
        message: 'Tên phòng phải từ 1 đến 100 ký tự.',
      })
      return
    }

    setSavingMeta(true)
    setMetaError(null)
    try {
      const updated = await updateRoomApi(activeRoom.id, {
        expectedVersion: activeRoom.version,
        name,
        format: metaFormat,
        operationalStatus: metaStatus,
      })
      upsertRoom(updated)
      hydrateWorkspace(updated)
      setFeedback({
        tone: 'success',
        title: `Đã cập nhật phòng “${updated.name}”`,
        message: `Phiên bản mới: v${updated.version}.`,
      })
    } catch (err: unknown) {
      setMetaError(describeRoomError(err))
    } finally {
      setSavingMeta(false)
    }
  }

  const handleApplyDimensions = () => {
    const nextRows = Number(rowsInput)
    const nextCols = Number(colsInput)
    if (!Number.isInteger(nextRows) || nextRows < 1 || nextRows > 100) {
      setLayoutError({
        code: 'INVALID_DIMENSIONS',
        title: 'Số hàng không hợp lệ',
        message: 'Nhập số nguyên từ 1 đến 100.',
      })
      return
    }
    if (!Number.isInteger(nextCols) || nextCols < 1 || nextCols > 100) {
      setLayoutError({
        code: 'INVALID_DIMENSIONS',
        title: 'Số cột không hợp lệ',
        message: 'Nhập số nguyên từ 1 đến 100.',
      })
      return
    }
    setLayoutError(null)
    setDraftRows(nextRows)
    setDraftCols(nextCols)
    setSeatGrid((prev) => {
      const next = new Map<string, SeatConfig>()
      for (const [k, seat] of prev.entries()) {
        if (seat.row <= nextRows && seat.number <= nextCols) {
          next.set(k, seat)
        }
      }
      return next
    })
    setSelectedCell(null)
  }

  const handleFillEmptyCells = () => {
    setSeatGrid((prev) => {
      const next = new Map(prev)
      const labels = new Set([...next.values()].map((s) => s.label))
      for (let r = 1; r <= draftRows; r += 1) {
        for (let c = 1; c <= draftCols; c += 1) {
          const key = cellKey(r, c)
          if (!next.has(key)) {
            const label = generateUniqueLabel(r, c, labels)
            labels.add(label)
            next.set(key, {
              id: newSeatUuid(),
              row: r,
              number: c,
              label,
              type: 'REGULAR',
              operationalStatus: 'ACTIVE',
            })
          }
        }
      }
      return next
    })
  }

  const handleAutoRelabel = () => {
    setSeatGrid((prev) => {
      const next = new Map<string, SeatConfig>()
      for (let r = 1; r <= draftRows; r += 1) {
        let seatIdx = 1
        for (let c = 1; c <= draftCols; c += 1) {
          const key = cellKey(r, c)
          const existing = prev.get(key)
          if (!existing) continue
          next.set(key, {
            ...existing,
            label: `${rowCode(r)}${seatIdx}`,
          })
          seatIdx += 1
        }
      }
      return next
    })
    setLayoutError(null)
  }

  const handleCellClick = (row: number, col: number) => {
    const key = cellKey(row, col)
    setLayoutError(null)

    if (brush === 'SELECT') {
      setSelectedCell(seatGrid.has(key) ? key : null)
      return
    }

    setSeatGrid((prev) => {
      const next = new Map(prev)
      const existing = next.get(key)

      if (brush === 'AISLE') {
        next.delete(key)
        return next
      }

      if (brush === 'OUT_OF_SERVICE') {
        if (!existing) return prev
        const toggled: SeatOperationalStatus =
          existing.operationalStatus === 'OUT_OF_SERVICE' ? 'ACTIVE' : 'OUT_OF_SERVICE'
        next.set(key, { ...existing, operationalStatus: toggled })
        return next
      }

      // Painting REGULAR / VIP / SWEETBOX
      if (existing) {
        next.set(key, { ...existing, type: brush, operationalStatus: 'ACTIVE' })
      } else {
        const existingLabels = new Set([...next.values()].map((s) => s.label))
        next.set(key, {
          id: newSeatUuid(),
          row,
          number: col,
          label: generateUniqueLabel(row, col, existingLabels),
          type: brush,
          operationalStatus: 'ACTIVE',
        })
      }
      return next
    })
    if (brush === 'AISLE' && selectedCell === key) setSelectedCell(null)
  }

  const selectedSeat = selectedCell ? seatGrid.get(selectedCell) ?? null : null

  const updateSelectedSeat = (patch: Partial<Pick<SeatConfig, 'label' | 'type' | 'operationalStatus'>>) => {
    if (!selectedCell) return
    setSeatGrid((prev) => {
      const current = prev.get(selectedCell)
      if (!current) return prev
      const next = new Map(prev)
      next.set(selectedCell, { ...current, ...patch })
      return next
    })
  }

  const seatList = useMemo(
    () =>
      [...seatGrid.values()].sort((a, b) => a.row - b.row || a.number - b.number),
    [seatGrid],
  )

  const duplicateLabels = useMemo(() => {
    const counts = new Map<string, number>()
    for (const s of seatList) {
      const label = s.label.trim()
      counts.set(label, (counts.get(label) ?? 0) + 1)
    }
    const dups = new Set<string>()
    for (const [label, count] of counts.entries()) {
      if (count > 1) dups.add(label)
    }
    return dups
  }, [seatList])

  const layoutStats = useMemo(() => {
    let regular = 0
    let vip = 0
    let sweetbox = 0
    let outOfService = 0
    for (const s of seatList) {
      if (s.type === 'REGULAR') regular += 1
      else if (s.type === 'VIP') vip += 1
      else sweetbox += 1
      if (s.operationalStatus === 'OUT_OF_SERVICE') outOfService += 1
    }
    const totalCells = draftRows * draftCols
    const aisles = Math.max(0, totalCells - seatList.length)
    return { total: seatList.length, regular, vip, sweetbox, outOfService, aisles }
  }, [seatList, draftRows, draftCols])

  const handleSaveLayout = async () => {
    if (!activeRoom) return
    if (seatList.length === 0) {
      setLayoutError({
        code: 'INVALID_LAYOUT',
        title: 'Sơ đồ chưa có ghế nào',
        message: 'Phòng chiếu cần ít nhất một ghế trước khi lưu sơ đồ.',
      })
      return
    }
    if (seatList.some((s) => !s.label.trim() || s.label.trim().length > 20)) {
      setLayoutError({
        code: 'INVALID_LAYOUT',
        title: 'Nhãn ghế chưa hợp lệ',
        message: 'Nhãn ghế không được để trống và tối đa 20 ký tự.',
      })
      return
    }

    setSavingLayout(true)
    setLayoutError(null)
    try {
      const updated = await replaceRoomLayoutApi(activeRoom.id, {
        expectedVersion: activeRoom.version,
        rows: draftRows,
        columns: draftCols,
        seats: seatList.map((s) => ({ ...s, label: s.label.trim() })),
      })
      upsertRoom(updated)
      hydrateWorkspace(updated)
      setFeedback({
        tone: 'success',
        title: `Đã lưu sơ đồ ghế phòng “${updated.name}”`,
        message: `${updated.seats.length} ghế (${updated.rows} hàng × ${updated.columns} cột), phiên bản mới: v${updated.version}.`,
      })
    } catch (err: unknown) {
      setLayoutError(describeRoomError(err))
    } finally {
      setSavingLayout(false)
    }
  }

  const columns: Column<AdminRoom>[] = useMemo(
    () => [
      {
        key: 'name',
        header: 'Phòng chiếu',
        render: (room) => (
          <div>
            <p className="font-semibold text-screen">{room.name}</p>
            <p className="mt-0.5 text-caption text-dust">
              {room.seats.filter((s) => s.operationalStatus === 'OUT_OF_SERVICE').length > 0
                ? `${room.seats.filter((s) => s.operationalStatus === 'OUT_OF_SERVICE').length} ghế đang bảo trì`
                : 'Tất cả ghế đang hoạt động'}
            </p>
          </div>
        ),
      },
      {
        key: 'format',
        header: 'Định dạng',
        render: (room) => <span>{room.format}</span>,
      },
      {
        key: 'dimensions',
        header: 'Lưới hàng × cột',
        tabular: true,
        render: (room) => (
          <span>
            {room.rows} × {room.columns}
          </span>
        ),
      },
      {
        key: 'seats',
        header: 'Tổng ghế',
        align: 'right',
        tabular: true,
        render: (room) => <span>{room.seats.length}</span>,
      },
      {
        key: 'status',
        header: 'Trạng thái',
        render: (room) => <StatusBadge status={room.operationalStatus} />,
      },
      {
        key: 'version',
        header: 'Phiên bản',
        align: 'right',
        tabular: true,
        render: (room) => <span className="text-dust">v{room.version}</span>,
      },
      {
        key: 'actions',
        header: 'Thao tác',
        align: 'right',
        render: (room) => (
          <Button
            variant={activeRoom?.id === room.id ? 'primary' : 'secondary'}
            size="sm"
            busy={loadingRoomId === room.id}
            busyLabel="Đang mở…"
            onClick={() => void openRoom(room.id)}
          >
            {activeRoom?.id === room.id ? 'Đang chỉnh sửa' : 'Sửa phòng và sơ đồ'}
          </Button>
        ),
      },
    ],
    [activeRoom?.id, loadingRoomId, openRoom],
  )

  const createNameId = useId()
  const createFormatId = useId()
  const createRowsId = useId()
  const createColsId = useId()
  const metaNameId = useId()
  const metaFormatId = useId()
  const metaStatusId = useId()
  const dimRowsId = useId()
  const dimColsId = useId()
  const seatLabelId = useId()
  const seatTypeId = useId()
  const seatStatusId = useId()

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="display-wide text-step-3 font-bold">Quản lý phòng chiếu và sơ đồ ghế</h1>
          <p className="mt-1 text-dust">
            Cấu hình phòng chiếu, thiết kế lưới ghế 2D, tạo lối đi, gán loại ghế và đánh dấu ghế tạm ngưng phục vụ.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
            Làm mới
          </Button>
          <Button
            onClick={() => {
              setCreateError(null)
              setCreateFieldError(null)
              setShowCreate((v) => !v)
            }}
          >
            {showCreate ? 'Đóng biểu mẫu tạo phòng' : 'Thêm phòng chiếu mới'}
          </Button>
        </div>
      </div>

      {feedback && (
        <Notice tone={feedback.tone} title={feedback.title}>
          {feedback.message}
        </Notice>
      )}

      {showCreate && (
        <Panel>
          <h2 className="display-wide text-step-2 font-bold">Thêm phòng chiếu mới</h2>
          <p className="mt-1 text-caption text-dust">
            Phòng mới sẽ khởi tạo lưới ghế thường mặc định; sau khi tạo bạn có thể tuỳ chỉnh lối đi và loại ghế.
          </p>

          {createError && (
            <div className="mt-4">
              <Notice tone="error" title={createError.title}>
                {createError.message}
              </Notice>
            </div>
          )}

          {createFieldError && (
            <div className="mt-4">
              <Notice tone="error" title="Dữ liệu chưa hợp lệ">
                {createFieldError}
              </Notice>
            </div>
          )}

          <form onSubmit={(e) => void handleCreateRoom(e)} noValidate className="mt-5 grid gap-5">
            <div className="grid gap-5 md:grid-cols-4">
              <div className="md:col-span-2">
                <Field id={createNameId} label="Tên phòng chiếu" required>
                  <Input
                    value={createName}
                    maxLength={100}
                    placeholder="Ví dụ: Phòng 3 IMAX"
                    onChange={(e) => setCreateName(e.target.value)}
                  />
                </Field>
              </div>
              <Field id={createFormatId} label="Định dạng" required>
                <Select
                  value={createFormat}
                  onChange={(e) => setCreateFormat(e.target.value as ScreenFormat)}
                >
                  {FORMATS.map((fmt) => (
                    <option key={fmt} value={fmt}>
                      {fmt}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field id={createRowsId} label="Số hàng" required>
                  <Input
                    type="number"
                    min={1}
                    max={100}
                    value={createRows}
                    onChange={(e) => setCreateRows(e.target.value)}
                  />
                </Field>
                <Field id={createColsId} label="Số cột" required>
                  <Input
                    type="number"
                    min={1}
                    max={100}
                    value={createCols}
                    onChange={(e) => setCreateCols(e.target.value)}
                  />
                </Field>
              </div>
            </div>
            <div className="flex justify-end gap-3 border-t border-aisle pt-4">
              <Button variant="secondary" disabled={creating} onClick={() => setShowCreate(false)}>
                Huỷ
              </Button>
              <Button type="submit" busy={creating} busyLabel="Đang tạo…">
                Tạo phòng chiếu
              </Button>
            </div>
          </form>
        </Panel>
      )}

      {isLoading ? (
        <LoadingSkeleton rows={4} label="Đang tải danh sách phòng chiếu" />
      ) : isError ? (
        <ErrorState
          title="Không tải được danh sách phòng chiếu"
          description={currentList.errorMessage ?? 'Không thể kết nối máy chủ.'}
          onRetry={() => setAttempt((n) => n + 1)}
        />
      ) : rooms.length === 0 ? (
        <EmptyState
          title="Chưa có phòng chiếu nào"
          description="Tạo phòng chiếu đầu tiên để bắt đầu thiết kế sơ đồ ghế và xếp lịch chiếu."
          action={<Button onClick={() => setShowCreate(true)}>Thêm phòng chiếu mới</Button>}
        />
      ) : (
        <div>
          <DataTable
            columns={columns}
            rows={rooms}
            rowKey={(r) => r.id}
            caption="Danh sách phòng chiếu của rạp"
          />
          <CursorPagination hasMore={nextCursor !== null} loading={loadingMore} onLoadMore={handleLoadMore} />
        </div>
      )}

      {activeRoom && (
        <>
          <Panel>
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-aisle pb-4">
              <div>
                <h2 className="display-wide text-step-2 font-bold">
                  Thông tin phòng: {activeRoom.name}
                </h2>
                <p className="mt-1 text-caption text-dust">
                  Phiên bản hiện tại: v{activeRoom.version} (expectedVersion sẽ được gửi khi cập nhật).
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setActiveRoom(null)}>
                Đóng trình chỉnh sửa
              </Button>
            </div>

            {metaError && (
              <div className="mt-4">
                <Notice
                  tone="error"
                  title={metaError.title}
                  action={
                    metaError.code === 'VERSION_CONFLICT' ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        busy={loadingRoomId === activeRoom.id}
                        onClick={() => void openRoom(activeRoom.id)}
                      >
                        Tải lại phòng mới nhất
                      </Button>
                    ) : undefined
                  }
                >
                  {metaError.message}
                </Notice>
              </div>
            )}

            <form onSubmit={(e) => void handleSaveMeta(e)} noValidate className="mt-5 grid gap-5">
              <div className="grid gap-5 md:grid-cols-3">
                <Field id={metaNameId} label="Tên phòng chiếu" required>
                  <Input
                    value={metaName}
                    maxLength={100}
                    onChange={(e) => setMetaName(e.target.value)}
                  />
                </Field>
                <Field id={metaFormatId} label="Định dạng chiếu" required>
                  <Select
                    value={metaFormat}
                    onChange={(e) => setMetaFormat(e.target.value as ScreenFormat)}
                  >
                    {FORMATS.map((fmt) => (
                      <option key={fmt} value={fmt}>
                        {fmt}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field id={metaStatusId} label="Trạng thái vận hành" required>
                  <Select
                    value={metaStatus}
                    onChange={(e) => setMetaStatus(e.target.value as RoomOperationalStatus)}
                  >
                    <option value="ACTIVE">Đang hoạt động</option>
                    <option value="INACTIVE">Ngưng hoạt động</option>
                  </Select>
                </Field>
              </div>
              <div className="flex justify-end">
                <Button type="submit" busy={savingMeta} busyLabel="Đang lưu…">
                  Lưu thông tin phòng
                </Button>
              </div>
            </form>
          </Panel>

          <Panel>
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-aisle pb-4">
              <div>
                <h2 className="display-wide text-step-2 font-bold">Trình sửa sơ đồ ghế 2D</h2>
                <p className="mt-1 text-caption text-dust">
                  Chọn công cụ bên dưới rồi nhấp vào từng ô trên lưới để tạo lối đi, đổi loại ghế hoặc đánh dấu tạm ngưng.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" onClick={handleFillEmptyCells}>
                  Điền ghế vào ô trống
                </Button>
                <Button variant="secondary" size="sm" onClick={handleAutoRelabel}>
                  Đặt lại nhãn tự động
                </Button>
                <Button variant="ghost" size="sm" onClick={() => hydrateWorkspace(activeRoom)}>
                  Hoàn tác thay đổi
                </Button>
              </div>
            </div>

            {layoutError && (
              <div className="mt-4">
                <Notice
                  tone="error"
                  title={layoutError.title}
                  action={
                    layoutError.code === 'VERSION_CONFLICT' ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        busy={loadingRoomId === activeRoom.id}
                        onClick={() => void openRoom(activeRoom.id)}
                      >
                        Tải lại phòng mới nhất
                      </Button>
                    ) : undefined
                  }
                >
                  {layoutError.message}
                </Notice>
              </div>
            )}

            {duplicateLabels.size > 0 && (
              <div className="mt-4">
                <Notice tone="warning" title="Phát hiện nhãn ghế trùng lặp">
                  Các nhãn đang bị trùng: {[...duplicateLabels].join(', ')}. Máy chủ sẽ từ chối với lỗi 422 DUPLICATE_SEAT_LABEL nếu chưa xử lý.
                </Notice>
              </div>
            )}

            <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
              <div className="flex flex-wrap items-end gap-3">
                <div className="w-28">
                  <Field id={dimRowsId} label="Số hàng">
                    <Input
                      type="number"
                      min={1}
                      max={100}
                      value={rowsInput}
                      onChange={(e) => setRowsInput(e.target.value)}
                    />
                  </Field>
                </div>
                <div className="w-28">
                  <Field id={dimColsId} label="Số cột">
                    <Input
                      type="number"
                      min={1}
                      max={100}
                      value={colsInput}
                      onChange={(e) => setColsInput(e.target.value)}
                    />
                  </Field>
                </div>
                <Button variant="secondary" onClick={handleApplyDimensions}>
                  Áp dụng kích thước
                </Button>
              </div>

              <div className="flex flex-wrap gap-x-5 gap-y-1 text-caption text-dust tabular">
                <span>Tổng ghế: <strong className="text-screen">{layoutStats.total}</strong></span>
                <span>Thường: <strong className="text-screen">{layoutStats.regular}</strong></span>
                <span>VIP: <strong className="text-screen">{layoutStats.vip}</strong></span>
                <span>Ghế đôi: <strong className="text-screen">{layoutStats.sweetbox}</strong></span>
                <span>Tạm ngưng: <strong className="text-velvet">{layoutStats.outOfService}</strong></span>
                <span>Lối đi: <strong className="text-screen">{layoutStats.aisles}</strong></span>
              </div>
            </div>

            <div role="group" aria-label="Công cụ chỉnh sửa sơ đồ ghế" className="mt-5 flex flex-wrap gap-2">
              {BRUSH_OPTIONS.map((opt) => {
                const active = brush === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    title={opt.hint}
                    onClick={() => setBrush(opt.id)}
                    className={`rounded-control border px-3.5 py-2 text-caption font-semibold transition-colors duration-150 ${
                      active
                        ? 'border-lamp bg-lamp text-house'
                        : 'border-seat-line bg-house text-screen hover:border-lamp'
                    }`}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>

            {selectedSeat && (
              <div className="mt-5 rounded-control border border-seat-line bg-house p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-screen">
                    Chỉnh sửa ghế tại Hàng {selectedSeat.row}, Cột {selectedSeat.number}
                  </p>
                  <Button variant="ghost" size="sm" onClick={() => setSelectedCell(null)}>
                    Bỏ chọn
                  </Button>
                </div>
                <div className="mt-3 grid gap-4 sm:grid-cols-3">
                  <Field id={seatLabelId} label="Nhãn ghế">
                    <Input
                      value={selectedSeat.label}
                      maxLength={20}
                      onChange={(e) => updateSelectedSeat({ label: e.target.value })}
                    />
                  </Field>
                  <Field id={seatTypeId} label="Loại ghế">
                    <Select
                      value={selectedSeat.type}
                      onChange={(e) => updateSelectedSeat({ type: e.target.value as SeatType })}
                    >
                      <option value="REGULAR">{SEAT_TYPE_LABEL.REGULAR}</option>
                      <option value="VIP">{SEAT_TYPE_LABEL.VIP}</option>
                      <option value="SWEETBOX">{SEAT_TYPE_LABEL.SWEETBOX}</option>
                    </Select>
                  </Field>
                  <Field id={seatStatusId} label="Trạng thái ghế">
                    <Select
                      value={selectedSeat.operationalStatus}
                      onChange={(e) =>
                        updateSelectedSeat({ operationalStatus: e.target.value as SeatOperationalStatus })
                      }
                    >
                      <option value="ACTIVE">Đang hoạt động</option>
                      <option value="OUT_OF_SERVICE">Tạm ngưng phục vụ</option>
                    </Select>
                  </Field>
                </div>
              </div>
            )}

            <div className="mt-6 overflow-x-auto pb-2">
              <div className="mx-auto w-fit min-w-full">
                <div className="mb-5 rounded-control border border-aisle bg-house py-2 text-center text-caption font-semibold text-dust">
                  Màn hình (Hàng 1 gần màn hình nhất)
                </div>

                <div className="grid gap-1.5">
                  <div
                    className="grid items-center gap-1.5"
                    style={{ gridTemplateColumns: `3.25rem repeat(${draftCols}, minmax(3.25rem, 1fr))` }}
                  >
                    <span className="text-caption text-dust" />
                    {Array.from({ length: draftCols }, (_, idx) => (
                      <span key={idx + 1} className="tabular text-center text-caption text-dust">
                        {idx + 1}
                      </span>
                    ))}
                  </div>

                  {Array.from({ length: draftRows }, (_, rIdx) => {
                    const r = rIdx + 1
                    return (
                      <div
                        key={r}
                        className="grid items-center gap-1.5"
                        style={{ gridTemplateColumns: `3.25rem repeat(${draftCols}, minmax(3.25rem, 1fr))` }}
                      >
                        <span className="tabular pr-1 text-right text-caption font-semibold text-dust">
                          {rowCode(r)}
                        </span>
                        {Array.from({ length: draftCols }, (_, cIdx) => {
                          const c = cIdx + 1
                          const key = cellKey(r, c)
                          const seat = seatGrid.get(key)
                          const isSelected = selectedCell === key
                          const isDup = seat ? duplicateLabels.has(seat.label.trim()) : false
                          const aria = seat
                            ? `Hàng ${r} cột ${c}, ghế ${seat.label}, ${SEAT_TYPE_LABEL[seat.type]}, ${
                                seat.operationalStatus === 'OUT_OF_SERVICE' ? 'tạm ngưng phục vụ' : 'đang hoạt động'
                              }`
                            : `Hàng ${r} cột ${c}, lối đi trống`
                          return (
                            <button
                              key={key}
                              type="button"
                              aria-label={aria}
                              data-row={r}
                              data-col={c}
                              onClick={() => handleCellClick(r, c)}
                              className={`flex h-11 flex-col items-center justify-center rounded-control border px-1 text-caption transition-colors duration-100 ${seatCellStyle(
                                seat,
                                isSelected,
                                isDup,
                              )}`}
                            >
                              {seat ? (
                                <>
                                  <span className="tabular leading-tight">{seat.label}</span>
                                  <span className="text-[10px] leading-none opacity-80">
                                    {seat.operationalStatus === 'OUT_OF_SERVICE'
                                      ? 'Ngưng'
                                      : seat.type === 'VIP'
                                        ? 'VIP'
                                        : seat.type === 'SWEETBOX'
                                          ? 'Đôi'
                                          : 'Thường'}
                                  </span>
                                </>
                              ) : (
                                <span aria-hidden="true">Lối đi</span>
                              )}
                            </button>
                          )
                        })}
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-aisle pt-4">
              <div className="flex flex-wrap items-center gap-4 text-caption text-dust">
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block size-3.5 rounded-sm border border-seat-line bg-house" /> Ghế thường
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block size-3.5 rounded-sm border border-lamp/70 bg-lamp/15" /> Ghế VIP
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block size-3.5 rounded-sm border border-moss/70 bg-moss/15" /> Ghế đôi
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block size-3.5 rounded-sm border border-velvet/70 bg-velvet/10" /> Tạm ngưng
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block size-3.5 rounded-sm border border-dashed border-aisle" /> Lối đi
                </span>
              </div>

              <Button busy={savingLayout} busyLabel="Đang lưu sơ đồ…" onClick={() => void handleSaveLayout()}>
                Lưu sơ đồ ghế
              </Button>
            </div>
          </Panel>
        </>
      )}
    </div>
  )
}
