import { createRoot } from 'react-dom/client'
import { Checkout } from './Checkout'
import type { CheckoutData } from './useCheckout'
import './checkout.css'

const data: CheckoutData = JSON.parse(document.getElementById('checkout-data')!.textContent!)
createRoot(document.getElementById('root')!).render(<Checkout data={data} />)
