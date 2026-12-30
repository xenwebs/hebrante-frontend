import { getCart, clearCart, isGiftItem, GIFT_CARD } from "./cart.js"
import { onesizeStock } from "./stock.js"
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
  const ready = await initCheckout()
  // Пустая корзина — уходим в /pages/cart.html, прелоадер не трогаем
  if (ready !== false) await hidePreloaderWhenReady()
})

// Прелоадер уходит, только когда страница собрана целиком: шапка и футер
// подгружены, сводка заказа отрисована, её фото и шрифт загружены.
// Каждое ожидание ограничено по времени — на медленной сети страница всё равно
// откроется (и есть общая страховка в preloader.js — 8 секунд).
async function hidePreloaderWhenReady() {
  const preloader = window.globalPreloader
  if (!preloader) return
  preloader.minShowDuration = 250   // как на корзине: короткий, без лишнего ожидания

  const waitFor = (check, ms) => new Promise(resolve => {
    const started = Date.now()
    const tick = () => (check() || Date.now() - started > ms) ? resolve() : requestAnimationFrame(tick)
    tick()
  })
  const filled = (id) => (document.getElementById(id)?.innerHTML || "").trim() !== ""

  await waitFor(() => filled("header") && filled("footer"), 4000)

  const images = [...document.querySelectorAll("#order-items img")].filter(img => !img.complete)
  await Promise.race([
    Promise.all(images.map(img => new Promise(resolve => {
      img.addEventListener("load", resolve, { once: true })
      img.addEventListener("error", resolve, { once: true })
    }))),
    new Promise(resolve => setTimeout(resolve, 5000))
  ])

  try { await document.fonts?.ready } catch (e) {}
  // два кадра — браузер успевает разложить и нарисовать страницу
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))

  preloader.hide(150)
}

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
      window.location.href = "/pages/cart.html"
      return false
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
    // Любая правка формы после создания заказа — заказ создаётся заново
    form.addEventListener("input", resetPendingPayment)
    form.addEventListener("change", resetPendingPayment)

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

  // Бонус покрыл всю сумму — оплаты через Bold не будет, подсказка про Nequi не нужна
  const nequiNote = document.getElementById("nequi-note")
  if (nequiNote) nequiNote.hidden = total === 0
  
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

  // ==================== КОД: ПРОМОКОД ИЛИ БОНУС ====================
  const codeToggle = document.getElementById("code-toggle")
  const codePanel = document.getElementById("code-panel")
  const codeInput = document.getElementById("discount-code")
  const applyCodeBtn = document.getElementById("apply-code-btn")

  if (codeToggle && codePanel) {
    codeToggle.addEventListener("click", () => {
      const open = codePanel.hidden
      codePanel.hidden = !open
      codeToggle.setAttribute("aria-expanded", String(open))
      codeToggle.closest(".code-toggle")?.classList.toggle("active", open)
      if (open) codeInput?.focus()
    })
  }

  const applyCode = async (e) => {
    e.preventDefault()
    if (appliedPromoCode) return clearPromoCode(cart)   // кнопка в режиме «Quitar»
    if (appliedGiftCard) return clearGiftCard(cart)
    const code = codeInput.value.trim().toUpperCase()
    if (!code) return showCodeError("Ingresa un código")
    await applyDiscountCode(code, cart)
  }
  if (applyCodeBtn) applyCodeBtn.addEventListener("click", applyCode)
  if (codeInput) codeInput.addEventListener("keypress", (e) => { if (e.key === "Enter") applyCode(e) })
}

// ==================== PROMO CODE FUNCTIONS ====================

// ==================== КОД: ПРОМОКОД ИЛИ БОНУС ====================
//
// Одно поле для двух видов кодов (как «Discount code or gift card» в Shopify).
// Сначала проверяем, не бонус ли это (validate-gift-card), если нет — промокод
// (validate-promo). Промокод и бонус в одном заказе всё равно не совмещаются,
// поэтому одного поля достаточно. Если в корзине есть бонусы, бонусом платить
// нельзя — тогда поле принимает только промокоды.

async function applyDiscountCode(code, cart) {
  clearCodeMessages()
  const btn = document.getElementById("apply-code-btn")
  if (btn) btn.disabled = true

  try {
    if (!cart.some(isGiftItem)) {
      const gift = await postJSON("/.netlify/functions/validate-gift-card", { code })
      if (gift.valid) return applyGiftCard(gift, cart)
      // Код похож на бонус, но с ним что-то не так — говорим об этом, а не «промокод не найден»
      if (gift.error && gift.error !== "invalid") return showCodeError(giftErrorMessage(gift.error))
    }

    const promo = await postJSON("/.netlify/functions/validate-promo", {
      code,
      cart: cart.map(item => ({ id: item.id, type: item.type, price: item.price, quantity: item.quantity }))
    })
    if (!promo.valid) return showCodeError(promo.error === "invalid" ? "Código no válido" : promoErrorMessage(promo))
    applyPromo(promo, code, cart)
  } catch (error) {
    console.error("❌ Error validando código:", error)
    showCodeError("No se pudo validar el código. Intenta de nuevo.")
  } finally {
    if (btn) btn.disabled = false
  }
}

async function postJSON(url, body) {
  const response = await fetchWithTimeout(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  }, 10000)
  if (!response.ok) throw new Error(`${url} HTTP ${response.status}`)
  return response.json()
}

function applyPromo(result, code, cart) {
  // null → промокод действует на всю корзину; иначе список slug'ов товаров
  appliedPromoCode = result.code || code
  discountPercent = result.discountPercent || 0
  promoApplicableProductIds = Array.isArray(result.applicableIds) && result.applicableIds.length > 0
    ? result.applicableIds
    : null

  showCodeSuccess(`¡Código aplicado! ${discountPercent}% descuento`)
  lockCodeInput(true)
  updateTotals(cart)
}

function applyGiftCard(result, cart) {
  appliedGiftCard = { code: result.code, balance: result.balance }
  const formatter = new Intl.NumberFormat("es-CO")
  showCodeSuccess(`Bono aplicado. Saldo disponible: $${formatter.format(result.balance)}`)
  lockCodeInput(true)
  updateTotals(cart)
}

function clearPromoCode(cart) {
  appliedPromoCode = null
  discountPercent = 0
  promoApplicableProductIds = null
  lockCodeInput(false)
  clearCodeMessages()
  updateTotals(cart)
}

function clearGiftCard(cart) {
  appliedGiftCard = null
  lockCodeInput(false)
  clearCodeMessages()
  updateTotals(cart)
}

// Применённый код: поле заблокировано, кнопка превращается в «Quitar»
function lockCodeInput(locked) {
  // Код применили или сняли — итог изменился, созданный заказ уже не подходит
  resetPendingPayment()
  const input = document.getElementById("discount-code")
  const btn = document.getElementById("apply-code-btn")
  if (input) input.disabled = locked
  if (btn) btn.textContent = locked ? "Quitar" : "Aplicar"
}

// Тексты ошибок промокода по коду от сервера (validate-promo / generate-hash)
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

// Ошибка видна только с классом error-active (общий стиль .form-error)
function showCodeError(message) {
  const errorEl = document.getElementById("discount-code-error")
  const successEl = document.getElementById("discount-code-success")
  if (errorEl) { errorEl.textContent = message; errorEl.classList.add("error-active") }
  if (successEl) successEl.textContent = ""
}

function showCodeSuccess(message) {
  const errorEl = document.getElementById("discount-code-error")
  const successEl = document.getElementById("discount-code-success")
  if (errorEl) { errorEl.textContent = ""; errorEl.classList.remove("error-active") }
  if (successEl) successEl.textContent = message
}

function clearCodeMessages() {
  showCodeSuccess("")
}

// ==================== GIFT CARD (BONO) ====================

// Корзина только из бонусов: адрес не нужен — прячем блок адреса, а имя
// и фамилию переносим в «Información de contacto» (они нужны для письма).
// Коды в таком заказе не нужны: промокод на бонусы не действует, а бонусом
// нельзя оплатить бонус. Если бонусы есть вместе с товарами — поле только для промокода.
function setupGiftCardMode(cart) {
  if (cart.some(isGiftItem)) {
    const toggleText = document.getElementById("code-toggle-text")
    const input = document.getElementById("discount-code")
    if (toggleText) toggleText.textContent = "¿Tienes un código de descuento?"
    if (input) input.placeholder = "Código de descuento"
  }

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

  const codeSection = document.getElementById("code-section")
  if (codeSection) codeSection.hidden = true

  const shippingRow = document.getElementById("shipping-row")
  if (shippingRow) shippingRow.hidden = true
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
        // Для onesize товаров — колонка XS таблицы (см. onesizeStock в stock.js)
        availableStock = onesizeStock(stock)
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

  // Заказ уже создан и кнопка стала «Pagar» — открываем оплату Bold,
  // новый заказ не создаём
  if (pendingPayment) {
    openBoldCheckout()
    return
  }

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

    // 2️⃣ Готовим оплату Bold на итог, посчитанный сервером
    const checkout = await processPaymentWithBold(orderRef, order.total)

    // Одна кнопка: «Confirmar pedido» превращается в «Pagar $…»,
    // нажатие открывает оплату Bold (handleSubmit → openBoldCheckout)
    const payLabel = `Pagar $${new Intl.NumberFormat("es-CO").format(order.total)}`
    pendingPayment = { checkout, originalText, payLabel }
    submitBtn.textContent = payLabel
    submitBtn.disabled = false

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
//
// Оплата открывается своей кнопкой через официальный JS API Bold
// («integración personalizada»): new BoldCheckout({...}).open().
// Данные те же, что раньше уходили в их готовую кнопку: orderId "ORD-<id>",
// сумма от сервера, подпись из generate-hash, адрес возврата на
// order-confirmation. Вебхук и проверка оплаты не меняются.

// Заказ создан, оплата подготовлена: { checkout, originalText, payLabel }
let pendingPayment = null

function openBoldCheckout() {
  if (!pendingPayment) return
  const submitBtn = document.getElementById("submit-btn")
  try {
    pendingPayment.checkout.open()
    if (submitBtn) submitBtn.textContent = "Abriendo Bold..."
    // Если страница не ушла на Bold (например, медленная сеть) — возвращаем
    // «Pagar», чтобы можно было нажать ещё раз
    const { payLabel } = pendingPayment
    setTimeout(() => {
      if (pendingPayment && submitBtn) submitBtn.textContent = payLabel
    }, 5000)
  } catch (error) {
    console.error("❌ Bold open():", error)
    showError("No se pudo abrir el pago. Intenta de nuevo o recarga la página.")
  }
}

// Человек поменял данные или код после создания заказа — тот заказ уже не
// совпадает с формой. Забываем его (неоплаченный просто останется pending)
// и возвращаем «Confirmar pedido»: следующее нажатие создаст новый заказ.
function resetPendingPayment() {
  if (!pendingPayment) return
  const submitBtn = document.getElementById("submit-btn")
  if (submitBtn) {
    submitBtn.textContent = pendingPayment.originalText
    submitBtn.disabled = false
  }
  pendingPayment = null
}

// Библиотека Bold подключена в <head> checkout.html. Если её там нет или она
// ещё грузится — подгружаем и ждём window.BoldCheckout (не дольше ms)
function loadBoldCheckout(ms = 10000) {
  if (window.BoldCheckout) return Promise.resolve(window.BoldCheckout)
  return new Promise((resolve, reject) => {
    const src = "https://checkout.bold.co/library/boldPaymentButton.js"
    if (!document.querySelector(`script[src="${src}"]`)) {
      const js = document.createElement("script")
      js.src = src
      document.head.appendChild(js)
    }
    const started = Date.now()
    const timer = setInterval(() => {
      if (window.BoldCheckout) {
        clearInterval(timer)
        resolve(window.BoldCheckout)
      } else if (Date.now() - started > ms) {
        clearInterval(timer)
        reject(new Error("BoldCheckout no disponible"))
      }
    }, 100)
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

    console.log("✅ Configuración del pago:", buttonConfig)

    // Те же поля, что раньше были data-атрибутами кнопки; все значения — строки
    const BoldCheckout = await loadBoldCheckout()
    const checkout = new BoldCheckout({
      orderId: String(buttonConfig.orderId),
      currency: String(buttonConfig.currency),
      amount: String(buttonConfig.amount),
      apiKey: String(buttonConfig.apiKey),
      integritySignature: String(buttonConfig.integritySignature),
      description: String(buttonConfig.description),
      redirectionUrl: String(buttonConfig.redirectionUrl)
    })

    console.log("✅ Pago Bold listo")
    return checkout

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