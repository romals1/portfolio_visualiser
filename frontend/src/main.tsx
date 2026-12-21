import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { loadPlotly } from './components/Plot'
import { wakeApi } from './lib/api'
import './index.css'

// Start the slow things straight away: the API may be asleep (Render free plan) and Plotly is a big chunk.
wakeApi()
void loadPlotly()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
