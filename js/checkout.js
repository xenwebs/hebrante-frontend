import { getCart, clearCart, isGiftItem, GIFT_CARD } from "./cart.js"
import { renderCartItems } from "./cart-item.js"
import { initHeader } from "./header.js"  // ← ДОБАВЬ!
import { initFooter } from "./footer.js"  // ← ДОБАВЬ!
import { initLanguage } from "./lang.js"

const API_URL = "https://proper-gem-a18dd78c57.strapiapp.com"

// fetch с таймаутом: без него зависший запрос оставляет кнопку в состоянии
// «Creando pedido...» навсегда, а catch в handleSubmit никогда не срабатывает
async function fetchWithTimeout(url, options = {}, ms = 12000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ms)
  try {
    return await fetch(url, { ...options, signal: ctrl.signal })
  } finally {
    clearTimeout(timer)
  }
}

// 🔑 BOLD API CONFIGURATION
const BOLD_CONFIG = {
  PUBLIC_KEY: "FjqKPK8KF8uY_6Ca13ZCaNEm928t9Lyz0SC33LRCiHY",
  MODE: "production"
}

console.log(`🔧 Bold configurado para: ${BOLD_CONFIG.MODE}`)
console.log(`🔐 Using Public Key: ${BOLD_CONFIG.PUBLIC_KEY.substring(0, 20)}...`)


// Colombian cities and states mapping
const colombianCities = {
  "Bogotá": "Cundinamarca",
  "Medellín": "Antioquia",
  "Cali": "Valle del Cauca",
  "Barranquilla": "Atlántico",
  "Cartagena": "Bolívar",
  "Santa Marta": "Magdalena",
  "Bucaramanga": "Santander",
  "Cúcuta": "Norte de Santander",
  "Pasto": "Nariño",
  "Manizales": "Caldas",
  "Tunja": "Boyacá",
  "Duitama": "Boyacá",
  "Sogamoso": "Boyacá",
  "Paipa": "Boyacá"
}

const shippingCosts = {
  standard: 0,
  express: 15000
}

// ==================== PROMO CODE STATE ====================
let appliedPromoCode = null
// Бонус, которым платят: { code, balance } после проверки validate-gift-card
let appliedGiftCard = null
// Корзина только из бонусов — адрес и доставка не нужны
let giftOnlyCart = false
let discountPercent = 0
// null  → промокод действует на ВСЕ товары
// [id1, id2, ...] → промокод действует ТОЛЬКО на эти товары (Strapi product id)
let promoApplicableProductIds = null

// ==================== INITIALIZATION ====================

document.addEventListener("DOMContentLoaded", async () => {
  // Load header & footer
  const headerContainer = document.getElementById("header")
  if (headerContainer && !headerContainer.innerHTML.trim()) {
    await loadComponent("header", "/components/header.html", initHeader)
  } else if (headerContainer) {
    initHeader()
  }

  const footerContainer = document.getElementById("footer")
  if (footerContainer && !footerContainer.innerHTML.trim()) {
    await loadComponent("footer", "/components/footer.html", () => {
      console.log("✅ Footer cargado")
    })
  }

  // Initialize checkout
  await initCheckout()
})

async function loadComponent(id, path, callback) {
  try {
    const res = await fetch(path)
    const html = await res.text()
    const container = document.getElementById(id)
    if (!container) return
    container.innerHTML = html
    if (callback) callback()
  } catch (error) {
    console.error(`Error al cargar componente: ${path}`, error)
  }
}

async function initCheckout() {
  // Запускаемся только там, где есть форма оформления
  const form = document.getElementById("checkout-form")
  if (!form) return

  try {
    const cart = getCart()
    console.log("🛒 Carrito:", cart)

    if (!cart || cart.length === 0) {
      console.warn("Carrito vacío, redirigiendo...")
      window.location.href = "/cart.html"
      return
    }

    giftOnlyCart = cart.every(isGiftItem)
    setupGiftCardMode(cart)

    const orderItemsContainer = document.getElementById("order-items")
    if (orderItemsContainer) {
      orderItemsContainer.innerHTML = renderCartItems(cart)
    }

    updateTotals(cart)
    setupFormListeners(cart)

    // было: document.getElementById("checkout-form").addEventListener(...)
    form.addEventListener("submit", (e) => handleSubmit(e, cart))

  } catch (error) {
    console.error("Checkout init error:", error)
    showError("Error al cargar la página de pago")
  }
}

// ==================== RENDER FUNCTIONS ====================

// Считает сумму скидки: если promoApplicableProductIds задан — скидка
// применяется только к товарам из этого списка, иначе — ко всей корзине
function calculateDiscount(cart, percent, applicableIds) {
  if (!percent) return 0

  // На бонусы промокод не действует
  const products = cart.filter(item => !isGiftItem(item))
  const eligibleItems = applicableIds
    ? products.filter(item => applicableIds.includes(item.id))
    : products

  const eligibleSubtotal = eligibleItems.reduce(
    (sum, item) => sum + (item.price * item.quantity),
    0
  )

  return Math.round(eligibleSubtotal * (percent / 100))
}

function updateTotals(cart) {
  const subtotal = cart.reduce((sum, item) => sum + (item.price * item.quantity), 0)
  
  // Получить shipping метод
  const shippingInput = document.querySelector('input[name="shipping"]')
  const shippingMethod = shippingInput ? shippingInput.value : "standard"
  const shippingCost = giftOnlyCart ? 0 : (shippingCosts[shippingMethod] || 0)
  
  // Применить скидку (учитывая, к каким товарам применим промокод)
  const discount = calculateDiscount(cart, discountPercent, promoApplicableProductIds)
  const subtotalAfterDiscount = subtotal - discount
  const totalBeforeGift = subtotalAfterDiscount + shippingCost
  // Бонус списывает сколько есть, но не больше итога (то же правило на сервере)
  const giftAmount = appliedGiftCard ? Math.min(appliedGiftCard.balance, totalBeforeGift) : 0
  const total = totalBeforeGift - giftAmount

  const formatter = new Intl.NumberFormat("es-CO")

  // ✅ ПРОВЕРЯЙ НАЛИЧИЕ элемента перед использованием!
  const subtotalEl = document.getElementById("subtotal")
  const shippingCostEl = document.getElementById("shipping-cost")
  const totalEl = document.getElementById("total")
  const submitBtn = document.getElementById("submit-btn")

  if (subtotalEl) {
    if (discountPercent > 0) {
      subtotalEl.innerHTML = `<div style="text-decoration: line-through; opacity: 0.6;">$${formatter.format(subtotal)}</div><div style="color: #4caf50; font-weight: 500;">$${formatter.format(subtotalAfterDiscount)}</div>`
    } else {
      subtotalEl.textContent = `$${formatter.format(subtotal)}`
    }
  }
  
  if (shippingCostEl) {
    shippingCostEl.textContent = shippingCost === 0 ? "Gratis" : `$${formatter.format(shippingCost)}`
  }
  
  const giftRow = document.getElementById("gift-card-row")
  const giftAmountEl = document.getElementById("gift-card-amount")
  if (giftRow) giftRow.hidden = giftAmount === 0
  if (giftAmountEl) giftAmountEl.textContent = `−$${formatter.format(giftAmount)}`

  if (totalEl) {
    totalEl.textContent = `$${formatter.format(total)}`
  }
  
  if (submitBtn) {
    submitBtn.textContent = `Confirmar Pedido`
  }

  console.log(`✅ Totales: Subtotal=$${formatter.format(subtotal)}, Descuento=$${formatter.format(discount)}, Envío=$${formatter.format(shippingCost)}, Total=$${formatter.format(total)}`)
}

// ==================== FORM HANDLING ====================

function setupFormListeners(cart) {
  // Update totals when shipping method changes
  document.querySelectorAll('input[name="shipping"]').forEach(input => {
    input.addEventListener("change", () => {
      updateTotals(cart)
    })
  })

  // Auto-fill state when city changes
  const cityInput = document.getElementById("city")
  if (cityInput) {
    cityInput.addEventListener("change", (e) => {
      const city = e.target.value
      if (colombianCities[city]) {
        const stateInput = document.getElementById("state")
        if (stateInput) stateInput.value = colombianCities[city]
      }
    })
  }

  // Clear error messages on input
  document.querySelectorAll(".form-input, select").forEach(input => {
    input.addEventListener("focus", () => {
      const errorEl = document.getElementById(`${input.id}-error`)
      if (errorEl) {
        errorEl.textContent = ""
        errorEl.classList.remove("error-active")  // ← УДАЛИ класс при фокусе
      }
      input.classList.remove("has-error")  // ← УДАЛИ класс с input
    })
  })

  // ==================== GIFT CARD LISTENERS ====================
  const giftInput = document.getElementById("gift-card-code")
  const applyGiftBtn = document.getElementById("apply-gift-card-btn")
  const applyGift = async (e) => {
    e.preventDefault()
    if (appliedGiftCard) return clearGiftCard(cart)   // кнопка в режиме «Quitar»
    const code = giftInput.value.trim().toUpperCase()
    if (!code) return showGiftError("Ingresa el código del bono")
    await validateAndApplyGiftCard(code, cart)
  }
  if (applyGiftBtn) applyGiftBtn.addEventListener("click", applyGift)
  if (giftInput) giftInput.addEventListener("keypress", (e) => { if (e.key === "Enter") applyGift(e) })

  // ==================== PROMO CODE LISTENERS ====================
  const promoInput = document.getElementById("promo-code")
  const applyPromoBtn = document.getElementById("apply-promo-btn")

  if (applyPromoBtn) {
    applyPromoBtn.addEventListener("click", async (e) => {
      e.preventDefault()
      const code = promoInput.value.trim().toUpperCase()
      
      if (!code) {
        showPromoError("Ingresa un código de promoción")
        return
      }

      await validateAndApplyPromo(code, cart)
    })
  }

  // Allow Enter key in promo input
  if (promoInput) {
    promoInput.addEventListener("keypress", async (e) => {
      if (e.key === "Enter") {
        e.preventDefault()
        const code = promoInput.value.trim().toUpperCase()
        
        if (!code) {
          showPromoError("Ingresa un código de promoción")
          return
        }

        await validateAndApplyPromo(code, cart)
      }
    })
  }
}

// ==================== PROMO CODE FUNCTIONS ====================

async function validateAndApplyPromo(code, cart) {
  try {
    // Очистить старые ошибки перед новой попыткой
    clearPromoError()
    
    console.log(`🔍 Validando código de promoción: ${code}`)
    
    // Вся проверка (активен ли код, даты, лимит использований, минимальная
    // сумма, применимые товары) идёт на сервере — Netlify-функция validate-promo.
    // Браузер больше не ходит в Strapi за промокодами напрямую.
    const response = await fetchWithTimeout(`/.netlify/functions/validate-promo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code,
        cart: cart.map(item => ({ id: item.id, price: item.price, quantity: item.quantity }))
      })
    }, 10000)

    if (!response.ok) {
      throw new Error(`validate-promo HTTP ${response.status}`)
    }

    const result = await response.json()
    console.log("📋 Respuesta de validate-promo:", result)

    if (!result.valid) {
      showPromoError(promoErrorMessage(result))
      return
    }

    // null → промокод действует на всю корзину; иначе список slug'ов товаров
    // (в корзине item.id на самом деле содержит slug, не числовой id Strapi)
    const applicableIds = Array.isArray(result.applicableIds) && result.applicableIds.length > 0
      ? result.applicableIds
      : null

    // ✅ Aplicar descuento
    appliedPromoCode = result.code || code
    discountPercent = result.discountPercent || 0
    promoApplicableProductIds = applicableIds

    console.log(`✅ Promoción aplicada: ${code} (${discountPercent}% descuento)`, applicableIds ? `→ solo productos: ${applicableIds.join(", ")}` : "→ todo el carrito")

    // Mostrar éxito
    showPromoSuccess(`¡Código aplicado! ${discountPercent}% descuento`)
    
    // Mostrar badge de descuento
    const discountInfo = document.getElementById("discount-info")
    if (discountInfo) {
      discountInfo.style.display = "block"
      const discountPercentEl = document.getElementById("discount-percent")
      if (discountPercentEl) {
        discountPercentEl.textContent = `${discountPercent}%`
      }
    }

    // Actualizar totales
    updateTotals(cart)

    // Deshabilitar botón de aplicar y input
    const promoInput = document.getElementById("promo-code")
    const applyBtn = document.getElementById("apply-promo-btn")
    
    if (promoInput) promoInput.disabled = true
    if (applyBtn) applyBtn.disabled = true

    // Промокод и бонус в одном заказе не совмещаются
    setGiftCardBlocked(true)

  } catch (error) {
    console.error("❌ Error validando promoción:", error)
    showPromoError("Error al validar el código. Intenta de nuevo.")
    return
  }
}

// Тексты ошибок по коду от сервера (validate-promo / generate-hash)
function promoErrorMessage(result) {
  switch (result.error) {
    case "invalid":
      return "Código de promoción no válido o inactivo"
    case "not_started":
      return "Este código aún no está disponible"
    case "expired":
      return "Este código ha expirado"
    case "exhausted":
      return "Este código ya fue utilizado"
    case "min_purchase":
      if (result.minPurchase) {
        const formatter = new Intl.NumberFormat("es-CO")
        return `Monto mínimo de compra: $${formatter.format(result.minPurchase)}`
      }
      return "No se cumple el monto mínimo de compra de este código"
    case "not_applicable":
      return "Este código no aplica a los productos de tu carrito"
    default:
      return "No se pudo validar el código"
  }
}

function clearPromoCode(cart) {
  appliedPromoCode = null
  discountPercent = 0
  promoApplicableProductIds = null

  const discountInfo = document.getElementById("discount-info")
  if (discountInfo) {
    discountInfo.style.display = "none"
  }

  const promoInput = document.getElementById("promo-code")
  const applyBtn = document.getElementById("apply-promo-btn")
  
  if (promoInput) {
    promoInput.disabled = false
    // НЕ очищай поле при ошибке! Пусть пользователь сам исправит
    // promoInput.value = ""  // ← закомментируй эту строку
  }
  if (applyBtn) applyBtn.disabled = false

  setGiftCardBlocked(false)
  clearPromoError()
  updateTotals(cart)
}

function showPromoError(message) {
  const errorEl = document.getElementById("promo-code-error")
  const successEl = document.getElementById("promo-code-success")
  
  if (errorEl) {
    errorEl.textContent = message
    errorEl.classList.add("show")  // ← просто добавляем класс
  }
  
  if (successEl) {
    successEl.textContent = ""
  }
}

function showPromoSuccess(message) {
  const errorEl = document.getElementById("promo-code-error")
  const successEl = document.getElementById("promo-code-success")
  
  if (errorEl) {
    errorEl.textContent = ""
    errorEl.classList.remove("show")  // ← удаляем класс
  }
  
  if (successEl) {
    successEl.textContent = message
  }
}

function clearPromoError() {
  const errorEl = document.getElementById("promo-code-error")
  const successEl = document.getElementById("promo-code-success")
  
  if (errorEl) {
    errorEl.textContent = ""
    errorEl.classList.remove("show")  // ← удаляем класс
  }
  if (successEl) {
    successEl.textContent = ""
  }
}

// ==================== GIFT CARD (BONO) ====================

// Корзина только из бонусов: адрес не нужен — прячем блок адреса, а имя
// и фамилию переносим в «Información de contacto» (они нужны для письма).
// Если в корзине есть бонусы — оплатить бонусом нельзя (бонус за бонус).
function setupGiftCardMode(cart) {
  const giftSection = document.getElementById("gift-card-section")
  if (giftSection && cart.some(isGiftItem)) giftSection.hidden = true

  if (!giftOnlyCart) return

  const shippingSection = document.getElementById("shipping-section")
  const contactSection = document.querySelector("#checkout-form .form-section")
  const nameLine = document.getElementById("firstName")?.closest(".line")
  if (contactSection && nameLine) contactSection.appendChild(nameLine)
  if (shippingSection) {
    shippingSection.hidden = true
    // Иначе браузер не даст отправить форму из-за пустых скрытых полей с required
    shippingSection.querySelectorAll("[required]").forEach(el => { el.required = false })
  }

  // Промокод на бонусы не действует — в заказе только из бонусов его не показываем
  const promoSection = document.getElementById("promo-section")
  if (promoSection) promoSection.hidden = true

  const shippingRow = document.getElementById("shipping-row")
  if (shippingRow) shippingRow.hidden = true
}

async function validateAndApplyGiftCard(code, cart) {
  clearGiftMessages()
  try {
    const response = await fetchWithTimeout(`/.netlify/functions/validate-gift-card`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code })
    }, 10000)
    if (!response.ok) throw new Error(`validate-gift-card HTTP ${response.status}`)

    const result = await response.json()
    if (!result.valid) return showGiftError(giftErrorMessage(result.error))

    appliedGiftCard = { code: result.code, balance: result.balance }

    const formatter = new Intl.NumberFormat("es-CO")
    showGiftSuccess(`Bono aplicado. Saldo disponible: $${formatter.format(result.balance)}`)

    const input = document.getElementById("gift-card-code")
    const btn = document.getElementById("apply-gift-card-btn")
    if (input) input.disabled = true
    if (btn) btn.textContent = "Quitar"

    // Промокод и бонус в одном заказе не совмещаются
    setPromoBlocked(true)
    updateTotals(cart)
  } catch (error) {
    console.error("❌ Error validando bono:", error)
    showGiftError("Error al validar el bono. Intenta de nuevo.")
  }
}

function clearGiftCard(cart) {
  appliedGiftCard = null
  const input = document.getElementById("gift-card-code")
  const btn = document.getElementById("apply-gift-card-btn")
  if (input) input.disabled = false
  if (btn) btn.textContent = "Aplicar"
  clearGiftMessages()
  setPromoBlocked(false)
  updateTotals(cart)
}

function giftErrorMessage(error) {
  switch (error) {
    case "invalid": return "Código de bono no válido"
    case "inactive": return "Este bono no está activo"
    case "expired": return "Este bono ha vencido"
    case "empty": return "Este bono ya no tiene saldo disponible"
    case "with_promo": return "El bono no se puede combinar con un código promocional"
    case "for_gift_card": return "No es posible pagar bonos de regalo con otro bono"
    default: return "No se pudo validar el bono"
  }
}

function showGiftError(message) {
  const errorEl = document.getElementById("gift-card-code-error")
  const successEl = document.getElementById("gift-card-code-success")
  if (errorEl) { errorEl.textContent = message; errorEl.classList.add("show") }
  if (successEl) successEl.textContent = ""
}

function showGiftSuccess(message) {
  const errorEl = document.getElementById("gift-card-code-error")
  const successEl = document.getElementById("gift-card-code-success")
  if (errorEl) { errorEl.textContent = ""; errorEl.classList.remove("show") }
  if (successEl) { successEl.textContent = message; successEl.classList.remove("is-note") }
}

function clearGiftMessages() {
  showGiftSuccess("")
}

// Пока применён промокод, поле бонуса недоступно — и наоборот
function setGiftCardBlocked(blocked) {
  const input = document.getElementById("gift-card-code")
  const btn = document.getElementById("apply-gift-card-btn")
  if (!input || !btn || appliedGiftCard) return
  input.disabled = blocked
  btn.disabled = blocked
  const noteEl = document.getElementById("gift-card-code-success")
  if (noteEl) {
    noteEl.textContent = blocked ? "No se puede combinar con un código promocional" : ""
    noteEl.classList.toggle("is-note", blocked)
  }
}

function setPromoBlocked(blocked) {
  const input = document.getElementById("promo-code")
  const btn = document.getElementById("apply-promo-btn")
  if (!input || !btn || appliedPromoCode) return
  input.disabled = blocked
  btn.disabled = blocked
  const successEl = document.getElementById("promo-code-success")
  if (successEl) {
    successEl.textContent = blocked ? "No se puede combinar con un bono de regalo" : ""
    successEl.classList.toggle("is-note", blocked)
  }
}

function validateForm() {
  const errors = {}

  // Сначала ОЧИСТИ все ошибки
  document.querySelectorAll(".form-error").forEach(el => {
    el.textContent = ""
    el.classList.remove("error-active")
  })
  
  document.querySelectorAll(".form-input, select").forEach(el => {
    el.classList.remove("has-error")
  })

  // Email
  const email = document.getElementById("email").value
  if (!email || !email.includes("@")) {
    errors.email = "Email válido es requerido"
  }

  // Phone
  const phone = document.getElementById("phone").value
  if (!phone || phone.length < 10) {
    errors.phone = "Teléfono válido es requerido"
  }

  // Name
  const firstName = document.getElementById("firstName").value
  if (!firstName) {
    errors.firstName = "Nombre es requerido"
  }

  const lastName = document.getElementById("lastName").value
  if (!lastName) {
    errors.lastName = "Apellido es requerido"
  }

  if (!giftOnlyCart) {
  // Address
  const street = document.getElementById("street").value
  if (!street) {
    errors.street = "Dirección es requerida"
  }

  // City & State
  const city = document.getElementById("city").value
  const state = document.getElementById("state").value

  if (!city) {
    errors.city = "Ciudad es requerida"
  }

  if (!state) {
    errors.state = "Departamento es requerido"
  }

  // Validate city-state relationship
  if (city && colombianCities[city] && colombianCities[city] !== state) {
    errors.city = `${city} está en ${colombianCities[city]}`
  }

  // ZIP
  const zip = document.getElementById("zip").value
  if (!zip || zip.length < 5) {
    errors.zip = "Código postal válido es requerido"
  }
  } // ← конец проверки адреса (в заказе только из бонусов её нет)

  // ПОТОМ добавь ошибки
  Object.keys(errors).forEach(field => {
    const errorEl = document.getElementById(`${field}-error`)
    const inputEl = document.getElementById(field)
    
    if (errorEl) {
      errorEl.textContent = errors[field]
      errorEl.classList.add("error-active")  // ← ДОБАВЬ класс
      console.log(`✅ Agregada clase error-active para ${field}`)  // для проверки
    }
    
    if (inputEl) {
      inputEl.classList.add("has-error")  // ← ДОБАВЬ класс
    }
  })

  return Object.keys(errors).length === 0
}

// ==================== STOCK VALIDATION ====================

async function validateStock(cart) {
  try {
    for (const item of cart) {
      // У бонуса нет стока
      if (isGiftItem(item)) continue

      // ✅ Используй stock_by_size ИЗ КОРЗИНЫ, не из Strapi!
      const stock = item.stock_by_size || {}
      
      // ✅ СПЕЦИАЛЬНАЯ ЛОГИКА ДЛЯ ONESIZE ТОВАРОВ
      let availableStock = 0
      if (item.size === "onesize") {
        // Для onesize товаров берем сток из xxs
        availableStock = stock['xxs'] || 0
      } else {
        // Для обычных товаров берем по размеру
        availableStock = stock[item.size.toLowerCase()] || 0
      }

      // Проверяй наличие
      if (availableStock < item.quantity) {
        showError(`❌ ${item.title} (${item.size}) - solo hay ${availableStock} en stock, pero quieres ${item.quantity}`)
        return false
      }

      console.log(`✅ ${item.title} (${item.size}): ${availableStock} disponibles`)
    }

    return true

  } catch (error) {
    console.error("Stock validation error:", error)
    showError("Error al verificar el stock del producto")
    return false
  }
}

async function handleSubmit(e, cart) {
  e.preventDefault()

  // Validate stock
  const stockValid = await validateStock(cart)
  if (!stockValid) return

  // Validate form
  if (!validateForm()) {
    showError("Por favor completa todos los campos correctamente")
    return
  }

  const submitBtn = document.getElementById("submit-btn")
  if (!submitBtn) return

  submitBtn.disabled = true
  const originalText = submitBtn.textContent
  submitBtn.textContent = "Creando pedido..."

  try {
    // 1️⃣ Создай заказ в Strapi
    console.log("🔄 Creando pedido...")
    const order = await createOrder(cart)

    const orderRef = order.documentId
    console.log("✅ Pedido creado! Ref:", orderRef)

    // Бонус покрыл всю сумму — заказ уже оплачен, Bold не нужен
    if (order.paid) {
      window.location.href = `/pages/order-confirmation.html?order_id=${orderRef}`
      return
    }

    // 2️⃣ В Bold передаём итог, посчитанный сервером
    await processPaymentWithBold(orderRef, order.total)

    // Кнопка Bold вставлена — не оставляем «Creando pedido...» висеть вечно:
    // человек должен понять, что заказ создан и надо нажать кнопку оплаты
    submitBtn.textContent = "Pedido creado"
    showSuccess("Pedido creado. Presiona el botón de pago para continuar con Bold.")
    watchBoldButton(submitBtn, originalText)

  } catch (error) {
    console.error("Order creation error:", error)
    if (typeof error.code === "string" && error.code.startsWith("promo_")) {
      // Сервер отказал в подписи из-за промокода (уже использован, истёк, не совпал).
      // Снимаем скидку, чтобы человек увидел настоящий итог и подтвердил заказ заново.
      clearPromoCode(cart)
      const reason = promoErrorMessage({ error: error.code.slice("promo_".length) })
      showError(`${reason}. Se quitó el descuento; revisa el total y confirma el pedido de nuevo.`)
    } else if (typeof error.code === "string" && error.code.startsWith("gift_card_")) {
      // Бонус не прошёл проверку (потратили, истёк) — снимаем его, итог пересчитается
      clearGiftCard(cart)
      showError(`${giftErrorMessage(error.code.slice("gift_card_".length))}. Se quitó el bono; revisa el total y confirma el pedido de nuevo.`)
    } else if (error.code === "product_unavailable") {
      showError("Uno de los productos de tu carrito ya no está disponible. Revisa el carrito e intenta de nuevo.")
    } else if (error.code === "invalid_email") {
      showError("Revisa tu correo electrónico.")
    } else {
      showError("Error al procesar el pedido. Por favor intenta de nuevo.")
    }
    submitBtn.disabled = false
    submitBtn.textContent = originalText
  }
}

// ==================== BOLD PAYMENT PROCESSING ====================

// Если Bold так и не нарисовал кнопку оплаты (библиотека не загрузилась,
// заблокирована, медленная сеть) — не оставляем человека в тупике:
// показываем ошибку и возвращаем кнопку «Confirmar Pedido» для повторной попытки.
// ⚠️ Проверка «отрисовалась ли кнопка» — любой дочерний элемент контейнера, кроме
// нашего <script>. Убедись в браузере, что Bold рисует кнопку именно в контейнере.
function watchBoldButton(submitBtn, originalText, ms = 8000) {
  setTimeout(() => {
    const container = document.getElementById("bold-button-container")
    if (!container) return

    const rendered = Array.from(container.children).some(el => el.tagName !== "SCRIPT")
    if (rendered) return

    console.error(`❌ Bold no mostró el botón de pago tras ${ms} ms`)
    showError("No se pudo cargar el botón de pago. Intenta de nuevo o recarga la página.")
    submitBtn.disabled = false
    submitBtn.textContent = originalText
  }, ms)
}

async function initBold() {
  return new Promise((resolve, reject) => {
    if (document.querySelector('script[src="https://checkout.bold.co/library/boldPaymentButton.js"]')) {
      console.log("✅ Script de Bold ya cargado")
      resolve()
      return
    }
    const js = document.createElement('script')
    js.onload = () => {
      console.log("✅ Script de Bold cargado correctamente")
      resolve()
    }
    js.onerror = () => {
      console.error("❌ Error al cargar el script de Bold")
      reject(new Error("Bold script failed to load"))
    }
    js.src = 'https://checkout.bold.co/library/boldPaymentButton.js'
    document.head.appendChild(js)
  })
}

// total — итог, который посчитал сервер в create-order (не браузер)
async function processPaymentWithBold(orderId, total) {

  localStorage.setItem("lastOrderTotal", String(total)) // ← для Pixel на странице подтверждения

  try {
    console.log("🔄 Generando firma...")
    console.log("Datos:", { orderId, amount: total, currency: "COP" })

    // 1️⃣ Получи хеш с backend
    const signRes = await fetchWithTimeout(`/.netlify/functions/generate-hash`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orderId: `ORD-${orderId}`,
        amount: total,
        currency: "COP"
      })
    }, 10000)

    if (!signRes.ok) {
      // Сервер объясняет причину отказа кодом (promo_exhausted, promo_expired, ...)
      const errBody = await signRes.json().catch(() => ({}))
      const err = new Error(`generate-hash HTTP ${signRes.status}`)
      err.code = errBody.error
      throw err
    }

    const signData = await signRes.json()
    console.log("✅ Datos del backend:", signData)

    // Sin firma Bold-кнопка молча не работает (data-integrity-signature="undefined"),
    // поэтому лучше упасть здесь и показать ошибку, чем оставить человека без кнопки
    const integritySignature = signData.buttonConfig?.integritySignature || signData.integritySignature
    if (!integritySignature) {
      throw new Error("generate-hash no devolvió integritySignature")
    }

    const buttonConfig = signData.buttonConfig || {
      apiKey: BOLD_CONFIG.PUBLIC_KEY,
      orderId: `ORD-${orderId}`,
      amount: total.toString(),
      currency: "COP",
      integritySignature,
      redirectionUrl: window.location.origin + `/pages/order-confirmation.html?order_id=${orderId}`,
      description: `Pedido #${orderId}`
    }

    console.log("✅ Configuración del botón:", buttonConfig)

    const container = document.getElementById("bold-button-container")
    container.innerHTML = ""

    const boldElement = document.createElement("script")
    boldElement.setAttribute("data-bold-button", "dark-M")
    boldElement.setAttribute("data-api-key", buttonConfig.apiKey)
    boldElement.setAttribute("data-order-id", buttonConfig.orderId)
    boldElement.setAttribute("data-amount", buttonConfig.amount)
    boldElement.setAttribute("data-currency", buttonConfig.currency)
    boldElement.setAttribute("data-integrity-signature", buttonConfig.integritySignature)
    boldElement.setAttribute("data-redirection-url", buttonConfig.redirectionUrl)
    boldElement.setAttribute("data-description", buttonConfig.description)

    container.appendChild(boldElement)
    window.dispatchEvent(new Event("load"))

    console.log("✅ Elemento de Bold insertado")

  } catch (error) {
    console.error("❌ Error en processPaymentWithBold:", error)
    throw error
  }
}



// ==================== API FUNCTIONS ====================

function collectFormData() {
  return {
    email: document.getElementById("email").value,
    phone: document.getElementById("phone").value,
    firstName: document.getElementById("firstName").value,
    lastName: document.getElementById("lastName").value,
    street: document.getElementById("street").value,
    apartment: document.getElementById("apartment").value || "",
    city: document.getElementById("city").value,
    state: document.getElementById("state").value,
    zip: document.getElementById("zip").value
  }
}

// Заказ создаёт сервер (Netlify-функция create-order): он сам берёт цены
// из Strapi, проверяет промокод и считает итог. Отсюда уходит только
// «что, какого размера, сколько» + данные покупателя.
// Возвращает { documentId, subtotal, discount, shippingCost, total }.
async function createOrder(cart) {
  const shippingMethod = document.querySelector('input[name="shipping"]').value || "standard"

  const payload = {
    customer: collectFormData(),
    shippingMethod,
    promoCode: appliedPromoCode || "",
    giftCardCode: appliedGiftCard?.code || "",
    items: cart.map(item => isGiftItem(item)
      ? { id: GIFT_CARD.id, amount: Number(item.amount ?? item.price), quantity: item.quantity }
      : { id: item.id, size: item.size, quantity: item.quantity })
  }

  console.log("📤 Enviando pedido a create-order:", payload)

  const response = await fetchWithTimeout(`/.netlify/functions/create-order`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  }, 20000)

  const result = await response.json().catch(() => ({}))

  if (!response.ok) {
    // Код причины от сервера: promo_expired, product_unavailable, invalid_email, ...
    const err = new Error(`create-order HTTP ${response.status}`)
    err.code = result.error
    err.item = result.item
    throw err
  }

  console.log("✅ Pedido creado:", result)
  return result
}

// ==================== UTILITIES ====================

function showError(message) {
  const errorEl = document.getElementById("payment-message")
  if (!errorEl) return
  
  errorEl.textContent = message
  errorEl.style.color = "#d32f2f"
  errorEl.style.backgroundColor = "rgba(211, 47, 47, 0.1)"
  errorEl.style.display = "block"
  errorEl.style.padding = "10px"
  errorEl.style.borderRadius = "4px"
  errorEl.style.marginBottom = "15px"

  // Блок сообщений стоит вверху формы — на мобильном человек нажимает кнопку
  // внизу и иначе просто не увидит ошибку
  errorEl.scrollIntoView({ behavior: "smooth", block: "center" })
}

function showSuccess(message) {
  const errorEl = document.getElementById("payment-message")
  if (!errorEl) return
  
  errorEl.textContent = message
  errorEl.style.color = "#388e3c"
  errorEl.style.backgroundColor = "rgba(56, 142, 60, 0.1)"
  errorEl.style.display = "block"
  errorEl.style.padding = "10px"
  errorEl.style.borderRadius = "4px"
  errorEl.style.marginBottom = "15px"
  errorEl.scrollIntoView({ behavior: "smooth", block: "center" })
}