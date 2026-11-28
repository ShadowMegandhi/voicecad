import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

// No <StrictMode>: its dev-only double mounting breaks drei's <Html> labels (stale DOM nodes on unmount).
createRoot(document.getElementById('root')!).render(<App />);
