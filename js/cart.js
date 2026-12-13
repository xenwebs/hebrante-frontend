import { showMiniCart } from "./mini-cart.js"
import { onesizeStock } from "./stock.js"

const CART_KEY = "cart"

// ==================== БОНУС (GIFT CARD) ====================
// Правила те же, что на сервере (netlify/functions/lib/gift-card.js).
// Здесь — только для интерфейса: настоящую проверку делает create-order.
export const GIFT_CARD = {
  id: "gift-card",
  min: 150000,
  max: 3000000,
  step: 50000,
  maxQuantity: 5,
  image: "/assets/image/gift-card.png"
}

export const isGiftItem = (item) => item?.type === "gift_card" || item?.id === GIFT_CARD.id

// Строка бонуса в корзине. size = сумма: так бонусы разных сумм остаются
// отдельными строками, а вся логика корзины по (id, size) работает без изменений
export function makeGiftCartItem(amount) {
  return {
    id: GIFT_CARD.id,
    type: "gift_card",
    amount,
    size: String(amount),
    title: "Gift card",
    price: amount,
    image: GIFT_CARD.image
  }
}

// Вторая строка под названием товара: «Talla: M» или пометка бонуса
export function itemDetailLabel(item, lang = "es") {
  if (isGiftItem(item)) return lang === "en" ? "Delivered by email" : "Se envía por correo"
  return `${lang === "en" ? "Size" : "Talla"}: ${item.size}`
}

// получить корзину
export function getCart() {
  return JSON.parse(localStorage.getItem(CART_KEY)) || []
}

// сохранить корзину
function saveCart(cart) {
  localStorage.setItem(CART_KEY, JSON.stringify(cart))
}

// ✅ УПРОЩЁННАЯ ФУНКЦИЯ: проверка стока перед добавлением
async function checkStock(product) {
  // У бонуса нет стока — только лимит количества в одной строке
  if (isGiftItem(product)) return { isValid: true, availableStock: GIFT_CARD.maxQuantity }

  try {
    // Используем stock_by_size который уже приходит с товаром
    const stock = product.stock_by_size || {}
    
    // ✅ СПЕЦИАЛЬНАЯ ЛОГИКА ДЛЯ ONESIZE ТОВАРОВ
    let availableStock = 0
    if (product.size === "onesize") {
      // Для onesize товаров — колонка XS таблицы (см. onesizeStock в stock.js)
      availableStock = onesizeStock(stock)
    } else {
      // Для обычных товаров берем по размеру
      availableStock = stock[product.size.toLowerCase()] || 0
    }

    if (availableStock <= 0) {
      return {
        isValid: false,
        message: `❌ ${product.title} (${product.size}) - agotado (no hay en stock)`
      }
    }

    return {
      isValid: true,
      availableStock
    }
  } catch (error) {
    console.error("Stock check error:", error)
    return {
      isValid: false,
      message: "Error al verificar el stock. Intenta de nuevo."
    }
  }
}

// добавить товар
export async function addToCart(product) {
  try {
    // ✅ ПЕРВОЕ: проверь сток ДО добавления
    const stockCheck = await checkStock(product)
    
    if (!stockCheck.isValid) {
      throw new Error(stockCheck.message)
    }

    const cart = getCart()

    const existing = cart.find(
      item => item.id === product.id && item.size === product.size
    )

    if (existing) {
      // Проверь что не превышаем доступный сток
      if (existing.quantity >= stockCheck.availableStock) {
        throw new Error(
          `❌ Solo hay ${stockCheck.availableStock} ${product.title} (${product.size}) disponibles`
        )
      }
      existing.quantity += 1
    } else {
      cart.push({ ...product, quantity: 1 })
    }

    saveCart(cart)
    updateCartCount()
    
    // ✅ ПОКАЗЫВАЕМ МИНИКАРЗИНУ ВМЕСТО ALERT
    showMiniCart()
    
    return {
      success: true,
      message: `✅ ${product.title} agregado al carrito`
    }

  } catch (error) {
    console.error("Add to cart error:", error)
    alert(error.message || "Error al agregar el producto al carrito")
    return {
      success: false,
      message: error.message || "Error al agregar el producto al carrito"
    }
  }
}

export function clearCart() {
  localStorage.removeItem("cart")
  console.log("✅ Carrito vaciado")
}

export function getCartCount() {
  const cart = getCart()

  return cart.reduce((total, item) => {
    return total + item.quantity
  }, 0)
}

// Ширина и края цифр Mohave в единицах шрифта (2000 на кегль): [левый край, правый край, ширина знака].
// По ним цифра ставится точно в центр кружка: у «1», например, сам знак сдвинут
// влево внутри своей ширины, и обычное центрирование текста увело бы её вбок.
const DIGIT_METRICS = {
  0: [156, 856, 1012], 1: [46, 350, 528], 2: [92, 792, 890], 3: [94, 794, 934], 4: [54, 894, 950],
  5: [158, 858, 978], 6: [156, 856, 994], 7: [38, 718, 776], 8: [140, 840, 980], 9: [138, 838, 994]
}
const CAP_HEIGHT = 1500 / 2000   // высота цифр = высота заглавных, в долях кегля

// Цифра рисуется внутри SVG с рассчитанными координатами, а не обычным текстом:
// браузеры по-разному округляют строку на таком маленьком кружке (14px),
// и цифра уезжала то вверх (iPhone), то вниз (десктоп)
function countBadgeSVG(count) {
  const text = count > 99 ? "99" : String(count)
  const fontSize = text.length === 1 ? 62 : 52        // в единицах viewBox 0..100
  const k = fontSize / 2000

  let pen = 0, left = Infinity, right = -Infinity
  for (const ch of text) {
    const [xMin, xMax, adv] = DIGIT_METRICS[ch]
    left = Math.min(left, pen + xMin)
    right = Math.max(right, pen + xMax)
    pen += adv
  }
  const x = 50 - ((left + right) / 2) * k             // центр знаков → центр кружка
  const y = 50 + (CAP_HEIGHT * fontSize) / 2          // базовая линия: центр цифр → центр кружка

  return `<svg viewBox="0 0 100 100" aria-hidden="true" focusable="false">` +
    `<text x="${x.toFixed(2)}" y="${y.toFixed(2)}" font-size="${fontSize}">${text}</text></svg>`
}

export function updateCartCount() {
  const countEl = document.querySelector(".cart-count")
  if (!countEl) return

  const count = getCartCount()

  // Видимость решает CSS (.cart-count:not(:empty)) — инлайновый display больше не ставим:
  // раньше он ломал центрирование цифры
  countEl.style.display = ""
  countEl.innerHTML = count > 0 ? countBadgeSVG(count) : ""
  countEl.setAttribute("aria-label", count > 0 ? String(count) : "")
}

// увеличить количество
export async function increaseQuantity(id, size) {
  const cart = getCart()

  const item = cart.find(
    item => item.id === id && item.size === size
  )

  if (!item) return { success: false, message: "Producto no encontrado" }

  if (isGiftItem(item)) {
    if (item.quantity >= GIFT_CARD.maxQuantity) {
      return { success: false, message: `Máximo ${GIFT_CARD.maxQuantity} bonos del mismo valor por pedido` }
    }
    item.quantity += 1
    saveCart(cart)
    updateCartCount()
    return { success: true }
  }

  // ✅ Проверь сток перед увеличением
  const stock = item.stock_by_size || {}
  
  // ✅ СПЕЦИАЛЬНАЯ ЛОГИКА ДЛЯ ONESIZE
  let availableStock = 0
  if (item.size === "onesize") {
    availableStock = onesizeStock(stock)
  } else {
    availableStock = stock[item.size.toLowerCase()] || 0
  }

  if (item.quantity >= availableStock) {
    return {
      success: false,
      message: `Solo hay ${availableStock} disponibles de ${item.title}`
    }
  }

  item.quantity += 1
  saveCart(cart)
  updateCartCount()

  return { success: true }
}

// уменьшить количество
export function decreaseQuantity(id, size) {
  let cart = getCart()

  const item = cart.find(
    item => item.id === id && item.size === size
  )

  if (!item) return

  item.quantity -= 1

  // если стало 0 — удалить товар
  if (item.quantity <= 0) {
    cart = cart.filter(
      product => !(product.id === id && product.size === size)
    )
  }

  saveCart(cart)
  updateCartCount()
}

// ✅ Удалить товар из корзины
export function removeFromCart(id, size) {
  let cart = getCart()
  cart = cart.filter(
    product => !(product.id === id && product.size === size)
  )
  saveCart(cart)
  updateCartCount()
}