import { useEffect, useRef, useState } from 'react'
import { useCheckout, type CheckoutData } from './useCheckout'
import { useCheckoutReturn } from './useCheckoutReturn'

const scenarios = [
  ['success', 'Thành công', 'Ghi nhận thành công và gửi kết quả tới Medi-Cine.'],
  ['fail', 'Thất bại', 'Từ chối thanh toán. Backend không cấp vé từ kết quả này.'],
  ['timeout', 'Không phản hồi', 'Đơn tiếp tục chờ và hết hạn nếu chưa được xác nhận.'],
  ['delay', 'Thanh toán chậm', 'Chờ số giây đã chọn rồi báo thành công. Nếu đơn hết hạn trước đó, kết quả được đối soát.'],
  ['late', 'Thành công sau khi hết hạn', 'Gateway báo thành công sau hạn ít nhất 5 giây. Đơn hết hạn được đưa vào đối soát.'],
  ['duplicate', 'Callback trùng lặp', 'Gửi hai callback thành công giống nhau để kiểm tra chống xử lý trùng.'],
  ['conflict', 'Kết quả xung đột', 'Gửi thành công rồi thất bại để kiểm tra lưu bằng chứng và đối soát.'],
] as const

const icons = {
  qr: 'M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM15 15h2v2h-2zM21 15v6h-6M12 3v3M3 12h3M12 12h5M12 18v3',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
  arrow: 'M4 12h16M14 6l6 6-6 6',
  film: 'M3 4h18v16H3zM7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4',
}

function Icon({ name }: { name: keyof typeof icons }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[name]} /></svg>
}

function QrPanel({ data, amount }: { data: CheckoutData; amount: string }) {
  const qr = data.qr
  return <div id="qr-panel">
    <div className="qr-heading">
      <h3>Quét mã QR để xác nhận</h3>
      <p className="muted">Mở camera điện thoại để quét mã QR.</p>
    </div>
    {qr && <div className="qr-frame" role="img" aria-label="Mã QR mở giao dịch trên điện thoại">
      <svg viewBox={`0 0 ${qr.width} ${qr.width}`} shapeRendering="crispEdges" aria-hidden="true">
        <path d={qr.path} fill="#000" />
      </svg>
    </div>}
    <p className="qr-amount">{amount}</p>
    <p className="waiting"><span />Đang chờ thanh toán trên điện thoại</p>
    <ol className="qr-steps">
      <li>Quét bằng camera điện thoại.</li>
      <li>Kiểm tra số tiền và nhấn thanh toán.</li>
      <li>Trang này sẽ tự cập nhật kết quả.</li>
    </ol>
    <a className="secondary" id="mobile-link" href={data.mobileUrl}>Tiếp tục trên thiết bị này <Icon name="arrow" /></a>
    <p className="caption muted center">QR dùng cho mô phỏng, không chuyển tiền thật.</p>
  </div>
}

function PhonePanel({ reference, amount, checkout }: {
  reference: string
  amount: string
  checkout: ReturnType<typeof useCheckout>
}) {
  const [scenario, setScenario] = useState<string>('success')
  const [delay, setDelay] = useState('5')
  const [invalidDelay, setInvalidDelay] = useState(false)
  const delayInput = useRef<HTMLInputElement>(null)
  const description = scenarios.find(([value]) => value === scenario)?.[2]

  return <form onSubmit={event => {
    event.preventDefault()
    const seconds = Number(delay)
    if (scenario === 'delay' && (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400)) {
      setInvalidDelay(true)
      delayInput.current?.focus()
      return
    }
    void checkout.confirm(scenario, scenario === 'delay' ? seconds : 0)
  }} noValidate>
    <div className="phone-order">
      <span className="phone-icon"><Icon name="qr" /></span>
      <h3>Đơn thanh toán Medi-Cine</h3>
      <p className="muted">Số tiền cần thanh toán</p>
      <p className="phone-amount">{amount}</p>
      <p className="caption muted">Mã giao dịch</p>
      <p className="reference">{reference}</p>
      <p className="phone-timer caption muted">Thời gian còn lại <strong id="phone-countdown" role="timer">{checkout.countdown}</strong></p>
    </div>
    <details className="simulation">
      <summary>Kịch bản mô phỏng</summary>
      <label className="simulation-field" htmlFor="scenario">Kết quả giao dịch
        <select id="scenario" value={scenario} aria-describedby="scenario-description" onChange={event => {
          setScenario(event.target.value)
          setInvalidDelay(false)
        }}>
          {scenarios.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <p id="scenario-description" className="caption muted" role="status">{description}</p>
      <label className="simulation-field" id="delay-field" htmlFor="delay" hidden={scenario !== 'delay'}>
        Thời gian chờ (giây)
        <input ref={delayInput} id="delay" type="number" inputMode="numeric" min={1} max={86400} step={1}
          value={delay} aria-describedby={invalidDelay ? 'delay-error' : undefined}
          aria-invalid={invalidDelay || undefined} onChange={event => {
            setDelay(event.target.value)
            setInvalidDelay(false)
          }} />
        {invalidDelay && <span id="delay-error" className="caption" role="alert">Nhập số giây nguyên từ 1 đến 86.400.</span>}
      </label>
    </details>
    <button type="submit" className="primary" id="phone-pay" disabled={checkout.confirming}
      aria-busy={checkout.confirming}>Thanh toán mô phỏng {amount} <Icon name="arrow" /></button>
    <p className="caption muted center">Kết quả sẽ tự cập nhật trên máy tính của bạn.</p>
  </form>
}

function resultFor({ state, remaining, submitted }: ReturnType<typeof useCheckout>) {
  if (state.statusCode === '00') return {
    symbol: '✓', kind: 'success',
    title: state.acknowledged ? 'Đã gửi kết quả đến Medi-Cine' : 'Gateway đã ghi nhận thanh toán',
    detail: state.acknowledged
      ? 'Medi-Cine đã tiếp nhận kết quả mô phỏng. Quay lại trang đặt vé để xem trạng thái đơn.'
      : 'Đang chờ Medi-Cine tiếp nhận kết quả. Giao dịch đã được lưu để đối soát.',
  }
  if (state.statusCode === '02') return {
    symbol: '×', kind: 'failure', title: 'Thanh toán không thành công',
    detail: 'Giao dịch mô phỏng bị từ chối. Quay lại Medi-Cine để kiểm tra trạng thái đơn.',
  }
  if (!remaining) return {
    symbol: '!', kind: 'failure', title: submitted ? 'Đã hết thời hạn thanh toán' : 'Phiên thanh toán đã hết hạn',
    detail: submitted
      ? 'Chưa có kết quả xác nhận. Kết quả đến muộn được xử lý theo quy định đối soát.'
      : 'Quay lại Medi-Cine để kiểm tra đơn.',
  }
  if (submitted) return {
    symbol: '…', kind: 'pending', title: 'Đang xử lý giao dịch',
    detail: 'Yêu cầu đã được ghi nhận. Vui lòng chờ kết quả.',
  }
}

export function Checkout({ data }: { data: CheckoutData }) {
  const checkout = useCheckout(data)
  const booking = useCheckoutReturn(data.returnOrigins, data.mobile)
  const result = resultFor(checkout)
  const panel = useRef<HTMLDivElement>(null)
  const showResult = Boolean(result)
  const amount = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(data.amount)

  useEffect(() => {
    if (showResult && data.mobile) panel.current?.focus()
  }, [showResult, data.mobile])

  return <>
    <header className="header">
      <span className="brand"><Icon name="film" /><span>MEDI-CINE<span className="brand-pay"> / PAY</span></span></span>
      <span className="demo-badge">MÔ PHỎNG</span>
    </header>
    <main className={data.mobile ? 'shell mobile-confirm' : 'shell'}>
      <div className="intro">
        <h1>{data.mobile ? 'Xác nhận thanh toán' : 'Hoàn tất thanh toán'}</h1>
      </div>
      <div className="layout">
        <section className="panel payment-panel" aria-label="Phương thức thanh toán">
          <div className="panel-heading">
            <h2>{data.mobile ? 'Thanh toán trên điện thoại' : 'Thanh toán bằng QR'}</h2><Icon name="lock" />
          </div>
          {result ? <div id="result-panel" ref={panel} tabIndex={-1}>
            <div id="result-symbol" className={`result-symbol ${result.kind}`} aria-hidden="true">{result.symbol}</div>
            <h2 id="result-title">{result.title}</h2>
            <p className="muted" id="result-detail">{result.detail}</p>
            <p className="result-amount">{amount}</p>
            <p className="caption muted">Vé chỉ được cấp khi Medi-Cine xác nhận đơn đủ điều kiện.</p>
            <button className="primary" id="return-to-booking" type="button" disabled={booking.returning}
              onClick={booking.returnToBooking}>{booking.label} <Icon name="arrow" /></button>
            {booking.notice && <p className="caption muted center" role="status">{booking.notice}</p>}
          </div> : <div id="checkout-content">
            {data.mobile ? <PhonePanel reference={data.providerRef} amount={amount} checkout={checkout} />
              : <QrPanel data={data} amount={amount} />}
          </div>}
          {checkout.error && <p id="request-error" className="request-error" role="alert">{checkout.error}</p>}
          <p className="sr-only" role="status">{result?.title}</p>
        </section>
        {!data.mobile && <aside className="summary-column">
          <section className="panel receipt" aria-label="Thông tin giao dịch">
            <h2>Thông tin giao dịch</h2>
            <dl>
              <div><dt>Đơn vị nhận</dt><dd>Medi-Cine</dd></div>
              <div className="stack"><dt>Mã giao dịch</dt><dd className="reference">{data.providerRef}</dd></div>
              <div><dt>Nội dung</dt><dd>Thanh toán vé xem phim</dd></div>
              <div><dt>Phí thanh toán</dt><dd>0 ₫</dd></div>
            </dl>
            <div className="total"><span>Tổng thanh toán</span><strong>{amount}</strong></div>
            <div className="timer-row"><span>Thời gian còn lại</span>
              <strong id="countdown" className={checkout.remaining <= 60 ? 'urgent' : undefined} role="timer">{checkout.countdown}</strong>
            </div>
          </section>
        </aside>}
      </div>
      <footer><span>MEDI-CINE PAY</span><span>Thanh toán mô phỏng · Không kết nối ngân hàng thật</span></footer>
    </main>
  </>
}
