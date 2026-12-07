// netlify/functions/lib/fulfill.js
//
// Что происходит с заказом после оплаты — общее для двух путей:
//  • bold-webhook.js — заказ оплачен через Bold;
//  • create-order.js — заказ целиком оплачен бонусом, Bold не нужен.
//
// Всё здесь best-effort: ошибка не отменяет оплату, а пишется в лог.

import { decrementStock } from "./stock.js"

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

  // 2) Письмо покупателю (в нём же коды выпущенных бонусов)
  if (!host) return
  try {
    const mailRes = await fetch(`https://${host}/.netlify/functions/send-order-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderId: ref })
    })
    if (mailRes.ok) console.log("✅ Email de confirmación enviado:", ref)
    else console.warn("⚠️ send-order-email devolvió", mailRes.status, "para", ref)
  } catch (e) {
    console.warn("⚠️ No se pudo enviar el email:", ref, e.message)
  }
}
