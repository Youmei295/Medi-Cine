import { formatVnd } from '../../lib/format'
import type { ColumnDatum } from './columnChartData'

/**
 * Revenue columns for the admin reports (D36 rule 3): plain CSS bars in `sky`,
 * the data colour, over three guide lines. The table beside it stays the
 * source of the exact numbers, so the chart is one image with a short summary
 * for screen readers instead of a second copy of the table.
 */
export function ColumnChart({ data, summary }: { data: ColumnDatum[]; summary: string }) {
  const peak = Math.max(0, ...data.map((d) => d.value))
  const scale = peak > 0 ? peak : 1
  // Every label up to 10 columns; beyond that one in five plus the last, so they never collide.
  const showLabel = (i: number) => data.length <= 10 || i % 5 === 0 || i === data.length - 1
  const gap = data.length > 31 ? 'gap-px' : 'gap-1 sm:gap-1.5'

  return (
    <figure role="img" aria-label={summary} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
      <div aria-hidden="true" className="flex h-44 flex-col justify-between text-right text-caption text-dust tabular-nums">
        <span>{formatVnd(peak)}</span>
        <span>{formatVnd(Math.round(peak / 2))}</span>
        <span>0 ₫</span>
      </div>
      <div aria-hidden="true" className="relative h-44">
        <div className="absolute inset-0 flex flex-col justify-between">
          <span className="border-t border-dashed border-aisle" />
          <span className="border-t border-dashed border-aisle" />
          <span className="border-t border-seat-line" />
        </div>
        <ol className={`relative flex h-full items-end ${gap}`}>
          {data.map((d) => (
            <li key={d.key} title={`${d.label}: ${formatVnd(d.value)}`} className="group flex h-full min-w-0 flex-1 items-end">
              <span
                className={`block w-full rounded-t-[3px] transition-colors duration-150 ${
                  d.value > 0 ? 'bg-sky/75 group-hover:bg-sky' : 'bg-seat-line'
                }`}
                style={{ height: d.value > 0 ? `max(3px, ${(d.value / scale) * 100}%)` : '2px' }}
              />
            </li>
          ))}
        </ol>
      </div>
      <span aria-hidden="true" />
      <ol aria-hidden="true" className={`mt-2 flex text-caption text-dust tabular-nums ${gap}`}>
        {data.map((d, i) => (
          <li key={d.key} className="min-w-0 flex-1 overflow-visible whitespace-nowrap text-center">
            {showLabel(i) ? d.label : ''}
          </li>
        ))}
      </ol>
    </figure>
  )
}
