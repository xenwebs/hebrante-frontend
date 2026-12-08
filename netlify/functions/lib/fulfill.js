// netlify/functions/lib/fulfill.js
//
// Что происходит с заказом после оплаты — общее для двух путей:
//  • bold-webhook.js — заказ оплачен через Bold;
//  • create-order.js — заказ целиком оплачен бонусом, Bold не нужен.
//
// Всё здесь best-effort: ошибка не отменяет оплату, а пишется в лог.

import { decrementStock } from "./stock.js"
import { sendOrderEmail } from "./email.js"

export const isGiftLine = (item) => item?.type === "gift_card"

// Заказ только из бонусов — отправлять нечего
export function isGiftOnly(items) {
  return Array.isArray(items) && items.length > 0 && items.every(isGiftLine)
}

export function shippingStatusFor(items) {
  return isGiftOnly(items) ? "not_required" : "awaiting_shipment"
}

export async function afterPayment(order, { host }) {
  const ref = order.documentId

  // 1) Списание стока — только настоящие товары, бонусов в таблице нет
  const products = (order.items || []).filter(i => !isGiftLine(i))
  if (products.length > 0) {
    try {
      const result = await decrementStock({ items: products })
      console.log("✅ Stock descontado:", ref, JSON.stringify(result.changes))
      if (result.warnings.length) console.warn("⚠️ Stock:", ref, JSON.stringify(result.warnings))
    } catch (e) {
      console.error("❌ No se pudo descontar stock de", ref, "— revisar la hoja a mano:", e.message)
    }
  }

  // 2) Письмо покупателю (в нём же коды выпущенных бонусов) — через Resend,
  //    напрямую из lib/email.js. Картинки и ссылки в письме — с того же
  //    домена, на который пришёл запрос (прод или превью).
  const siteUrl = host ? `https://${host}` : "https://hebrantecolombia.com"
  try {
    const sent = await sendOrderEmail(ref, { siteUrl })
    console.log("✅ Email enviado:", ref, sent.id, sent.giftCards ? `(${sent.giftCards} bonos)` : "")
  } catch (e) {
    console.error("❌ No se pudo enviar el email:", ref, e.message)
  }
}
