import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  createRoomApi,
  getAdminRoomApi,
  listAdminRoomsApi,
  replaceRoomLayoutApi,
  updateRoomApi,
} from '../../api/adminRooms'
import { countUnfinishedShowtimes } from '../../api/adminShowtimes'
import RoomLayoutGrid, { RoomLayoutLegend, RoomLayoutTools, type BrushTool } from '../../components/admin/room-layout/RoomLayoutGrid'
import { cellKey, coveringSeat, coupleIssues, keepsFootprint, placementError, rowCode, seatPosition } from '../../components/admin/room-layout/roomLayoutGeometry'
import {
  invalidLayout,
  invalidRoomFields,
  isRoomDimension,
  layoutWriteError,
  roomFieldIssue,
  roomReadError,
  roomWriteError,
  type RoomFormFailure,
} from '../../components/admin/room-layout/roomLayoutErrors'
import { FormErrorSummary } from '../../components/ui/StateViews'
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
  FormDialog,
  Panel,
  Select,
  StatusBadge,
  type Column,
} from '../../components/ui'
import { useCreateShortcut } from '../../hooks/useCreateShortcut'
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

function buildSeatMap(seats: SeatConfig[]): Map<string, SeatConfig> {
  const map = new Map<string, SeatConfig>()
  for (const s of seats) {
    map.set(cellKey(s.row, s.number), { ...s })
  }
  return map
}

/**
 * UC08 room management and seat layout editor (/admin/rooms).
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
  const [loadMoreError, setLoadMoreError] = useState<string>()

  // Create room form state
  const [showCreate, setShowCreate] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createFormat, setCreateFormat] = useState<ScreenFormat>('2D')
  const [createRows, setCreateRows] = useState('6')
  const [createCols, setCreateCols] = useState('10')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<RoomFormFailure | null>(null)

  // Feedback banner
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; title: string; message: string } | null>(null)

  // Active room being edited (fetched fresh via getAdminRoom)
  const [loadingRoomId, setLoadingRoomId] = useState<string | null>(null)
  const [activeRoom, setActiveRoom] = useState<AdminRoom | null>(null)
  const [unfinished, setUnfinished] = useState<number | null>(null)
  const structureLocked = unfinished !== 0

  // Metadata edit state
  const [editingRoom, setEditingRoom] = useState<AdminRoom | null>(null)
  // Unfinished showtimes of the room in the info dialog; undefined while counting, null when the count failed.
  const [editingUnfinished, setEditingUnfinished] = useState<number | null | undefined>(undefined)
  const editingIdRef = useRef<string | null>(null)
  const metaLocked = editingUnfinished !== 0
  const [metaName, setMetaName] = useState('')
  const [metaFormat, setMetaFormat] = useState<ScreenFormat>('2D')
  const [metaStatus, setMetaStatus] = useState<RoomOperationalStatus>('ACTIVE')
  const [savingMeta, setSavingMeta] = useState(false)
  const [metaError, setMetaError] = useState<RoomFormFailure | null>(null)

  // 2D seat layout draft state
  const [draftRows, setDraftRows] = useState(6)
  const [draftCols, setDraftCols] = useState(10)
  const [rowsInput, setRowsInput] = useState('6')
  const [colsInput, setColsInput] = useState('10')
  const [seatGrid, setSeatGrid] = useState<Map<string, SeatConfig>>(() => new Map())
  const [chosenBrush, setBrush] = useState<BrushTool>('REGULAR')
  const brush = structureLocked ? 'OUT_OF_SERVICE' : chosenBrush
  const [selectedCell, setSelectedCell] = useState<string | null>(null)
  const [savingLayout, setSavingLayout] = useState(false)
  const [layoutError, setLayoutError] = useState<RoomFormFailure | null>(null)
  const [gridFeedback, setGridFeedback] = useState<{ sequence: number; text: string } | null>(null)
  const [seatTypeError, setSeatTypeError] = useState<string>()

  function announceGrid(text: string) {
    setGridFeedback((previous) => ({ sequence: (previous?.sequence ?? 0) + 1, text }))
  }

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
          errorMessage: roomReadError(err, 'Danh sách phòng chiếu chưa sẵn sàng'),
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
    setDraftRows(room.rows)
    setDraftCols(room.columns)
    setRowsInput(String(room.rows))
    setColsInput(String(room.columns))
    setSeatGrid(buildSeatMap(room.seats))
    setSelectedCell(null)
    setLayoutError(null)
    setGridFeedback(null)
    setSeatTypeError(undefined)
  }, [])

  const editRoom = useCallback((room: AdminRoom) => {
    setEditingRoom(room)
    editingIdRef.current = room.id
    setEditingUnfinished(undefined)
    countUnfinishedShowtimes(room.id)
      .catch(() => null)
      .then((count) => { if (editingIdRef.current === room.id) setEditingUnfinished(count) })
    setMetaName(room.name)
    setMetaFormat(room.format)
    setMetaStatus(room.operationalStatus)
    setMetaError(null)
  }, [])

  function startCreate() {
    setCreateName('')
    setCreateFormat('2D')
    setCreateRows('6')
    setCreateCols('10')
    setCreateError(null)
    setShowCreate(true)
  }
  useCreateShortcut(true, startCreate)

  const openRoom = useCallback(
    async (roomId: string) => {
      setFeedback(null)
      setLoadingRoomId(roomId)
      try {
        const [fresh, count] = await Promise.all([
          getAdminRoomApi(roomId),
          countUnfinishedShowtimes(roomId).catch(() => null),
        ])
        setUnfinished(count)
        setBrush('REGULAR')
        upsertRoom(fresh)
        hydrateWorkspace(fresh)
      } catch (err: unknown) {
        setFeedback({
          tone: 'error',
          title: 'Không tải được chi tiết phòng chiếu',
          message: roomReadError(err, 'Chi tiết phòng chiếu chưa sẵn sàng'),
        })
      } finally {
        setLoadingRoomId(null)
      }
    },
    [hydrateWorkspace, upsertRoom],
  )

  const reloadList = () => {
    setLoadMoreError(undefined)
    setAttempt((n) => n + 1)
  }

  const handleLoadMore = useCallback(() => {
    if (!nextCursor || loadingMore) return
    setLoadMoreError(undefined)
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
      .catch((err: unknown) => setLoadMoreError(roomReadError(err, 'Chưa nhận được các phòng tiếp theo')))
      .finally(() => setLoadingMore(false))
  }, [nextCursor, loadingMore])

  const handleCreateRoom = async (e: FormEvent) => {
    e.preventDefault()
    setCreateError(null)

    const name = createName.trim()
    const rows = Number(createRows)
    const columns = Number(createCols)
    const issues = []
    if (!name || name.length > 100) issues.push(roomFieldIssue(createNameId, 'name'))
    if (!isRoomDimension(rows)) issues.push(roomFieldIssue(createRowsId, 'rows'))
    if (!isRoomDimension(columns)) issues.push(roomFieldIssue(createColsId, 'columns'))
    if (issues.length) {
      setCreateError(invalidRoomFields(issues))
      return
    }

    setCreating(true)
    try {
      const created = await createRoomApi({ name, format: createFormat, rows, columns })
      setUnfinished(0)
      setBrush('REGULAR')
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
      setCreateError(roomWriteError(err, { name: createNameId, format: createFormatId, rows: createRowsId, columns: createColsId }))
    } finally {
      setCreating(false)
    }
  }

  const handleSaveMeta = async (e: FormEvent) => {
    e.preventDefault()
    if (!editingRoom) return
    const name = metaName.trim()
    if (!name || name.length > 100) {
      setMetaError(invalidRoomFields([roomFieldIssue(metaNameId, 'name')]))
      return
    }

    setSavingMeta(true)
    setMetaError(null)
    try {
      const updated = await updateRoomApi(editingRoom.id, {
        expectedVersion: editingRoom.version,
        name,
        ...(!metaLocked && { format: metaFormat, operationalStatus: metaStatus }),
      })
      upsertRoom(updated)
      // Keep the seat draft and its version guard intact when editing metadata.
      if (activeRoom?.id === updated.id && activeRoom.version === editingRoom.version) setActiveRoom(updated)
      setEditingRoom(null)
      setFeedback({
        tone: 'success',
        title: `Đã cập nhật phòng “${updated.name}”`,
        message: 'Thông tin phòng đã được lưu.',
      })
    } catch (err: unknown) {
      setMetaError(roomWriteError(err, { name: metaNameId, format: metaFormatId, operationalStatus: metaStatusId }))
    } finally {
      setSavingMeta(false)
    }
  }

  const handleApplyDimensions = () => {
    const nextRows = Number(rowsInput)
    const nextCols = Number(colsInput)
    const issues = []
    if (!isRoomDimension(nextRows)) issues.push(roomFieldIssue(dimRowsId, 'rows'))
    if (!isRoomDimension(nextCols)) issues.push(roomFieldIssue(dimColsId, 'columns'))
    if (issues.length) {
      setLayoutError(invalidRoomFields(issues))
      return
    }
    const next = new Map<string, SeatConfig>()
    for (const [k, seat] of seatGrid) {
      if (seat.row <= nextRows && seat.number <= nextCols) {
        next.set(k, seat)
      }
    }
    const existing = new Set(coupleIssues(seatGrid, draftCols).map(({ key }) => key))
    const clipped = coupleIssues(next, nextCols).filter(({ key }) => !existing.has(key))
    if (clipped.length) {
      announceGrid(`Chưa áp dụng kích thước. ${clipped.map(({ message }) => message).join(' ')} Đổi các ghế này trước khi thu nhỏ.`)
      return
    }
    setLayoutError(null)
    setDraftRows(nextRows)
    setDraftCols(nextCols)
    setSeatGrid(next)
    setSelectedCell(null)
    setSeatTypeError(undefined)
    announceGrid(`Đã áp dụng kích thước ${nextRows} hàng, ${nextCols} cột.`)
  }

  const handleFillEmptyCells = () => {
    setSeatGrid((prev) => {
      const next = new Map(prev)
      const labels = new Set([...next.values()].map((s) => s.label))
      for (let r = 1; r <= draftRows; r += 1) {
        for (let c = 1; c <= draftCols; c += 1) {
          const key = cellKey(r, c)
          if (!next.has(key) && !coveringSeat(next, r, c)) {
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
    announceGrid('Đã điền ghế thường vào các ô trống ngoài ghế đôi.')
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
    announceGrid('Đã đặt lại nhãn ghế tự động.')
  }

  const handleCellClick = (row: number, col: number, rightHalf: boolean) => {
    const key = cellKey(row, col)
    setSeatTypeError(undefined)
    const existing = seatGrid.get(key)
    const position = seatPosition(row, col)
    const label = existing?.label.trim() || position

    if (brush === 'SELECT') {
      setSelectedCell(existing ? key : null)
      announceGrid(existing ? `Đã chọn ghế ${label} để chỉnh sửa.` : `Ô ${position} là lối đi. Chọn một ghế để chỉnh sửa.`)
      return
    }

    setLayoutError(null)
    if (brush === 'OUT_OF_SERVICE' && !existing) {
      announceGrid(`Ô ${position} là lối đi. Chọn một ghế để đổi trạng thái.`)
      return
    }
    if (brush !== 'AISLE' && brush !== 'OUT_OF_SERVICE') {
      const error = placementError(seatGrid, row, col + Number(rightHalf), draftCols, brush)
      // An existing seat may keep or shrink its footprint (a legacy overlap gets no worse),
      // so only a new seat or a wider type has to fit.
      if (error && (rightHalf || !keepsFootprint(existing, brush))) {
        announceGrid(error)
        return
      }
    }

    const next = new Map(seatGrid)
    if (brush === 'AISLE') {
      next.delete(key)
      if (selectedCell === key) setSelectedCell(null)
      announceGrid(`Ô ${position} là lối đi.`)
    } else if (brush === 'OUT_OF_SERVICE' && existing) {
      const toggled: SeatOperationalStatus = existing.operationalStatus === 'OUT_OF_SERVICE' ? 'ACTIVE' : 'OUT_OF_SERVICE'
      next.set(key, { ...existing, operationalStatus: toggled })
      announceGrid(`Ghế ${label} ${toggled === 'ACTIVE' ? 'đã mở lại' : 'đã tạm ngưng'}.`)
    } else if (brush !== 'OUT_OF_SERVICE') {
      if (existing) {
        next.set(key, { ...existing, type: brush, operationalStatus: 'ACTIVE' })
      } else {
        const existingLabels = new Set([...next.values()].map((seat) => seat.label))
        next.set(key, {
          id: newSeatUuid(),
          row,
          number: col,
          label: generateUniqueLabel(row, col, existingLabels),
          type: brush,
          operationalStatus: 'ACTIVE',
        })
      }
      announceGrid(`${next.get(key)?.label.trim() || position} thành ${SEAT_TYPE_LABEL[brush].replace(/^Ghế/, 'ghế')}.`)
    }
    setSeatGrid(next)
  }

  const selectedSeat = selectedCell ? seatGrid.get(selectedCell) ?? null : null

  const updateSelectedSeat = (patch: Partial<Pick<SeatConfig, 'label' | 'type' | 'operationalStatus'>>) => {
    if (!selectedCell || !selectedSeat) return
    if (patch.type && patch.type !== selectedSeat.type) {
      const error = placementError(seatGrid, selectedSeat.row, selectedSeat.number, draftCols, patch.type)
      if (error && !keepsFootprint(selectedSeat, patch.type)) {
        setSeatTypeError(error)
        announceGrid(error)
        return
      }
    }
    setSeatTypeError(undefined)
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

  const legacyCoupleIssues = useMemo(() => coupleIssues(seatGrid, draftCols), [seatGrid, draftCols])
  const originalCoupleIssues = useMemo(() => new Set(
    activeRoom ? coupleIssues(buildSeatMap(activeRoom.seats), activeRoom.columns).map(({ key }) => key) : [],
  ), [activeRoom])

  const layoutStats = useMemo(() => {
    let regular = 0
    let vip = 0
    let sweetbox = 0
    let outOfService = 0
    let covered = 0
    for (const s of seatList) {
      if (s.type === 'REGULAR') regular += 1
      else if (s.type === 'VIP') vip += 1
      else sweetbox += 1
      if (s.operationalStatus === 'OUT_OF_SERVICE') outOfService += 1
      if (s.type === 'SWEETBOX' && s.number < draftCols && !seatGrid.has(cellKey(s.row, s.number + 1))) covered += 1
    }
    const totalCells = draftRows * draftCols
    const aisles = Math.max(0, totalCells - seatList.length - covered)
    return { total: seatList.length, regular, vip, sweetbox, outOfService, aisles }
  }, [seatList, seatGrid, draftRows, draftCols])

  const handleSaveLayout = async (event: FormEvent) => {
    event.preventDefault()
    if (!activeRoom) return
    const newOverlaps = legacyCoupleIssues.filter(({ key }) => !originalCoupleIssues.has(key))
    const failure = invalidLayout(gridId, seatList, duplicateLabels, newOverlaps)
    if (failure) {
      setLayoutError(failure)
      return
    }

    setSavingLayout(true)
    setLayoutError(null)
    try {
      const updated = await replaceRoomLayoutApi(activeRoom.id, {
        expectedVersion: activeRoom.version,
        rows: draftRows,
        columns: draftCols,
        seats: structureLocked
          ? activeRoom.seats.map(seat => ({
              ...seat,
              operationalStatus: seatGrid.get(cellKey(seat.row, seat.number))?.operationalStatus ?? seat.operationalStatus,
            }))
          : seatList.map((s) => ({ ...s, label: s.label.trim() })),
      })
      upsertRoom(updated)
      hydrateWorkspace(updated)
      setFeedback({
        tone: 'success',
        title: `Đã lưu sơ đồ ghế phòng “${updated.name}”`,
        message: `${updated.seats.length} ghế trong sơ đồ ${updated.rows} hàng × ${updated.columns} cột.`,
      })
    } catch (err: unknown) {
      setLayoutError(layoutWriteError(err, { rows: dimRowsId, columns: dimColsId }, gridId, seatList))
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
            <p className="wrap-anywhere font-semibold text-screen">{room.name}</p>
            <p className="mt-0.5 text-caption text-dust">
              {room.seats.filter((s) => s.operationalStatus === 'OUT_OF_SERVICE').length > 0
                ? `${room.seats.filter((s) => s.operationalStatus === 'OUT_OF_SERVICE').length} ghế đang tạm ngưng`
                : 'Tất cả ghế đang hoạt động'}
            </p>
          </div>
        ),
      },
      {
        key: 'format',
        nowrap: true,
        header: 'Định dạng',
        render: (room) => <span>{room.format}</span>,
      },
      {
        key: 'dimensions',
        nowrap: true,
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
        nowrap: true,
        header: 'Tổng ghế',
        align: 'right',
        tabular: true,
        render: (room) => <span>{room.seats.length}</span>,
      },
      {
        key: 'status',
        nowrap: true,
        header: 'Trạng thái',
        render: (room) => <StatusBadge status={room.operationalStatus} />,
      },
      {
        key: 'actions',
        nowrap: true,
        header: 'Thao tác',
        align: 'right',
        render: (room) => (
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" size="sm" data-row-action="edit-info"
              disabled={savingLayout || loadingRoomId !== null} onClick={() => editRoom(room)}>
              Sửa thông tin
            </Button>
            <Button
              variant={activeRoom?.id === room.id ? 'primary' : 'secondary'}
              size="sm"
              busy={loadingRoomId === room.id}
              data-row-action="edit"
              onClick={() => void openRoom(room.id)}
            >
              {activeRoom?.id === room.id ? 'Đang chỉnh sửa' : 'Sửa sơ đồ'}
            </Button>
          </div>
        ),
      },
    ],
    [activeRoom?.id, loadingRoomId, openRoom, editRoom, savingLayout],
  )

  const createNameId = 'admin-room-create-name'
  const createFormatId = 'admin-room-create-format'
  const createRowsId = 'admin-room-create-rows'
  const createColsId = 'admin-room-create-columns'
  const metaNameId = 'admin-room-name'
  const metaFormatId = 'admin-room-format'
  const metaStatusId = 'admin-room-status'
  const dimRowsId = 'admin-room-layout-rows'
  const dimColsId = 'admin-room-layout-columns'
  const seatLabelId = 'admin-room-seat-label'
  const seatTypeId = 'admin-room-seat-type'
  const seatStatusId = 'admin-room-seat-status'
  const gridId = 'admin-room-grid'
  const selectedIssues = selectedCell ? layoutError?.seatIssues.get(selectedCell) : undefined
  const seatFieldError = (field: 'label' | 'type' | 'operationalStatus') =>
    selectedIssues?.find((issue) => issue.field === field)?.message

  const reloadRoom = activeRoom && (
    <Button
      variant="secondary"
      size="sm"
      busy={loadingRoomId === activeRoom.id}
      disabled={loadingRoomId !== null || savingMeta || savingLayout || creating}
      onClick={() => void openRoom(activeRoom.id)}
    >
      Tải lại phòng mới nhất
    </Button>
  )

  return (
    <div className="grid min-w-0 grid-cols-1 gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="display-wide text-step-3 font-bold">Quản lý phòng chiếu và sơ đồ ghế</h1>
          <p className="mt-1 text-dust">
            Cấu hình phòng chiếu, thiết kế lưới ghế 2D, tạo lối đi, gán loại ghế và đánh dấu ghế tạm ngưng phục vụ.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button variant="secondary" onClick={reloadList}>
            Làm mới
          </Button>
          <Button id="admin-room-create" onClick={startCreate}>Thêm phòng chiếu mới</Button>
        </div>
      </div>

      {feedback && (
        <Notice tone={feedback.tone} title={feedback.title}>
          {feedback.message}
        </Notice>
      )}

      {showCreate && (
        <FormDialog title="Thêm phòng chiếu mới" busy={creating} onClose={() => setShowCreate(false)}
          cancelId="admin-room-create-cancel" submitId="admin-room-create-save"
          submitLabel="Tạo phòng chiếu" onSubmit={handleCreateRoom}>
          <p className="mt-1 text-caption text-dust">
            Phòng mới sẽ khởi tạo lưới ghế thường mặc định; sau khi tạo bạn có thể tuỳ chỉnh lối đi và loại ghế.
          </p>

          <div className="grid gap-5">
            {createError && <FormErrorSummary errors={createError.links} message={createError.message} />}
            <div className="grid gap-5 md:grid-cols-2">
              <div>
                <Field id={createNameId} label="Tên phòng chiếu" required error={createError?.fieldErrors[createNameId]}>
                  <Input name="name"
                    value={createName}
                    maxLength={100}
                    placeholder="Ví dụ: Phòng 3 IMAX"
                    onChange={(e) => setCreateName(e.target.value)}
                  />
                </Field>
              </div>
              <Field id={createFormatId} label="Định dạng" required error={createError?.fieldErrors[createFormatId]}>
                <Select name="format"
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
              <div className="grid grid-cols-2 gap-3 md:col-span-2">
                <Field id={createRowsId} label="Số hàng" required error={createError?.fieldErrors[createRowsId]}>
                  <Input name="rowCount"
                    type="number"
                    min={1}
                    max={100}
                    value={createRows}
                    onChange={(e) => setCreateRows(e.target.value)}
                  />
                </Field>
                <Field id={createColsId} label="Số cột" required error={createError?.fieldErrors[createColsId]}>
                  <Input name="columnCount"
                    type="number"
                    min={1}
                    max={100}
                    value={createCols}
                    onChange={(e) => setCreateCols(e.target.value)}
                  />
                </Field>
              </div>
            </div>
          </div>
        </FormDialog>
      )}

      {isLoading ? (
        <LoadingSkeleton rows={4} label="Đang tải danh sách phòng chiếu" />
      ) : isError ? (
        <ErrorState
          title="Không tải được danh sách phòng chiếu"
          description={currentList.errorMessage ?? 'Không thể kết nối máy chủ.'}
          onRetry={reloadList}
        />
      ) : rooms.length === 0 ? (
        <EmptyState
          illustration="seats"
          title="Chưa có phòng chiếu nào"
          description="Tạo phòng chiếu đầu tiên để bắt đầu thiết kế sơ đồ ghế và xếp lịch chiếu."
          action={<Button id="admin-room-create-empty" onClick={startCreate}>Thêm phòng chiếu mới</Button>}
        />
      ) : (
        <div>
          <DataTable
            columns={columns}
            rows={rooms}
            rowKey={(r) => r.id}
            dataRowKey={(r) => r.name.trim()}
            caption="Danh sách phòng chiếu của rạp"
          />
          <CursorPagination buttonId="admin-rooms-load-more" hasMore={nextCursor !== null} loading={loadingMore} onLoadMore={handleLoadMore} />
          {loadMoreError && (
            <Notice
              tone="error" title="Không tải được thêm phòng chiếu" className="mt-3"
              action={<Button variant="secondary" size="sm" onClick={handleLoadMore}>Thử lại</Button>}
            >
              {loadMoreError}
            </Notice>
          )}
        </div>
      )}

      {editingRoom && (
        <FormDialog title={`Thông tin phòng ${editingRoom.name}`} busy={savingMeta || loadingRoomId !== null}
          onClose={() => setEditingRoom(null)} onSubmit={handleSaveMeta}
          submitId="admin-room-save" submitLabel="Lưu thông tin phòng">
          {metaError && (
            <div className="space-y-3">
              <FormErrorSummary errors={metaError.links} message={metaError.message} />
              {metaError.code === 'VERSION_CONFLICT' && (
                <Button variant="secondary" size="sm" busy={loadingRoomId === editingRoom.id}
                  onClick={async () => {
                    setLoadingRoomId(editingRoom.id)
                    try {
                      const fresh = await getAdminRoomApi(editingRoom.id)
                      upsertRoom(fresh)
                      editRoom(fresh)
                    } catch (err) {
                      setMetaError({ ...metaError, message: roomReadError(err, 'Không tải được thông tin phòng') })
                    } finally {
                      setLoadingRoomId(null)
                    }
                  }}>
                  Tải lại phòng mới nhất
                </Button>
              )}
            </div>
          )}
          {metaLocked && (
            <Notice tone="warning" title={editingUnfinished === undefined ? 'Đang kiểm tra lịch chiếu…'
              : editingUnfinished === null ? 'Chưa kiểm tra được lịch chiếu' : `Phòng có ${editingUnfinished} suất chiếu chưa kết thúc`}>
              Định dạng và trạng thái vận hành bị khoá khi phòng còn suất chiếu chưa kết thúc. Bạn vẫn đổi được tên phòng.
            </Notice>
          )}
          <div className="grid gap-5 sm:grid-cols-2">
            <Field id={metaNameId} label="Tên phòng chiếu" required error={metaError?.fieldErrors[metaNameId]}>
              <Input name="name"
                value={metaName}
                maxLength={100}
                onChange={(e) => setMetaName(e.target.value)}
              />
            </Field>
            <Field id={metaFormatId} label="Định dạng chiếu" required error={metaError?.fieldErrors[metaFormatId]}>
              <Select name="format"
                disabled={metaLocked}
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
            <Field id={metaStatusId} label="Trạng thái vận hành" required error={metaError?.fieldErrors[metaStatusId]}>
              <Select name="operationalStatus"
                disabled={metaLocked}
                value={metaStatus}
                onChange={(e) => setMetaStatus(e.target.value as RoomOperationalStatus)}
              >
                <option value="ACTIVE">Đang hoạt động</option>
                <option value="INACTIVE">Tạm ngưng hoạt động</option>
              </Select>
            </Field>
          </div>
        </FormDialog>
      )}

      {activeRoom && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="display-wide wrap-anywhere text-step-2 font-bold">{activeRoom.name}</h2>
            <Button variant="ghost" size="sm" onClick={() => setActiveRoom(null)}>
              Đóng trình chỉnh sửa
            </Button>
          </div>
          {structureLocked && (
            <Notice
              tone="warning"
              title={unfinished === null ? 'Chưa kiểm tra được lịch chiếu' : `Phòng có ${unfinished} suất chiếu chưa kết thúc`}
              action={unfinished === null ? reloadRoom : undefined}
            >
              {unfinished === null
                ? 'Cấu trúc phòng tạm khoá. Tải lại phòng để kiểm tra lịch chiếu.'
                : 'Cấu trúc phòng bị khoá cho đến khi các suất này kết thúc hoặc bị huỷ.'}
            </Notice>
          )}
          <Panel>
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-aisle pb-4">
              <div>
                <h2 className="display-wide text-step-2 font-bold">Trình sửa sơ đồ ghế 2D</h2>
                <p className="mt-1 text-caption text-dust">
                  {structureLocked
                    ? 'Bạn chỉ có thể tạm ngưng hoặc mở lại ghế. Máy chủ có thể từ chối lưu khi phòng còn suất chiếu.'
                    : 'Chọn công cụ bên dưới rồi nhấp vào từng ô trên lưới để tạo lối đi, đổi loại ghế hoặc đánh dấu tạm ngưng.'}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button id="admin-room-layout-fill" disabled={structureLocked} variant="secondary" size="sm" onClick={handleFillEmptyCells}>
                  Điền ghế vào ô trống
                </Button>
                <Button id="admin-room-layout-relabel" disabled={structureLocked} variant="secondary" size="sm" onClick={handleAutoRelabel}>
                  Đặt lại nhãn tự động
                </Button>
                <Button variant="ghost" size="sm" onClick={() => hydrateWorkspace(activeRoom)}>
                  Hoàn tác thay đổi
                </Button>
              </div>
            </div>

            <form
              onSubmit={handleSaveLayout}
              onKeyDown={(event) => {
                // Typing in a draft field must not submit the layout implicitly.
                if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault()
              }}
              noValidate
              className="min-w-0"
            >
              {layoutError && (
                <div className="mt-4 space-y-3">
                  <FormErrorSummary errors={layoutError.links} message={layoutError.message} />
                  {layoutError.code === 'VERSION_CONFLICT' && reloadRoom}
                </div>
              )}

              {legacyCoupleIssues.length > 0 && (
                <Notice tone="warning" title="Ghế đôi cần đủ hai ô" className="mt-4">
                  <ul className="list-disc space-y-1 pl-5">
                    {legacyCoupleIssues.map(({ key, message }) => <li key={key}>{message}</li>)}
                  </ul>
                  <p className="mt-2">Bạn vẫn có thể lưu các thay đổi khác của sơ đồ này.</p>
                </Notice>
              )}

              {duplicateLabels.size > 0 && (
                <div className="mt-4">
                  <Notice tone="warning" title="Phát hiện nhãn ghế trùng lặp">
                    Đổi các nhãn bị trùng hoặc bấm Đặt lại nhãn tự động trước khi lưu.
                  </Notice>
                </div>
              )}

              <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="w-28">
                    <Field id={dimRowsId} label="Số hàng" error={layoutError?.fieldErrors[dimRowsId]}>
                      <Input name="rowCount"
                        disabled={structureLocked}
                        type="number"
                        min={1}
                        max={100}
                        value={rowsInput}
                        onChange={(e) => setRowsInput(e.target.value)}
                      />
                    </Field>
                  </div>
                  <div className="w-28">
                    <Field id={dimColsId} label="Số cột" error={layoutError?.fieldErrors[dimColsId]}>
                      <Input name="columnCount"
                        disabled={structureLocked}
                        type="number"
                        min={1}
                        max={100}
                        value={colsInput}
                        onChange={(e) => setColsInput(e.target.value)}
                      />
                    </Field>
                  </div>
                  <Button id="admin-room-layout-apply-size" disabled={structureLocked} variant="secondary" onClick={handleApplyDimensions}>
                    Áp dụng kích thước
                  </Button>
                </div>

                <div className="flex flex-wrap gap-x-5 gap-y-1 text-caption text-dust tabular">
                  <span>Tổng ghế: <strong className="text-screen">{layoutStats.total}</strong></span>
                  <span>Thường: <strong className="text-screen">{layoutStats.regular}</strong></span>
                  <span>VIP: <strong className="text-screen">{layoutStats.vip}</strong></span>
                  <span>Ghế đôi: <strong className="text-screen">{layoutStats.sweetbox}</strong></span>
                  <span>Tạm ngưng: <strong className="text-screen">{layoutStats.outOfService}</strong></span>
                  <span>Lối đi: <strong className="text-screen">{layoutStats.aisles}</strong></span>
                </div>
              </div>

              <div className="mt-5">
                <RoomLayoutTools brush={brush} onChange={setBrush} structureLocked={structureLocked} />
              </div>

              {selectedSeat && (
                <div className="mt-5 rounded-control border border-seat-line bg-house p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-screen">
                      Chỉnh sửa ghế tại ô {seatPosition(selectedSeat.row, selectedSeat.number)}
                    </p>
                    <Button variant="ghost" size="sm" onClick={() => setSelectedCell(null)}>
                      Bỏ chọn
                    </Button>
                  </div>
                  <div className="mt-3 grid gap-4 sm:grid-cols-3">
                    <Field id={seatLabelId} label="Nhãn ghế" error={seatFieldError('label')}>
                      <Input name="label"
                        value={selectedSeat.label}
                        maxLength={20}
                        onChange={(e) => updateSelectedSeat({ label: e.target.value })}
                      />
                    </Field>
                    <Field id={seatTypeId} label="Loại ghế" error={seatTypeError ?? seatFieldError('type')}>
                      <Select name="seatType"
                        value={selectedSeat.type}
                        onChange={(e) => updateSelectedSeat({ type: e.target.value as SeatType })}
                      >
                        <option value="REGULAR">{SEAT_TYPE_LABEL.REGULAR}</option>
                        <option value="VIP">{SEAT_TYPE_LABEL.VIP}</option>
                        <option value="SWEETBOX">{SEAT_TYPE_LABEL.SWEETBOX} (2 người)</option>
                      </Select>
                    </Field>
                    <Field id={seatStatusId} label="Trạng thái ghế" error={seatFieldError('operationalStatus')}>
                      <Select name="operationalStatus"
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

              <div className="mt-5">
                <RoomLayoutGrid
                  key={activeRoom.id} id={gridId} roomName={activeRoom.name}
                  rows={draftRows} columns={draftCols} seats={seatGrid} duplicates={duplicateLabels}
                  selected={selectedCell} cellErrors={layoutError?.seatIssues} feedback={gridFeedback} onPaint={handleCellClick}
                />
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-between gap-4 border-t border-aisle pt-4">
                <RoomLayoutLegend />

                <Button id="admin-room-layout-save" type="submit" disabled={loadingRoomId !== null} busy={savingLayout} busyLabel="Đang lưu sơ đồ…">
                  Lưu sơ đồ ghế
                </Button>
              </div>
            </form>
          </Panel>
        </>
      )}
    </div>
  )
}
