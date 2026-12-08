// js/gift-card.js
// Страница бонуса (/pages/gift-card.html): ползунок суммы и «Añadir al carrito».
// Сумма: от 150.000 до 3.000.000 с шагом 50.000 — те же правила проверяет сервер.

import { addToCart, makeGiftCartItem, GIFT_CARD } from "./cart.js"
import { initMiniCart } from "./mini-cart.js"

const money = new Intl.NumberFormat("es-CO")

function initGiftCardPage() {
  const range = document.getElementById("gift-amount")
  const output = document.getElementById("gift-amount-value")
  const button = document.getElementById("gift-add-to-cart")
  if (!range || !output || !button) return

  // Мини-корзина, которая выезжает после «Agregar al carrito» — как на странице товара
  initMiniCart()

  range.min = GIFT_CARD.min
  range.max = GIFT_CARD.max
  range.step = GIFT_CARD.step

  // Подпись с суммой едет под бегунком; заливка дорожки — до бегунка
  const update = () => {
    const value = Number(range.value)
    const percent = (value - GIFT_CARD.min) / (GIFT_CARD.max - GIFT_CARD.min)
    range.style.setProperty("--fill", `${percent * 100}%`)
    output.style.setProperty("--pos", percent)
    output.textContent = money.format(value)
    range.setAttribute("aria-valuetext", `$${money.format(value)}`)
  }
  range.addEventListener("input", update)
  update()

  button.addEventListener("click", () => {
    addToCart(makeGiftCartItem(Number(range.value)))
  })

  // Аккордеон «Descripción» — как на странице товара
  document.querySelectorAll(".accordion").forEach(item => {
    item.querySelector(".accordion__header")?.addEventListener("click", () => {
      item.classList.toggle("active")
    })
  })
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initGiftCardPage)
} else {
  initGiftCardPage()
}
