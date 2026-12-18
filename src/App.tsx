import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ImageSessionProvider } from './context/ImageSessionContext.tsx';
import { AppLayout } from './components/layout/AppLayout.tsx';
import { HomePage } from './pages/HomePage.tsx';
import { ScannerPage } from './pages/ScannerPage.tsx';
import { HumanizerPage } from './pages/HumanizerPage.tsx';
import { FakerPage } from './pages/FakerPage.tsx';

export default function App() {
  return (
    <ImageSessionProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<AppLayout />}>
            <Route index element={<HomePage />} />
            <Route path="/scanner" element={<ScannerPage />} />
            <Route path="/humanizer" element={<HumanizerPage />} />
            <Route path="/faker" element={<FakerPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </ImageSessionProvider>
  );
}
