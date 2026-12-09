import {
  getCart,
  itemDetailLabel,
  increaseQuantity,
  decreaseQuantity
} from "./cart.js"
import { getTranslation } from "./lang.js"

// Текст с переводом, если переводы уже загружены; иначе испанский по умолчанию
// (initLanguage потом сам переведёт элементы с data-i18n)
function tr(key, fallback) {
  const value = getTranslation(key)
  return value && value !== key ? value : fallback
}

// Нижний бар с суммой фиксирован внизу экрана. Когда до футера доскроллили,
// бар поднимается ровно настолько, насколько футер заехал в экран, — то есть
// стоит прямо над футером и не наезжает на него. На короткой странице,
// где футер виден сразу, бар просто стоит над футером и остаётся доступен.
function dockCartBarAboveFooter() {
  const bar = document.querySelector(".cart-bar")
  const footer = document.getElementById("footer")
  if (!bar || !footer) return

  let scheduled = false
  const update = () => {
    scheduled = false
    const overlap = window.innerHeight - footer.getBoundingClientRect().top
    bar.style.transform = overlap > 0 ? `translateY(${-overlap}px)` : ""
  }
  const schedule = () => {
    if (!scheduled) { scheduled = true; requestAnimationFrame(update) }
  }

  window.addEventListener("scroll", schedule, { passive: true })
  window.addEventListener("resize", schedule)
  // футер подгружается отдельно (main.js) — пересчитываем, когда он появится
  if ("ResizeObserver" in window) new ResizeObserver(schedule).observe(footer)
  schedule()
}

document.addEventListener("DOMContentLoaded", () => {

  dockCartBarAboveFooter()

  const container = document.querySelector(".cart-items")
  const totalEl = document.querySelector(".cart-total")

  const cart = getCart()

  if (!container) return

  // Пустая корзина: текст и кнопка в каталог, нижний бар с суммой
  // и «Continuar» не показываем — оформлять нечего
  if (cart.length === 0) {
    document.querySelector(".cart-bar")?.setAttribute("hidden", "")
    container.classList.add("cart-items--empty")
    container.innerHTML = `
      <div class="cart-empty">
        <p class="t2" data-i18n="cart_empty">${tr("cart_empty", "Todavía no has agregado nada a tu carrito")}</p>
        <a href="/pages/all.html" class="page-btn" data-i18n="cart_empty_cta">${tr("cart_empty_cta", "Ver catálogo")}</a>
      </div>`
    return
  }

  container.innerHTML = cart.map(item => `
    <div class="cart-item">
      <img src="${item.image}">
      <div class="cart-item__info">
        <div class="line">
            <p class="t2">${item.title}</p>
            <p class="t2">$${formatPrice(item.price)}</p>
        </div>
        <div class="line">
            <p class="t2">${itemDetailLabel(item)}</p>
            <div class="cart-quantity">
              <button 
                class="qty-btn minus"
                data-id="${item.id}"
                data-size="${item.size}"
              >
                -
              </button>

              <span class="t2">${item.quantity}</span>

              <button
                class="qty-btn plus"
                data-id="${item.id}"
                data-size="${item.size}"
                >
                  +
              </button>
            </div>
        </div>
      </div>
    </div>
  `).join("")


  // КНОПКИ + И -

  container.addEventListener("click", (e) => {

    // МИНУС

    if (e.target.classList.contains("minus")) {

      const id = e.target.dataset.id

      const size = e.target.dataset.size

      decreaseQuantity(id, size)

      location.reload()

    }

    // ПЛЮС

    if (e.target.classList.contains("plus")) {

      const id = e.target.dataset.id

      const size = e.target.dataset.size

      increaseQuantity(id, size)

      location.reload()

    }

  })

  // TOTAL

  const total = cart.reduce((sum, item) => {

    return sum + (item.price * item.quantity)

  }, 0)

  if (totalEl) {

    totalEl.textContent = formatPrice(total)

  }

  function formatPrice(price) {

    return price.toLocaleString("es-CO")

  }

})