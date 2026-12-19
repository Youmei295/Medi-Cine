import { useEffect, useRef, useState } from 'react'
import { listAdminPriceRules } from '../../api/adminPricing'
import { SeatTypeIcon } from '../../components/admin/SeatTypeIcon'
import { SEAT_TYPE_LABEL } from '../../components/seat-map/seatVisual'
import { ErrorState, Notice } from '../../components/ui'
import { CatalogueIcon } from './CatalogueControls'
import { PriceRuleEditor, type PricingCell } from './PriceRuleEditor'
import { formatVnd } from '../../lib/format'
import { usePageTitle } from '../../lib/pageTitle'
import type { PriceRule, PricingCategory, SeatType } from '../../types/api'

const seatTypes: SeatType[] = ['REGULAR', 'VIP', 'SWEETBOX']
const SEAT_TYPE_META: Record<SeatType, string> = {
  REGULAR: '1 chỗ ngồi',
  VIP: '1 chỗ ngồi',
  SWEETBOX: '2 chỗ / 1 vé',
}

const columns: { category: PricingCategory; label: string }[] = [
  { category: 'WEEKDAY', label: 'Ngày thường' },
  { category: 'WEEKEND', label: 'Cuối tuần' },
  { category: 'EARLY', label: 'Suất sớm' },
]

const totalCells = seatTypes.length * columns.length

type PricingState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; rules: PriceRule[] }

function splitVnd(amount: number): [string, string] {
  const formatted = formatVnd(amount)
  const currencyIndex = formatted.lastIndexOf('₫')
  if (currencyIndex === -1) return [formatted, '']
  return [formatted.slice(0, currencyIndex), formatted.slice(currencyIndex)]
}

function CellEditIcon({ missing }: { missing: boolean }) {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
      {missing ? (
        <path d="M12 5v14M5 12h14" />
      ) : (
        <path d="M14 5l5 5M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z" />
      )}
    </svg>
  )
}

export default function PricingPage() {
  usePageTitle('Quản lý giá vé')
  const [state, setState] = useState<PricingState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [cell, setCell] = useState<PricingCell | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const editorTrigger = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!cell) editorTrigger.current?.focus()
  }, [cell])

  function applyRule(rule: PriceRule) {
    setState((current) => {
      if (current.status !== 'ready') return current
      const otherRules = current.rules.filter((item) => item.seatType !== rule.seatType || item.category !== rule.category)
      return { status: 'ready', rules: [...otherRules, rule] }
    })
  }

  useEffect(() => {
    const controller = new AbortController()
    listAdminPriceRules(controller.signal).then(
      (rules) => {
        if (!controller.signal.aborted) setState({ status: 'ready', rules })
      },
      () => {
        if (!controller.signal.aborted) setState({ status: 'error' })
      },
    )
    return () => controller.abort()
  }, [attempt])

  const [help, setHelp] = useState<PricingCategory | 'ALL' | null>(null)

  function retry() {
    setAnnouncement('')
    setState({ status: 'loading' })
    setAttempt((previous) => previous + 1)
  }

  const configuredCount = state.status === 'ready'
    ? seatTypes.reduce(
        (count, seatType) =>
          count + columns.filter(({ category }) => state.rules.some((item) => item.seatType === seatType && item.category === category)).length,
        0,
      )
    : 0

  return (
    <section className="@container min-w-0 max-w-5xl space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="display-wide text-step-1 font-bold sm:text-step-2">Quản lý giá vé</h1>
        <button type="button" aria-label="Làm mới" title="Làm mới" disabled={state.status === 'loading'}
          className="grid size-10 place-items-center rounded-control border border-seat-line text-dust transition-colors hover:border-lamp hover:text-screen disabled:opacity-50"
          onClick={retry}>
          <CatalogueIcon name="refresh" />
        </button>
      </header>

      {state.status === 'ready' && (
        <div className="-mt-2 flex flex-wrap items-center justify-between gap-2 text-caption text-dust">
          {configuredCount === totalCells ? (
            <span className="inline-flex items-center gap-2 text-moss">
              <span className="size-2 rounded-full bg-current" />Đã thiết lập đủ {totalCells} mức giá
            </span>
          ) : (
            <span className="inline-flex items-center gap-2 text-lamp">
              <CatalogueIcon name="warning" /> Còn {totalCells - configuredCount} mức giá chưa thiết lập
            </span>
          )}
          <span>Đơn vị <strong className="text-screen">VND</strong></span>
        </div>
      )}

      {announcement && <Notice tone="success" title={announcement} />}
      {state.status === 'loading' && <span role="status" className="sr-only">Đang tải bảng giá vé</span>}

      {state.status === 'error' ? (
        <ErrorState title="Chưa tải được bảng giá" description="Kiểm tra kết nối rồi bấm &quot;Thử lại&quot; để tải lại bảng giá vé." onRetry={retry} />
      ) : (
        <>
          {state.status === 'ready' && state.rules.length === 0 && (
            <Notice tone="info" title="Chưa có giá vé cho các loại ghế và suất chiếu.">
              Bấm vào từng ô trong bảng bên dưới để thêm mức giá đầu tiên.
            </Notice>
          )}
          <div className="overflow-hidden rounded-panel border border-aisle bg-wall">
            <div role="region" aria-label="Bảng giá vé">
              <button type="button" className="px-4 py-3 text-caption font-semibold text-lamp @min-[42rem]:hidden"
                aria-expanded={!!help} aria-controls="pricing-help" onClick={() => setHelp(help ? null : 'ALL')}>
                Cách áp dụng khung giá {help ? '−' : '+'}
              </button>
              <p id="pricing-help" hidden={!help} className="border-b border-aisle bg-house/40 px-4 py-3 text-caption text-dust">
                Quản trị viên chọn khung giá khi xếp lịch chiếu.{' '}
                {help === 'ALL' ? 'Giá vé phụ thuộc vào loại ghế và khung giá đã chọn cho suất đó.'
                  : <>Cột này áp dụng cho các suất được gán khung giá “{columns.find((item) => item.category === help)?.label}”.</>}
              </p>
              <table aria-busy={state.status === 'loading'} className="block w-full table-fixed border-collapse @min-[42rem]:table">
                <caption className="sr-only">Giá vé theo loại ghế và loại suất chiếu</caption>
                <colgroup className="@max-[42rem]:hidden">
                  <col className="w-[28%]" />
                  <col className="w-[24%]" />
                  <col className="w-[24%]" />
                  <col className="w-[24%]" />
                </colgroup>
                <thead className="@max-[42rem]:hidden border-b border-aisle text-caption text-dust">
                  <tr>
                    <th scope="col" className="px-5 py-3.5 text-left font-medium">Loại ghế</th>
                    {columns.map(({ category, label }) => (
                      <th key={category} scope="col" className="px-5 py-3.5 text-right font-medium">
                        <button type="button" className="inline-flex items-center gap-2 py-1 hover:text-lamp aria-expanded:text-lamp"
                          aria-controls="pricing-help" aria-expanded={help === category}
                          onClick={() => setHelp(help === category ? null : category)}>
                          {label}
                          <span aria-hidden="true" className="grid size-4 place-items-center rounded-full border text-xs">i</span>
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="@max-[42rem]:block divide-y divide-aisle">
                  {seatTypes.map((seatType) => (
                    <tr data-row-key={seatType} key={seatType} className="@max-[42rem]:block @max-[42rem]:pb-2 @min-[42rem]:hover:bg-house/40">
                      <th scope="row" className="px-4 py-3 text-left font-normal @max-[42rem]:block @max-[42rem]:bg-house/40 @min-[42rem]:px-5 @min-[42rem]:py-4">
                        <div className="flex items-center gap-3">
                          <SeatTypeIcon seatType={seatType} />
                          <div>
                            <span className="block font-semibold text-screen">{SEAT_TYPE_LABEL[seatType]}</span>
                            <span className="mt-0.5 block text-caption text-dust">{SEAT_TYPE_META[seatType]}</span>
                          </div>
                        </div>
                      </th>
                      {columns.map(({ category, label }) => {
                        const rule = state.status === 'ready'
                          ? state.rules.find((item) => item.seatType === seatType && item.category === category)
                          : undefined
                        const priceParts = rule ? splitVnd(rule.amount) : null
                        return (
                          <td key={category} className="px-2 text-right tabular-nums @max-[42rem]:block @min-[42rem]:py-2.5">
                            {state.status === 'loading' ? (
                              <div className="flex justify-end px-3 py-2.5">
                                <span aria-hidden="true" className="block h-6 w-24 rounded-control bg-aisle" />
                              </div>
                            ) : (
                              <button
                                type="button"
                                id={`pricing-${seatType.toLowerCase()}-${category.toLowerCase()}`}
                                aria-label={`${rule ? 'Sửa giá' : 'Thêm giá'} — ${SEAT_TYPE_LABEL[seatType]}, ${label}`}
                                onClick={(event) => {
                                  editorTrigger.current = event.currentTarget
                                  setAnnouncement('')
                                  setCell({ seatType, category, categoryLabel: label, rule })
                                }}
                                className={`group/cell w-full flex min-h-12 cursor-pointer items-center justify-end gap-2 rounded-control border px-3 py-2 text-right transition-colors focus-visible:border-lamp focus-visible:bg-lamp/10 focus-visible:outline-none ${
                                  rule
                                    ? 'border-transparent hover:border-lamp hover:bg-lamp/10'
                                    : 'border-dashed border-seat-line/50 hover:border-lamp hover:bg-lamp/10'
                                }`}
                              >
                                <span className="mr-auto text-left text-caption text-dust @min-[42rem]:hidden">{label}</span>
                                {priceParts ? (
                                  <span className="min-w-0 wrap-anywhere font-semibold text-screen @min-[48rem]:text-lg">
                                    {priceParts[0]}
                                    <span className="font-normal text-dust">{priceParts[1]}</span>
                                  </span>
                                ) : (
                                  <span className="text-sm text-dust transition-colors group-hover/cell:text-screen group-focus-visible/cell:text-screen">
                                    Chưa có giá
                                  </span>
                                )}
                                <span
                                  aria-hidden="true"
                                  className="inline-flex items-center gap-1 text-caption font-medium text-dust/70 transition-colors group-hover/cell:text-lamp group-focus-visible/cell:text-lamp"
                                >
                                  <CellEditIcon missing={!rule} />
                                </span>
                              </button>
                            )}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="flex items-start gap-2 border-t border-aisle px-5 py-3.5 text-caption text-dust">
              <svg aria-hidden="true" className="my-0.5 size-4 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor"
                strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 2.25a5.75 5.75 0 1 0 0 11.5 5.75 5.75 0 1 0 0-11.5Zm0 3.25h.01M8 7.75v3" />
              </svg>
              <span>Các đơn đã tạo giữ nguyên giá cũ. Giá mới chỉ áp dụng cho các lượt báo giá sau.</span>
            </p>
          </div>
        </>
      )}
      {cell && (
        <PriceRuleEditor cell={cell} onClose={() => setCell(null)} onRefresh={applyRule}
          onSaved={(rule) => {
            applyRule(rule)
            setAnnouncement(`Đã lưu giá ${formatVnd(rule.amount)} cho ${SEAT_TYPE_LABEL[cell.seatType].toLowerCase()}, ${cell.categoryLabel.toLowerCase()}.`)
            setCell(null)
          }}
        />
      )}
    </section>
  )
}
