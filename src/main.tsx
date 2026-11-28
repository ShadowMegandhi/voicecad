import { createRoot } from 'react-dom/client';
import App from './App';
import Home from './Home';
import './styles.css';

// The hosted build (VITE_HOSTED=1, set by scripts/build-vercel.mjs) shows the home page at "/";
// local `npm run dev` serves one scene and always opens straight into the editor.
// `?home` previews the home page in local development.
const showHome = (import.meta.env.VITE_HOSTED === '1' && window.location.pathname === '/')
  || new URLSearchParams(window.location.search).has('home');

// No <StrictMode>: its dev-only double mounting breaks drei's <Html> labels (stale DOM nodes on unmount).
createRoot(document.getElementById('root')!).render(showHome ? <Home /> : <App />);
