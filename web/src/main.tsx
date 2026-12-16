import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AppProvider } from './app-context';
import { App } from './App';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <BrowserRouter>
    <AppProvider><App /></AppProvider>
  </BrowserRouter>,
);
