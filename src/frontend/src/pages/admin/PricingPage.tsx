import { useEffect, useRef, useState } from 'react'
import { listAdminPriceRules } from '../../api/adminPricing'
import { SEAT_TYPE_LABEL } from '../../components/seat-map/seatVisual'
import { Button, ErrorState, Panel } from '../../components/ui'
import { PriceRuleEditor, type PricingCell } from './PriceRuleEditor'
import { formatVnd } from '../../lib/format'
import { usePageTitle } from '../../lib/pageTitle'
import type { PriceRule, PricingCategory, SeatType } from '../../types/api'

const seatTypes: SeatType[] = ['REGULAR', 'VIP', 'SWEETBOX']
const columns: { category: PricingCategory; label: string }[] = [
  { category: 'WEEKDAY', label: 'Ngày thường' },
  { category: 'WEEKEND', label: 'Cuối tuần' },
  { category: 'EARLY', label: 'Suất sớm' },
]

type PricingState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; rules: PriceRule[] }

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

  function retry() {
    setState({ status: 'loading' })
    setAttempt((previous) => previous + 1)
  }

  return (
    <section className="min-w-0 space-y-6">
      <h1 className="display-wide text-step-3 font-bold">Quản lý giá vé</h1>
      {state.status === 'error' ? (
        <ErrorState title="Chưa tải được bảng giá" description="Kiểm tra kết nối rồi bấm &quot;Thử lại&quot; để tải lại bảng giá vé." onRetry={retry} />
      ) : (
        <Panel compact>
          <div role="status">
            {announcement && <p className="mb-4">{announcement}</p>}
            {state.status === 'loading' && <span className="sr-only">Đang tải bảng giá vé</span>}
            {state.status === 'ready' && state.rules.length === 0 && (
              <p className="mb-4 text-dust">Chưa có giá vé cho các loại ghế và suất chiếu.</p>
            )}
          </div>
          <div role="region" aria-label="Bảng giá vé" tabIndex={0} className="overflow-x-auto">
            <table aria-busy={state.status === 'loading'} className="w-full min-w-[34rem] border-collapse">
              <caption className="sr-only">Giá vé theo loại ghế và loại suất chiếu</caption>
              <thead className="text-dust">
                <tr>
                  <th scope="col" className="px-3 py-3 text-left font-medium">Loại ghế</th>
                  {columns.map(({ category, label }) => (
                    <th key={category} scope="col" className="px-3 py-3 text-right font-medium">{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {seatTypes.map((seatType) => (
                  <tr data-row-key={seatType} key={seatType} className="border-t border-aisle">
                    <th scope="row" className="px-3 py-5 text-left font-semibold">{SEAT_TYPE_LABEL[seatType]}</th>
                    {columns.map(({ category, label }) => {
                      const rule = state.status === 'ready' && state.rules.find(
                        (item) => item.seatType === seatType && item.category === category,
                      )
                      return (
                        <td key={category} className="px-3 py-5 text-right tabular-nums">
                          {state.status === 'loading' ? (
                            <span aria-hidden="true" className="ml-auto block h-5 w-20 rounded bg-aisle" />
                          ) : rule ? formatVnd(rule.amount) : (
                            <span className="text-dust">Chưa có giá</span>
                          )}
                          {state.status === 'ready' && (
                            <div className="mt-2">
                              <Button id={`pricing-${seatType.toLowerCase()}-${category.toLowerCase()}`} size="sm" variant="secondary"
                                aria-label={`${rule ? 'Sửa giá' : 'Thêm giá'} — ${SEAT_TYPE_LABEL[seatType]}, ${label}`}
                                onClick={(event) => {
                                  editorTrigger.current = event.currentTarget
                                  setAnnouncement('')
                                  setCell({ seatType, category, categoryLabel: label, rule: rule || undefined })
                                }}
                              >
                                {rule ? 'Sửa giá' : 'Thêm giá'}
                              </Button>
                            </div>
                          )}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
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
