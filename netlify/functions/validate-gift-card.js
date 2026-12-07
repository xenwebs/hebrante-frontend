// netlify/functions/validate-gift-card.js
//
// Проверка кода бонуса в checkout: существует ли, активен, не истёк,
// сколько на нём осталось. Само списание происходит только в create-order,
// здесь — только ответ для интерфейса.

import { json } from "./lib/promo.js"
import { checkGiftCard } from "./lib/gift-card.js"

export const handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "method_not_allowed" })

  let body
  try {
    body = JSON.parse(event.body || "{}")
  } catch {
    return json(400, { error: "bad_request" })
  }

  try {
    const result = await checkGiftCard(body.code)
    if (!result.card) return json(200, { valid: false, error: result.error })

    return json(200, {
      valid: true,
      code: result.card.code,
      balance: result.balance,
      validUntil: result.card.valid_until
    })
  } catch (error) {
    console.error("❌ validate-gift-card:", error.message)
    return json(500, { error: "server_error" })
  }
}
