import { createRoot } from 'react-dom/client';
import { html } from './lib/html.js';
import App from './App.js';
import './styles.css';

createRoot(document.getElementById('root')).render(html`<${App}/>`);
