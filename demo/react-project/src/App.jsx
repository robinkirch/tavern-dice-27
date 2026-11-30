import { useState, useEffect, useRef } from 'react'
import DiceBox from '@robinkirch/dice-box'

// Assets are copied to public/assets/dice-box by `npm run assets` (runs before dev/build).

function App() {
  const [rollResult, setRollResult] = useState()
  const boxRef = useRef(null)

  useEffect(() => {
    // StrictMode mounts effects twice in development - create and destroy the box with the component
    const box = new DiceBox({
      container: '#dice-box',
      assetPath: '/assets/dice-box/',
      throwForce: 9,
      arenaAspect: 16 / 9,
      onRollComplete: (results) => setRollResult(results.map(group => group.value).join(' / ')),
      // multiplayer: send these to the other players and call box.applyOperation(op) on their side
      onOperation: (op) => console.log('operation to broadcast', op.type, DiceBox.encodeOperation(op).length, 'chars'),
    })
    boxRef.current = box
    box.init()
    return () => {
      boxRef.current = null
      box.destroy()
    }
  }, [])

  const handleRoll = (e) => {
    e.preventDefault()
    const notation = e.target.elements.notation.value || '3d6'
    boxRef.current?.roll(notation)
  }

  return (
    <div className="App">
      <h1>Dice Rolling Demo</h1>
      <form id="roller" onSubmit={handleRoll}>
        <input id="notation" name="notation" type="text" placeholder="3d6" />
        <button type="submit">Roll</button>
      </form>
      <span id="result">Result: {rollResult}</span>
      <div id="dice-box" style={{ width: '100%', height: '60vh' }} />
    </div>
  )
}

export default App
