import { useEffect, useState } from 'react'
import { copyText } from '../../lib/clipboard'

/** Dashed coupon field with the code and "Chép mã". */
export function CopyCode({ code }: { code: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle')

  useEffect(() => {
    if (state === 'idle') return
    const timer = window.setTimeout(() => setState('idle'), 2500)
    return () => window.clearTimeout(timer)
  }, [state])

  return (
    <button
      type="button"
      data-offer-code={code}
      aria-label={`Chép mã ${code}`}
      onClick={() => void copyText(code).then((ok) => setState(ok ? 'done' : 'failed'))}
      className="flex min-h-11 w-full items-center justify-between gap-3 rounded-control border-[1.5px] border-dashed border-seat-line px-3.5 transition-colors duration-150 hover:border-lamp hover:bg-lamp/10"
    >
      <span className="display-wide select-all font-bold">{code}</span>
      <span role="status" className="text-caption font-semibold text-dust">
        {state === 'done' ? 'Đã chép' : state === 'failed' ? 'Hãy chép tay' : 'Chép mã'}
      </span>
    </button>
  )
}
