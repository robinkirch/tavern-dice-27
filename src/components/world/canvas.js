// Default styles, injected once. :where() has zero specificity so any app CSS wins.
// A css size is required: the canvas renders in device pixels, so without one its
// intrinsic size would grow on every resize.
const STYLE_ID = 'dice-box-default-styles'
const CSS = `
:where(.dice-box-canvas) { display: block; width: 100%; height: 100%; opacity: 1; transition: opacity 1s; touch-action: manipulation; }
:where(.dice-box-canvas--hide) { opacity: 0; }
`

function injectStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = CSS
  document.head.appendChild(style)
}

function createCanvas(options) {
  const { selector, id } = options
  injectStyles()

  let container = document.body
  let canvas = document.createElement('canvas')
  canvas.id = id
  canvas.classList.add('dice-box-canvas')

  if(selector) {
    if (typeof selector !== 'string') {
      throw(new Error("You must provide a DOM selector as the first argument in order to render the Dice Box"))
    }

    container = document.querySelector(selector)

    if(!container?.nodeName){
      throw(new Error(`DiceBox target DOM node: '${selector}' not found or not available yet. Try invoking inside a DOMContentLoaded event`))
    }
  }

  container.appendChild(canvas)

  return canvas
}

export { createCanvas }